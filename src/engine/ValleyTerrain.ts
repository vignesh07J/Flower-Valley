import * as THREE from 'three';
import type { QualityTier } from '../types/experience';
import { fbm2, getPathFactor, getTerrainHeight, getTerrainNormal, getWalkPathCenterX, mulberry32 } from './noise';
import { createTerrainDetailMaps } from './textures';
import {
  loadOptimizedBotanicalVariants,
  type OptimizedLoaderContext,
} from './polyHavenLoader';
import type { BotanicalSharedUniforms } from './botanicalShaders';
import { AlpineForest, getForestGroveDensity } from './AlpineForest';

export class ValleyTerrain {
  public readonly group = new THREE.Group();
  public readonly terrainMesh: THREE.Mesh;
  public readonly readyPromise: Promise<void>;

  private readonly terrainMaterial: THREE.MeshStandardMaterial;
  private shaderUniforms: { uTime: { value: number } } = { uTime: { value: 0 } };
  private readonly propInstancedMeshes: Array<{
    lod0: THREE.InstancedMesh;
    lod1: THREE.InstancedMesh | null;
    lod0MaxCount: number;
    lod1MaxCount: number;
  }> = [];
  private alpineForest: AlpineForest | null = null;
  private readonly foothillFlowerMeshes: Array<{ mesh: THREE.InstancedMesh; maxCount: number }> = [];
  private midValleyGrass: THREE.InstancedMesh | null = null;
  private midValleyGrassMaxCount = 0;

  private readonly texturesToDispose: THREE.Texture[] = [];
  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];

  constructor(
    quality: QualityTier,
    sunDir: THREE.Vector3,
    loaderCtx?: OptimizedLoaderContext,
  ) {
    const segments = quality === 'high' ? 400 : 192;
    const size = 2200;
    const half = size / 2;

    const geo = new THREE.PlaneGeometry(size, size, segments, segments);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const nor = geo.attributes.normal;
    const uvAttr = geo.attributes.uv;
    const pathAttr = new Float32Array(pos.count);

    for (let i = 0; i < pos.count; i++) {
      const rawX = pos.getX(i) / half;
      const rawZ = pos.getZ(i) / half;

      const wx = Math.sign(rawX) * (Math.abs(rawX) * 0.12 + Math.pow(Math.abs(rawX), 2.05) * 0.88) * half;
      const wz = Math.sign(rawZ) * (Math.abs(rawZ) * 0.12 + Math.pow(Math.abs(rawZ), 2.05) * 0.88) * half;

      const wy = getTerrainHeight(wx, wz);
      pos.setXYZ(i, wx, wy, wz);

      // World-space UVs prevent stretched normal-map seams across warped inner quads
      uvAttr.setXY(i, wx * 0.42, wz * 0.42);

      const dist = Math.hypot(wx, wz + 15);
      // With 400 segments across 2200m, mountain ridges get ~6-8m quad precision for smooth organic skylines
      const nStep = dist > 220 ? Math.min(4.2, 0.85 + (dist - 220) * 0.007) : 0.85;
      const [nx, ny, nz] = getTerrainNormal(wx, wz, nStep);
      nor.setXYZ(i, nx, ny, nz);

      pathAttr[i] = getPathFactor(wx, wz);
    }

    geo.setAttribute('aPathFactor', new THREE.BufferAttribute(pathAttr, 1));
    geo.computeBoundingSphere();
    this.geometriesToDispose.push(geo);

    const { grassDetailTex, rockDetailTex, terrainNormalTex } = createTerrainDetailMaps(256);
    this.texturesToDispose.push(grassDetailTex, rockDetailTex, terrainNormalTex);

    this.terrainMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.18,
      normalMap: terrainNormalTex,
      normalScale: new THREE.Vector2(0.75, 0.75),
    });

    this.terrainMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.shaderUniforms.uTime;
      shader.uniforms.uGrassTex = { value: grassDetailTex };
      shader.uniforms.uRockTex = { value: rockDetailTex };
      shader.uniforms.uSunDir = { value: sunDir.clone().normalize() };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aPathFactor;
          varying vec3 vWorldPos;
          varying vec3 vWorldNorm;
          varying float vPathFactor;
        `,
        )
        .replace(
          '#include <worldpos_vertex>',
          /* glsl */ `
          #include <worldpos_vertex>
          vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
          vPathFactor = aPathFactor;
        `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uTime;
          uniform sampler2D uGrassTex;
          uniform sampler2D uRockTex;
          uniform vec3 uSunDir;
          varying vec3 vWorldPos;
          varying vec3 vWorldNorm;
          varying float vPathFactor;

          float hashT(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
          }

          float noiseT(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hashT(i), hashT(i + vec2(1.0, 0.0)), f.x),
              mix(hashT(i + vec2(0.0, 1.0)), hashT(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }

          float fbmCloud(vec2 p) {
            float v = 0.0;
            v += 0.55 * noiseT(p);
            v += 0.30 * noiseT(p * 2.13 + 3.1);
            v += 0.15 * noiseT(p * 4.4 - 1.9);
            return v;
          }

          // Multi-scale ridged alpine rock noise for geological crags, spurs & gullies
          float ridgedRock(vec2 p) {
            float r1 = 1.0 - abs(noiseT(p) * 2.0 - 1.0);
            float r2 = 1.0 - abs(noiseT(p * 2.18 + vec2(4.7, -2.3)) * 2.0 - 1.0);
            float r3 = 1.0 - abs(noiseT(p * 4.65 - vec2(1.9, 6.1)) * 2.0 - 1.0);
            return r1 * r1 * 0.56 + r2 * r2 * 0.29 + r3 * 0.15;
          }

          float microStrata(vec2 p, float alt) {
            float warp = noiseT(p * 0.024 + vec2(1.9, -3.4)) * 6.5;
            float dip = dot(p, vec2(0.012, -0.009)); // Tilted alpine metamorphic bedding planes
            float s1 = sin(alt * 0.34 + warp + dip);
            float s2 = sin(alt * 0.96 - warp * 0.72 + dip * 1.4 + noiseT(p * 0.055) * 2.6);
            // Asymmetric ledge shelf step: crisp flat shelves paired with steeper undercut cliff risers
            float shelf = smoothstep(-0.35, 0.65, s1);
            return 0.36 + 0.44 * shelf + 0.20 * s2;
          }

          // Multi-scale intersecting alpine fracture planes & couloir channels
          float rockRibs(vec2 p, float alt) {
            vec2 sp = p * 0.036 + vec2(alt * 0.0045, -alt * 0.0055);
            float rib1 = 1.0 - abs(noiseT(sp * vec2(1.45, 0.68) + vec2(3.1, -1.7)) * 2.0 - 1.0);
            float rib2 = 1.0 - abs(noiseT(sp * 2.65 + vec2(-2.2, 5.4)) * 2.0 - 1.0);
            float rib3 = 1.0 - abs(noiseT(sp * vec2(0.75, 1.55) + vec2(5.8, -4.1)) * 2.0 - 1.0);
            return pow(rib1, 2.0) * 0.48 + pow(rib2, 1.9) * 0.28 + pow(rib3, 2.1) * 0.24;
          }
        `,
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          #include <map_fragment>
          vec2 wp = vWorldPos.xz;
          float alt = vWorldPos.y;
          float nCamDistMap = length(vWorldPos - cameraPosition);
          float mtnPerturbMask = max(smoothstep(20.0, 58.0, alt), smoothstep(0.12, 0.32, 1.0 - clamp(vWorldNorm.y, 0.0, 1.0)));

          // Analytic world-space geological normal perturbation shared between albedo masks,
          // snow-to-rock transitions, sunlit relief AND PBR fragment normals — eliminates smooth
          // clay-like mountain triangles and polygonal seams across distant peaks.
          vec3 mtnRockGrad = vec3(0.0);
          vec3 geoNorm = normalize(vWorldNorm);
          float mtnLedgeVal = 0.5;
          if (mtnPerturbMask > 0.02) {
            vec2 mPos = wp + vec2(alt * 0.24, -alt * 0.18);
            float mC = ridgedRock(mPos * 0.014);
            float mX = ridgedRock((mPos + vec2(3.8, 0.0)) * 0.014);
            float mZ = ridgedRock((mPos + vec2(0.0, 3.8)) * 0.014);
            float stC = microStrata(wp, alt);
            float stX = microStrata(wp + vec2(1.4, 0.0), alt);
            float stZ = microStrata(wp + vec2(0.0, 1.4), alt);
            mtnLedgeVal = stC;
            float fC = ridgedRock(mPos * 0.046) + 0.44 * stC + 0.38 * rockRibs(wp, alt);
            float fX = ridgedRock((mPos + vec2(1.4, 0.0)) * 0.046) + 0.44 * stX + 0.38 * rockRibs(wp + vec2(1.4, 0.0), alt);
            float fZ = ridgedRock((mPos + vec2(0.0, 1.4)) * 0.046) + 0.44 * stZ + 0.38 * rockRibs(wp + vec2(0.0, 1.4), alt);
            // Multi-scale crisp alpine granite/gneiss tones + fracture crevices + metamorphic strata (no flat muddy clay)
            float fineFade = 1.0 - smoothstep(450.0, 950.0, nCamDistMap);
            float gC = ridgedRock(mPos * 0.125);
            float gX = ridgedRock((mPos + vec2(0.58, 0.0)) * 0.125);
            float gZ = ridgedRock((mPos + vec2(0.0, 0.58)) * 0.125);
            mtnRockGrad = vec3(
              (mC - mX) * 1.24 + (fC - fX) * 0.78 + (gC - gX) * 0.30 * fineFade,
              (stC - 0.5) * 0.20,
              (mC - mZ) * 1.24 + (fC - fZ) * 0.78 + (gC - gZ) * 0.30 * fineFade
            );
            geoNorm = normalize(geoNorm + mtnRockGrad * mtnPerturbMask * 0.82);
          }
          float slope = 1.0 - clamp(geoNorm.y, 0.0, 1.0);

          vec3 grassTex = texture2D(uGrassTex, wp * 0.24).rgb;
          vec3 grassMacro = texture2D(uGrassTex, wp * 0.045 + vec2(0.37, 0.19)).rgb;
          vec3 rockTexA = texture2D(uRockTex, wp * 0.032 + vec2(alt * 0.008, 0.0)).rgb;
          vec3 rockTexB = texture2D(uRockTex, wp * 0.011 - vec2(0.0, alt * 0.006)).rgb;
          vec3 rockTex = mix(rockTexA, rockTexB, 0.5);

          // Multi-scale dark organic meadow turf, moss, thatch & humus soil under the grass
          vec3 grassMicro = texture2D(uGrassTex, wp * 1.65 + vec2(0.11, 0.43)).rgb;
          float meadowPatch = noiseT(wp * 0.055);
          float clumpShade = noiseT(wp * 0.55 + vec2(2.3, -1.7));
          float microSoil = noiseT(wp * 2.25);
          float microThatch = noiseT(wp * 5.4 + vec2(-4.1, 3.3));
          // Layer A: continuous alpine ground carpet (emerald, sage, deep moss, clover-like micro-dapple)
          // balanced for warm golden-hour sunlight so terrain reads softly green from foreground to treeline
          vec3 emeraldTurf = vec3(0.032, 0.188, 0.048);
          vec3 sageMeadow  = vec3(0.056, 0.196, 0.062);
          vec3 deepMoss    = vec3(0.020, 0.138, 0.034);
          vec3 warmOlive   = vec3(0.058, 0.162, 0.042);
          vec3 cloverTint  = vec3(0.048, 0.214, 0.054);
          float mossNoise   = noiseT(wp * 0.22 + vec2(-3.7, 5.1));
          float cloverNoise = noiseT(wp * 3.8 + vec2(7.3, -2.9));
          vec3 turfShade    = mix(emeraldTurf, sageMeadow, meadowPatch);
          turfShade = mix(turfShade, deepMoss, smoothstep(0.24, 0.72, clumpShade) * 0.44);
          turfShade = mix(turfShade, warmOlive, smoothstep(0.50, 0.88, mossNoise) * 0.22);
          turfShade = mix(turfShade, cloverTint, smoothstep(0.58, 0.88, cloverNoise) * 0.28);

          vec3 humusSoil = vec3(0.042, 0.036, 0.022);
          vec3 dryLitter = vec3(0.062, 0.064, 0.028);
          // Only tiny believable soil openings beneath short meadow grass
          float soilMix = smoothstep(0.86, 0.98, microSoil) * 0.08;
          vec3 baseGround = mix(turfShade, humusSoil, soilMix);
          baseGround = mix(baseGround, dryLitter, smoothstep(0.88, 0.98, microThatch) * 0.02);
          // Richer organic contact occlusion, warm clover/thatch micro-variation & velvety soil depth
          float basalAO = mix(0.64, 1.04, smoothstep(0.14, 0.78, clumpShade));
          float microDapple = mix(0.84, 1.10, noiseT(wp * 1.9 + vec2(-2.4, 4.8)));
          float dryPatch = smoothstep(0.58, 0.90, noiseT(wp * 0.14 + vec2(4.1, -6.2))) * 0.18;
          vec3 baseMixed = mix(baseGround, vec3(0.068, 0.128, 0.036), dryPatch);
          vec3 lushTurf = baseMixed * basalAO * microDapple * (0.70 + grassTex * 0.34 + grassMicro * 0.34 + grassMacro * 0.16);

          // Organic irregular footpath edges with packed earth, damp humus & tiny sunlit mineral grit
          float edgeWarp = (noiseT(wp * 0.92 + vec2(3.1, -1.7)) - 0.5) * 0.42
                         + (noiseT(wp * 2.85 - vec2(5.4, 2.2)) - 0.5) * 0.18;
          float microGrit = smoothstep(0.76, 0.96, noiseT(wp * 9.5 + vec2(1.2, 6.4)));
          float centerPack = smoothstep(0.35, 0.95, 1.0 - vPathFactor);
          vec3 soilDamp = vec3(0.068, 0.056, 0.036);
          vec3 soilPacked = vec3(0.104, 0.082, 0.050);
          vec3 gritTint = vec3(0.175, 0.152, 0.118);
          vec3 trailEarth = mix(soilDamp, soilPacked, centerPack * 0.72) * (0.68 + rockTex * 0.36 + grassMicro * 0.22);
          trailEarth = mix(trailEarth, gritTint, microGrit * 0.24 * centerPack);
          float rawTrail = clamp((1.0 - vPathFactor) + edgeWarp * smoothstep(0.02, 0.35, 1.0 - vPathFactor), 0.0, 1.0);
          float trailFade = 1.0 - smoothstep(14.0, 28.0, length(wp - vec2(0.0, 6.0)));
          float trailMask = smoothstep(0.08, 0.78, rawTrail) * trailFade;
          vec3 meadowColor = mix(lushTurf, trailEarth, trailMask * 0.62);

          // Sunlit alpine green mountain pastures & forest belts (seamless emerald-sage blend, no tan cast)
          float alpineSlopeNoise = noiseT(wp * 0.018);
          float forestBelt = noiseT(wp * 0.0085 + vec2(3.1, -2.4));
          vec3 pastureOlive = mix(vec3(0.038, 0.166, 0.042), vec3(0.068, 0.188, 0.056), alpineSlopeNoise);
          vec3 forestFloor = vec3(0.024, 0.112, 0.028);
          vec3 alpineGreen = mix(pastureOlive, forestFloor, smoothstep(0.45, 0.85, forestBelt) * 0.38) * (0.84 + grassMacro * 0.36);
          float foothillMix = smoothstep(8.0, 34.0, alt + length(wp) * 0.14);
          vec3 groundCol = mix(meadowColor, alpineGreen, foothillMix);

          // Sub-alpine scree fans & mossy talus aprons below exposed granite walls
          float screeFlow = noiseT(wp * 0.025 + vec2(alt * 0.012, -alt * 0.010));
          float screeDetail = ridgedRock(wp * 0.052 + vec2(7.1, -4.3));
          float screeMask = smoothstep(0.10, 0.29, slope + (screeFlow - 0.5) * 0.12) * smoothstep(16.0, 52.0, alt);
          vec3 screeCol = rockTex * mix(vec3(0.24, 0.22, 0.20), vec3(0.35, 0.31, 0.27), screeDetail);
          groundCol = mix(groundCol, screeCol, screeMask * 0.70);

          // Stratified alpine granite/slate cliffs with fractured ribs, gullies, mineral seams & lichen variation
          float cragNoise = ridgedRock(wp * 0.014 + vec2(alt * 0.004, -alt * 0.003));
          float medFracture = ridgedRock(wp * 0.042 + vec2(-alt * 0.006, alt * 0.005));
          float fineFracture = ridgedRock(wp * 0.115 - vec2(alt * 0.010, alt * 0.008));
          float ribs = rockRibs(wp, alt);
          float mStrata = mix(mtnLedgeVal, microStrata(wp, alt + cragNoise * 6.5), 0.6);
          float strata = 0.64 + 0.44 * mStrata;
          // Recessed fracture crevices give dark rock cracks real 3D bite without dark blobbing
          float creviceVal = mix(noiseT(wp * 0.082 + vec2(4.2, -3.1)), cragNoise * 0.40 + medFracture * 0.34 + ribs * 0.26, 0.72);
          float creviceAO = 0.44 + 0.56 * smoothstep(0.14, 0.84, creviceVal);
          float rockBreakup = noiseT(wp * 0.036 + vec2(-2.1, 1.7));
          float rockMask = smoothstep(0.10, 0.29, slope + (rockBreakup - 0.5) * 0.18 + (cragNoise - 0.48) * 0.12);
          float highRock = smoothstep(28.0, 82.0, alt);
          rockMask = max(rockMask, highRock * (0.68 + rockBreakup * 0.28));

          float microFacet = 0.66 + 0.26 * medFracture + 0.18 * fineFracture + 0.18 * ribs;
          vec3 coolSlate   = vec3(0.185, 0.21, 0.265);
          vec3 alpineGranite = vec3(0.32, 0.315, 0.325);
          vec3 quartzSeam  = vec3(0.39, 0.365, 0.345);
          vec3 lichenHint  = vec3(0.20, 0.265, 0.19);

          vec3 graniteBase = mix(coolSlate, alpineGranite, smoothstep(0.16, 0.86, cragNoise * 0.52 + medFracture * 0.28 + rockBreakup * 0.20));
          float quartzMask = smoothstep(0.56, 0.88, mStrata * 0.65 + noiseT(wp * 0.032 + vec2(alt * 0.011, -3.7)) * 0.35) * 0.42;
          graniteBase = mix(graniteBase, quartzSeam, quartzMask);
          float lichenMask = (1.0 - smoothstep(38.0, 74.0, alt)) * smoothstep(0.46, 0.82, rockBreakup) * 0.34;
          graniteBase = mix(graniteBase, lichenHint, lichenMask);
          vec3 granite = rockTex * graniteBase * strata * creviceAO * microFacet;

          // Balanced golden-hour alpenglow vs cool twilight granite shadows
          float sunFace = dot(geoNorm, normalize(uSunDir));
          float reliefFactor = smoothstep(-0.56, 0.64, sunFace + (cragNoise - 0.5) * 0.54 + (medFracture - 0.5) * 0.30);
          vec3 shadowTint = vec3(0.68, 0.78, 0.98);
          vec3 sunlitTint = vec3(1.12, 1.00, 0.88);
          granite *= mix(shadowTint, sunlitTint, reliefFactor);
          groundCol = mix(groundCol, granite, clamp(rockMask, 0.0, 1.0));

          // Feathered wind-swept alpine snowpack following gullies & gentler upper ledges (eliminates circular "cow spots"!)
          float windwardScour = clamp(dot(geoNorm.xz, normalize(uSunDir.xz)) * 0.5 + 0.5, 0.0, 1.0);
          float snowStreak = noiseT(wp * 0.088 + vec2(alt * 0.015, -alt * 0.012));
          float couloirGully = (1.0 - ribs) * 26.0 + (mStrata - 0.5) * 14.0;
          float snowElevationTerm = smoothstep(50.0, 108.0, alt + couloirGully + (snowStreak - 0.5) * 22.0 - windwardScour * 8.0);
          // Slope shedding uses fine-grained fractures + ribs rather than blobbing cragNoise, producing realistic rocky ribs cutting snow!
          float ridgeExposure = (ribs - 0.44) * 0.24 + (medFracture - 0.46) * 0.16 - (mStrata - 0.5) * 0.12;
          float snowSlope = 1.0 - smoothstep(0.19, 0.43, slope + ridgeExposure);
          float snowScore = snowElevationTerm * snowSlope + (snowStreak - 0.5) * 0.16 + (fineFracture - 0.5) * 0.12;
          float snowMask = smoothstep(0.24, 0.66, snowScore);
          float snowDetail = 0.88 + 0.10 * medFracture + 0.06 * fineFracture;
          vec3 snowWarm = vec3(0.99, 0.90, 0.83);
          vec3 snowCool = vec3(0.58, 0.69, 0.88);
          float snowSun = smoothstep(-0.28, 0.68, sunFace * 0.78 + geoNorm.y * 0.30 + (medFracture - 0.5) * 0.26);
          vec3 snowColor = mix(snowCool, snowWarm, snowSun) * snowDetail;
          groundCol = mix(groundCol, snowColor, snowMask * 0.95);

          // Subtle traveling cloud shadows drifting across valley & peaks
          float cloudVal = fbmCloud(wp * 0.0052 + vec2(uTime * 0.014, uTime * 0.008));
          float cloudShadow = smoothstep(0.56, 0.80, cloudVal);
          groundCol *= mix(1.0, 0.74, cloudShadow * 0.62);

          // Layered alpine ridge depth separation (clear atmospheric separation between fore-hills, mid-ridges & high snow peaks)
          vec2 toFragXZ = vWorldPos.xz - cameraPosition.xz;
          float ridgeDist = length(toFragXZ);
          vec2 viewDirXZ = ridgeDist > 0.001 ? toFragXZ / ridgeDist : vec2(0.0, -1.0);
          float sunAlign = pow(clamp(dot(viewDirXZ, normalize(uSunDir.xz)), 0.0, 1.0), 2.2);
          float midHaze = smoothstep(78.0, 295.0, ridgeDist) * 0.12;
          float farAtmos = smoothstep(145.0, 740.0, ridgeDist);
          float backRangeStep = smoothstep(380.0, 860.0, ridgeDist) * 0.18;
          // Valley basin mist pooling in lower elevation saddles between mountain ranges
          float valleyBand = exp(-max(0.0, alt - 8.0) * 0.016);
          float colPocketMist = smoothstep(220.0, 520.0, ridgeDist) * exp(-max(0.0, alt - 18.0) * 0.025) * 0.18;
          vec3 coolRidgeMist = vec3(0.16, 0.21, 0.33);
          vec3 warmHorizonMist = vec3(0.42, 0.29, 0.23);
          vec3 alpineMist = mix(coolRidgeMist, warmHorizonMist, clamp(valleyBand * 0.42 + sunAlign * 0.40, 0.0, 1.0));
          float mistStrength = clamp(midHaze * valleyBand + farAtmos * mix(0.24, 0.38, valleyBand) + backRangeStep + colPocketMist, 0.0, 0.56);
          groundCol = mix(groundCol, alpineMist, mistStrength);

          diffuseColor.rgb *= groundCol;
        `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          // Natural alpine surface roughness variation (powdery matte snow, rough granite, slightly satin mineral seams)
          float rAlt = vWorldPos.y;
          float rSlope = 1.0 - clamp(vWorldNorm.y, 0.0, 1.0);
          float rMtn = max(smoothstep(24.0, 62.0, rAlt), smoothstep(0.15, 0.34, rSlope));
          if (rMtn > 0.01) {
            float rNoise = ridgedRock(vWorldPos.xz * 0.044 + vec2(rAlt * 0.005, -rAlt * 0.003));
            float rSnow = smoothstep(72.0, 128.0, rAlt) * (1.0 - smoothstep(0.22, 0.46, rSlope));
            float rockRough = mix(0.96, 0.78, smoothstep(0.58, 0.92, rNoise) * smoothstep(0.16, 0.38, rSlope));
            float mtnRough = mix(rockRough, 0.92, rSnow);
            roughnessFactor = mix(roughnessFactor, mtnRough, rMtn);
          }
        `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          // Capture smooth view-space geometry normal before perturbation
          vec3 smoothViewNorm = normal;
          #include <normal_fragment_maps>
          // Preserve crisp cliff & boulder micro-normals slightly farther out without shimmer
          float nFade = mix(1.0, 0.36, smoothstep(24.0, 165.0, nCamDistMap));
          vec3 perturbedN = normalize(mix(smoothViewNorm, normal, nFade));
          if (mtnPerturbMask > 0.02) {
            vec3 rockGradView = mat3(viewMatrix) * mtnRockGrad;
            perturbedN = normalize(perturbedN + rockGradView * mtnPerturbMask * 0.72);
          }
          normal = perturbedN;
        `,
        );
    };

    this.materialsToDispose.push(this.terrainMaterial);
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMaterial);
    this.terrainMesh.receiveShadow = true;
    this.group.add(this.terrainMesh);

    if (loaderCtx) {
      const dummyShared: BotanicalSharedUniforms = {
        uTime: this.shaderUniforms.uTime,
        uWalkerPos: { value: new THREE.Vector3(0, -100, 0) },
        uWalkerActive: { value: 0 },
        uSunDir: { value: sunDir.clone().normalize() },
        uSimpleWind: { value: 1 },
      };
      this.readyPromise = this.loadOptimizedLandscapeProps(loaderCtx, dummyShared, quality);
    } else {
      this.readyPromise = Promise.resolve();
    }
  }

  private async loadOptimizedLandscapeProps(
    loaderCtx: OptimizedLoaderContext,
    shared: BotanicalSharedUniforms,
    quality: QualityTier,
  ): Promise<void> {
    // 1. Grounded Poly Haven Mossy Granite Boulders (LOD0 mid-meadow, embedded in soil)
    const rocks0 = await loadOptimizedBotanicalVariants(
      loaderCtx.gltfLoader,
      '/models/botanical-opt/rock_moss_set_01_lod0.glb',
      {
        shared,
        targetHeight: 0.9,
        maxSpread: 1.35,
        maxVariants: 3,
        flexibility: 0,
        flutter: 0,
        subsurface: 0,
        tint: '#6d7466',
        roughnessMin: 0.94,
        skipWind: true,
      },
    );

    if (rocks0.length > 0) {
      this.scatterDualLodProp(rocks0, [], {
        seed: 7104,
        lod0Count: 24,
        lod1Count: 0,
        lod0Range: [15, 56],
        lod1Range: [56, 56],
        minScale: 0.36,
        maxScale: 0.86,
        maxAlt: 42,
        minNormalY: 0.72,
        castShadow: false,
      });
    }

    // 2. Multi-Species Alpine Conifer Forest (fir, pine, saplings with real CC0 bark texture & subtle wind sway)
    this.alpineForest = new AlpineForest(quality, this.shaderUniforms.uTime);
    this.group.add(this.alpineForest.group);

    // 3. Seamless Mid-Valley Grass Carpet (bridges foreground meadow into conifer forest)
    this.buildMidValleyGrassCarpet(quality);

    // 4. Valley-Wide Ecological Wildflower Drifts (foothills, clearings, lower slopes, rock edges)
    this.buildFoothillFlowerDrifts(quality);

    // 5. Subtle Scattered Trail-Edge Pebbles (1 draw call, zero obstruction of walking route)
    this.buildTrailPebbles();
  }

  private buildTrailPebbles(): void {
    const count = 96;
    const pGeo = new THREE.IcosahedronGeometry(0.045, 1);
    const pPos = pGeo.attributes.position;
    for (let i = 0; i < pPos.count; i++) {
      const vx = pPos.getX(i);
      const vy = pPos.getY(i);
      const vz = pPos.getZ(i);
      const pert = 0.8 + 0.2 * Math.sin(vx * 40 + vz * 35) + 0.12 * Math.cos(vy * 32 - vx * 28);
      pPos.setXYZ(i, vx * pert * 1.18, vy * pert * 0.42, vz * pert);
    }
    pGeo.computeVertexNormals();
    this.geometriesToDispose.push(pGeo);

    const pMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });
    this.materialsToDispose.push(pMat);

    const inst = new THREE.InstancedMesh(pGeo, pMat, count);
    inst.receiveShadow = true;
    inst.castShadow = false;

    const rng = mulberry32(51209);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (let i = 0; i < count; i++) {
      const z = -3.4 + rng() * 16.0;
      const side = rng() < 0.5 ? -1 : 1;
      const offset = 0.28 + Math.pow(rng(), 0.72) * 0.46;
      const x = getWalkPathCenterX(z) + side * offset;
      const y = getTerrainHeight(x, z);
      const s = 0.42 + rng() * 0.92;
      dummy.position.set(x, y + 0.004 * s, z);
      dummy.rotation.set((rng() - 0.5) * 0.35, rng() * Math.PI * 2, (rng() - 0.5) * 0.35);
      dummy.scale.set(s * (0.85 + rng() * 0.4), s * (0.65 + rng() * 0.45), s * (0.85 + rng() * 0.4));
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);

      // Subtle weathered alpine limestone, mossy slate & warm river-pebble variation
      const shade = 0.34 + rng() * 0.22;
      if (rng() < 0.28) {
        color.setRGB(shade * 0.92, shade * 0.98, shade * 0.84); // Mossy undertone
      } else {
        color.setRGB(shade * 1.05, shade * 1.0, shade * 0.92); // Warm granite grit
      }
      inst.setColorAt(i, color);
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    this.group.add(inst);
  }

  private buildMidValleyGrassCarpet(quality: QualityTier): void {
    const count = 24000;
    // Fine, softly arched 5-blade meadow grass tuft (eliminates giant wide flat triangular wedges!)
    const posArr: number[] = [];
    const norArr: number[] = [];
    const colArr: number[] = [];
    const rngGeo = mulberry32(31907);

    for (let b = 0; b < 5; b++) {
      const ang = (b / 5) * Math.PI * 2 + (rngGeo() - 0.5) * 0.55;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const hw = 0.022 + rngGeo() * 0.014; // ~4x slimmer than old 0.095..0.135m flat wedges
      const h = 0.18 + rngGeo() * 0.15;    // natural short meadow height beneath wildflowers
      const lean = 0.04 + rngGeo() * 0.08;
      const ox = (rngGeo() - 0.5) * 0.08;
      const oz = (rngGeo() - 0.5) * 0.08;

      const x0 = ox - hw * sa;
      const z0 = oz + hw * ca;
      const x1 = ox + hw * sa;
      const z1 = oz - hw * ca;
      const xt = ox + lean * ca;
      const zt = oz + lean * sa;

      posArr.push(x0, 0, z0, x1, 0, z1, xt, h, zt);
      norArr.push(ca * 0.25, 0.96, sa * 0.25, ca * 0.25, 0.96, sa * 0.25, ca * 0.18, 0.98, sa * 0.18);
      // Basal AO darkening grounds each tuft smoothly into meadow turf
      colArr.push(0.42, 0.46, 0.39, 0.42, 0.46, 0.39, 0.88, 0.92, 0.82);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norArr, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colArr, 3));
    geo.computeBoundingSphere();
    this.geometriesToDispose.push(geo);

    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.08,
      side: THREE.DoubleSide,
    });
    this.materialsToDispose.push(mat);

    const inst = new THREE.InstancedMesh(geo, mat, count);
    inst.receiveShadow = true;

    const rng = mulberry32(60419);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    let guard = 0;

    while (placed < count && guard < count * 8) {
      guard++;
      const angle = rng() * Math.PI * 2;
      const dist = 6 + Math.pow(rng(), 0.78) * 163;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist - 15;
      // Keep coarse 3-blade mid-valley grass outside the eye/walk hero camera and immediate mailbox foreground,
      // while filling the meadow behind and alongside the mailbox seamlessly.
      const heroDist = Math.hypot(x, z - 4.0);
      const boxZoneDist = Math.hypot(x, z + 3.0);
      if (getPathFactor(x, z) < 0.78 || heroDist < 8.5 || boxZoneDist < 4.5) continue;

      const y = getTerrainHeight(x, z);
      const [, ny] = getTerrainNormal(x, z, 1.4);
      if (y > 42 || ny < 0.78) continue;

      // Smoothly ramp height across inner edges and keep grass softly below wildflowers
      const innerBlend = Math.min(1, Math.min((heroDist - 8.5) / 6.0, (boxZoneDist - 4.5) / 4.0));
      const fade = 1 - Math.max(0, (dist - 110) / 60);
      const s = (0.68 + rng() * 0.58) * Math.max(0.4, fade) * (0.52 + 0.48 * innerBlend);
      dummy.position.set(x, y - 0.025, z);
      dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI * 2, (rng() - 0.5) * 0.16);
      dummy.scale.set(s * (0.9 + rng() * 0.28), s * (0.68 + rng() * 0.44), s * (0.9 + rng() * 0.28));
      dummy.updateMatrix();
      inst.setMatrixAt(placed, dummy.matrix);

      // Rich natural olive & emerald meadow grass (muted dry straw so grass never steals focus from flowers)
      if (rng() < 0.09) {
        color.setHSL(0.16 + rng() * 0.03, 0.28, 0.32 + rng() * 0.08);
      } else {
        color.setHSL(0.245 + (rng() - 0.5) * 0.045, 0.4 + rng() * 0.12, 0.27 + rng() * 0.11);
      }
      inst.setColorAt(placed, color);
      placed++;
    }

    inst.count = placed;
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();

    this.midValleyGrass = inst;
    this.midValleyGrassMaxCount = placed;
    this.group.add(inst);
    this.setQuality(quality);
  }

  private createFlowerDriftTexture(): THREE.CanvasTexture {
    // 512x512 4-quadrant botanical distant-species atlas:
    // TL (0..256, 0..256): Radiant 12-petal Daisies & Asters with golden disc centers
    // TR (256..512, 0..256): Broad scalloped Silk Poppies & layered Rose cups on leafy canes
    // BL (0..256, 256..512): Upright tapered Lupine & Lavender floral racemes
    // BR (256..512, 256..512): Open branching Buttercup & Cornflower wildflower sprays
    const size = 512;
    const half = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, size, size);

    const drawQuadLeaves = (ox: number, oy: number, seed: number, leafCount: number, tallStem: boolean) => {
      const rng = mulberry32(seed);
      for (let l = 0; l < leafCount; l++) {
        const lx = ox + half * (0.14 + rng() * 0.72);
        const tx = lx + (rng() - 0.5) * 44;
        const ty = oy + half * ((tallStem ? 0.62 : 0.54) + rng() * 0.24);
        ctx.strokeStyle = rng() < 0.5 ? '#2c5a22' : '#3a6e2a';
        ctx.lineWidth = 4.6 + rng() * 3.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(lx, oy + half * 0.99);
        ctx.quadraticCurveTo((lx + tx) * 0.5, oy + half * 0.82, tx, ty);
        ctx.stroke();
      }
    };

    const drawStem = (ox: number, oy: number, bx: number, by: number, tx: number, ty: number, width = 2.8) => {
      ctx.strokeStyle = '#366527';
      ctx.lineWidth = width;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ox + bx, oy + by);
      ctx.quadraticCurveTo(ox + (bx + tx) * 0.5 + (tx - bx) * 0.12, oy + (by + ty) * 0.5, ox + tx, oy + ty);
      ctx.stroke();
    };

    // --- QUADRANT 1 (TL): Daisies & Asters (distinct slender star rays + vivid gold disc) ---
    {
      const ox = 0;
      const oy = 0;
      const rng = mulberry32(44921);
      drawQuadLeaves(ox, oy, 44922, 12, false);
      const heads = 8;
      for (let h = 0; h < heads; h++) {
        const bx = half * (0.18 + (h / (heads - 1)) * 0.64 + (rng() - 0.5) * 0.06);
        const tx = bx + (rng() - 0.5) * 26;
        const ty = half * (0.20 + (h % 3) * 0.14 + rng() * 0.08);
        drawStem(ox, oy, bx, half * 0.98, tx, ty, 2.6);

        const rayCount = 12;
        const rad = 18 + rng() * 7;
        const tiltY = 0.72 + rng() * 0.18;
        const cx = ox + tx;
        const cy = oy + ty;
        const rot0 = rng() * Math.PI * 2;
        for (let p = 0; p < rayCount; p++) {
          const ang = rot0 + (p / rayCount) * Math.PI * 2 + (rng() - 0.5) * 0.1;
          const px = cx + Math.cos(ang) * rad * 0.58;
          const py = cy + Math.sin(ang) * rad * 0.58 * tiltY;
          const shade = 232 + Math.round(rng() * 23);
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(ang);
          ctx.fillStyle = `rgb(${shade}, ${shade}, ${shade})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, rad * 0.44, rad * 0.15, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        // Rich golden center disc preserved un-tinted by green/gold mask shader
        ctx.fillStyle = '#e8b62e';
        ctx.beginPath();
        ctx.ellipse(cx, cy, rad * 0.28, rad * 0.24 * tiltY, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // --- QUADRANT 2 (TR): Silk Poppies & Layered Rose Cups ---
    {
      const ox = half;
      const oy = 0;
      const rng = mulberry32(44931);
      drawQuadLeaves(ox, oy, 44932, 14, false);
      const heads = 7;
      for (let h = 0; h < heads; h++) {
        const bx = half * (0.18 + (h / (heads - 1)) * 0.64 + (rng() - 0.5) * 0.06);
        const tx = bx + (rng() - 0.5) * 26;
        const ty = half * (0.19 + (h % 3) * 0.13 + rng() * 0.08);
        drawStem(ox, oy, bx, half * 0.98, tx, ty, 3.0);

        const petals = h % 2 === 0 ? 4 : 5;
        const rad = 18 + rng() * 7;
        const cx = ox + tx;
        const cy = oy + ty;
        const rot0 = rng() * Math.PI * 2;
        for (let p = 0; p < petals; p++) {
          const ang = rot0 + (p / petals) * Math.PI * 2 + (rng() - 0.5) * 0.2;
          const px = cx + Math.cos(ang) * rad * 0.42;
          const py = cy + Math.sin(ang) * rad * 0.34;
          const lum = 228 + Math.round(rng() * 27);
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(ang);
          ctx.fillStyle = `rgb(${lum}, ${lum}, ${lum})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, rad * 0.52, rad * 0.42, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        // Subtle darker cup throat + small golden stamen dot
        ctx.fillStyle = h % 2 === 0 ? 'rgba(135, 130, 128, 0.85)' : '#d9a432';
        ctx.beginPath();
        ctx.ellipse(cx, cy, rad * 0.2, rad * 0.17, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // --- QUADRANT 3 (BL): Upright Lavender & Lupine Floral Spires ---
    {
      const ox = 0;
      const oy = half;
      const rng = mulberry32(44941);
      drawQuadLeaves(ox, oy, 44942, 12, true);
      const spikes = 5;
      for (let s = 0; s < spikes; s++) {
        const bx = half * (0.20 + (s / (spikes - 1)) * 0.60);
        const tx = bx + (rng() - 0.5) * 18;
        const tipY = half * (0.10 + (s % 2) * 0.08 + rng() * 0.05);
        const botFloretY = half * 0.58;
        drawStem(ox, oy, bx, half * 0.98, tx, tipY + 12, 3.0);

        const tiers = 7;
        for (let t = 0; t < tiers; t++) {
          const frac = t / (tiers - 1);
          const fy = botFloretY - frac * (botFloretY - tipY);
          const fx = bx + (tx - bx) * (1 - fy / (half * 0.98));
          const tierSpread = (1 - frac * 0.62) * 11.5;
          const bRad = (1 - frac * 0.42) * 6.8;
          for (const side of [-1, 0, 1]) {
            const shade = 212 + Math.round(frac * 40);
            ctx.fillStyle = `rgb(${shade}, ${shade}, ${shade})`;
            ctx.beginPath();
            ctx.ellipse(
              ox + fx + side * tierSpread * 0.55,
              oy + fy - Math.abs(side) * 2.0,
              bRad * 0.72,
              bRad * 0.95,
              side * 0.28,
              0,
              Math.PI * 2,
            );
            ctx.fill();
          }
        }
      }
    }

    // --- QUADRANT 4 (BR): Airy Buttercup & Cornflower Sprays ---
    {
      const ox = half;
      const oy = half;
      const rng = mulberry32(44951);
      drawQuadLeaves(ox, oy, 44952, 11, false);
      const heads = 7;
      for (let h = 0; h < heads; h++) {
        const bx = half * (0.18 + (h / (heads - 1)) * 0.64 + (rng() - 0.5) * 0.06);
        const tx = bx + (rng() - 0.5) * 28;
        const ty = half * (0.20 + (h % 3) * 0.14 + rng() * 0.08);
        drawStem(ox, oy, bx, half * 0.98, tx, ty, 2.5);

        const petals = 5;
        const rad = 14.5 + rng() * 5.5;
        const cx = ox + tx;
        const cy = oy + ty;
        const rot0 = rng() * Math.PI * 2;
        for (let p = 0; p < petals; p++) {
          const ang = rot0 + (p / petals) * Math.PI * 2 + (rng() - 0.5) * 0.18;
          const px = cx + Math.cos(ang) * rad * 0.52;
          const py = cy + Math.sin(ang) * rad * 0.44;
          const lum = 232 + Math.round(rng() * 23);
          ctx.save();
          ctx.translate(px, py);
          ctx.rotate(ang);
          ctx.fillStyle = `rgb(${lum}, ${lum}, ${lum})`;
          ctx.beginPath();
          ctx.ellipse(0, 0, rad * 0.48, rad * 0.3, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = '#e5b228';
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    this.texturesToDispose.push(tex);
    return tex;
  }

  private buildFoothillArchetypeGeometry(
    quadCol: 0 | 1,
    quadRow: 0 | 1,
    width: number,
    height: number,
    addTopBlossomPlane: boolean,
  ): THREE.BufferGeometry {
    // Remaps a plane's UVs strictly inside its 2x2 atlas quadrant (2px inset avoids mip bleed)
    const pad = 0.008;
    const u0 = quadCol * 0.5 + pad;
    const u1 = (quadCol + 1) * 0.5 - pad;
    // Canvas y-down maps row 0 to V=[0.5, 1.0], row 1 to V=[0.0, 0.5]
    const vBottom = (1 - quadRow) * 0.5 + pad;
    const vTop = (2 - quadRow) * 0.5 - pad;

    const remapCard = (card: THREE.PlaneGeometry, aoMin: number) => {
      const cp = card.attributes.position;
      const cuv = card.attributes.uv;
      const aoAttr = new Float32Array(cp.count);
      for (let v = 0; v < cp.count; v++) {
        const yT = Math.max(0, Math.min(1, (cp.getY(v) + height * 0.5) / height));
        cp.setZ(v, -Math.pow(yT, 1.65) * 0.06);
        cuv.setXY(v, u0 + cuv.getX(v) * (u1 - u0), vBottom + cuv.getY(v) * (vTop - vBottom));
        aoAttr[v] = aoMin + (1 - aoMin) * yT;
      }
      card.setAttribute('aDriftAO', new THREE.BufferAttribute(aoAttr, 1));
    };

    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const card = new THREE.PlaneGeometry(width, height, 1, 1);
      remapCard(card, 0.6);
      card.translate(0, height * 0.5, 0);
      card.rotateX(-0.22);
      card.rotateY((i * Math.PI) / 3 + 0.32);
      parts.push(card);
    }

    if (addTopBlossomPlane) {
      // Gently inclined upper flower crown card presents full floral petals & discs to elevated cameras
      const crown = new THREE.PlaneGeometry(width * 0.84, height * 0.58, 1, 1);
      const cp = crown.attributes.position;
      const cuv = crown.attributes.uv;
      const aoAttr = new Float32Array(cp.count);
      const crownV0 = vBottom + (vTop - vBottom) * 0.42;
      for (let v = 0; v < cp.count; v++) {
        cuv.setXY(v, u0 + cuv.getX(v) * (u1 - u0), crownV0 + cuv.getY(v) * (vTop - crownV0));
        aoAttr[v] = 0.92;
      }
      crown.setAttribute('aDriftAO', new THREE.BufferAttribute(aoAttr, 1));
      crown.rotateX(-Math.PI * 0.36);
      crown.rotateY(0.48);
      crown.translate(0, height * 0.68, 0);
      parts.push(crown);
    }

    const nonIdx = parts.map((g) => (g.index ? g.toNonIndexed() : g));
    const totalV = nonIdx.reduce((s, g) => s + g.attributes.position.count, 0);
    const pos = new Float32Array(totalV * 3);
    const nor = new Float32Array(totalV * 3);
    const uv = new Float32Array(totalV * 2);
    const ao = new Float32Array(totalV);
    let off = 0;
    const tmpN = new THREE.Vector3();
    for (const g of nonIdx) {
      const gp = g.attributes.position;
      const gn = g.attributes.normal;
      for (let v = 0; v < gp.count; v++) {
        tmpN.set(gp.getX(v) * 0.5, 0.88 + Math.max(0, gp.getY(v)) * 0.42, gp.getZ(v) * 0.5).normalize();
        gn.setXYZ(v, tmpN.x, tmpN.y, tmpN.z);
      }
      pos.set(gp.array as Float32Array, off * 3);
      nor.set(gn.array as Float32Array, off * 3);
      uv.set(g.attributes.uv.array as Float32Array, off * 2);
      ao.set(g.attributes.aDriftAO.array as Float32Array, off);
      off += gp.count;
      g.dispose();
    }
    for (let i = 0; i < parts.length; i++) {
      if (parts[i] !== nonIdx[i]) parts[i].dispose();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aDriftAO', new THREE.BufferAttribute(ao, 1));
    geo.computeBoundingSphere();
    this.geometriesToDispose.push(geo);
    return geo;
  }

  private buildFoothillFlowerDrifts(quality: QualityTier): void {
    const totalTarget = 37350;
    const driftTex = this.createFlowerDriftTexture();

    const mat = new THREE.MeshStandardMaterial({
      map: driftTex,
      alphaTest: 0.3,
      color: new THREE.Color('#ffffff'),
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.1,
      side: THREE.DoubleSide,
    });
    // Preserve emerald stems/leaves & warm gold centers untouched while applying species tint strictly to petals
    mat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aDriftAO;
          varying float vDriftAO;
          varying vec3 vDriftInstCol;
        `,
        )
        .replace(
          '#include <color_vertex>',
          /* glsl */ `
          #include <color_vertex>
          vDriftAO = aDriftAO;
          #ifdef USE_INSTANCING_COLOR
            vDriftInstCol = instanceColor;
          #else
            vDriftInstCol = vec3(1.0);
          #endif
        `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying float vDriftAO;
          varying vec3 vDriftInstCol;
        `,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          float leafMask = clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) * 7.5, 0.0, 1.0);
          float goldMask = clamp((min(diffuseColor.r, diffuseColor.g * 1.15) - diffuseColor.b) * 4.2, 0.0, 1.0) * (1.0 - leafMask);
          float keepMask = clamp(leafMask + goldMask, 0.0, 1.0);
          vec3 tintCol = mix(vDriftInstCol, vec3(1.0), keepMask);
          diffuseColor.rgb *= tintCol * vDriftAO;
        `,
        );
    };
    this.materialsToDispose.push(mat);

    const archetypes = [
      // 0: Daisies & Asters
      {
        geo: this.buildFoothillArchetypeGeometry(0, 0, 0.72, 0.39, true),
        cap: 12000,
        mats: [] as number[],
        cols: [] as number[],
        count: 0,
      },
      // 1: Poppies & Roses
      {
        geo: this.buildFoothillArchetypeGeometry(1, 0, 0.74, 0.42, true),
        cap: 12650,
        mats: [] as number[],
        cols: [] as number[],
        count: 0,
      },
      // 2: Tall Lupine & Lavender Spires
      {
        geo: this.buildFoothillArchetypeGeometry(0, 1, 0.48, 0.62, false),
        cap: 7500,
        mats: [] as number[],
        cols: [] as number[],
        count: 0,
      },
      // 3: Buttercup & Cornflower Sprays
      {
        geo: this.buildFoothillArchetypeGeometry(1, 1, 0.68, 0.38, true),
        cap: 5200,
        mats: [] as number[],
        cols: [] as number[],
        count: 0,
      },
    ];

    const rng = mulberry32(88317);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    let guard = 0;

    while (placed < totalTarget && guard < totalTarget * 12) {
      guard++;
      const angle = rng() * Math.PI * 2;
      const dist = 8 + Math.pow(rng(), 0.7) * 259;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist - 15;
      // Keep foothill cards strictly outside the close-up hero & mailbox foreground
      if (getPathFactor(x, z) < 0.8 || Math.hypot(x, z - 4.0) < 10.5 || Math.hypot(x, z + 3.0) < 6.8) continue;

      const forestDensity = getForestGroveDensity(x, z);
      const clearingBoost = Math.max(0.32, 1.0 - forestDensity * 0.78);
      const patch = fbm2(x * 0.028 + 1.9, z * 0.028 - 4.2, 2) * 0.5 + 0.5;
      if (rng() > clearingBoost * (0.5 + patch * 0.5)) continue;

      const y = getTerrainHeight(x, z);
      const [, ny] = getTerrainNormal(x, z, 1.4);
      if (y > 54 || ny < 0.78) continue;

      const macroFbm = fbm2(x * 0.022 + 3.1, z * 0.022 - 1.7, 3) * 0.5 + 0.5;
      const microFbm = fbm2(x * 0.062 - 7.4, z * 0.062 + 5.2, 2) * 0.5 + 0.5;
      const speciesPick = Math.min(0.999, Math.max(0, macroFbm * 0.34 + microFbm * 0.24 + rng() * 0.42));

      let archIdx: 0 | 1 | 2 | 3 = 0;
      if (speciesPick < 0.34) {
        archIdx = 1; // Poppies & Roses
        if (rng() < 0.45) {
          color.setHSL(0.012 + (rng() - 0.5) * 0.03, 0.72 + rng() * 0.14, 0.42 + rng() * 0.1);
        } else {
          color.setHSL(0.955 + (rng() - 0.5) * 0.05, 0.5 + rng() * 0.14, 0.58 + rng() * 0.16);
        }
      } else if (speciesPick < 0.54) {
        archIdx = 2; // Lupine & Lavender spires
        color.setHSL(0.725 + (rng() - 0.5) * 0.06, 0.48 + rng() * 0.12, 0.55 + rng() * 0.12);
      } else if (speciesPick < 0.68) {
        archIdx = 3; // Buttercup gold or Cornflower blue
        if (rng() < 0.52) {
          color.setHSL(0.118 + rng() * 0.028, 0.74, 0.54 + rng() * 0.1);
        } else {
          color.setHSL(0.61 + rng() * 0.04, 0.64, 0.52 + rng() * 0.1);
        }
      } else {
        archIdx = 0; // Ivory Oxeye Daisies & Alpine Asters
        if (rng() < 0.78) {
          color.setRGB(0.88 + rng() * 0.08, 0.86 + rng() * 0.08, 0.78 + rng() * 0.07);
        } else {
          color.setHSL(0.75 + (rng() - 0.5) * 0.04, 0.52, 0.62 + rng() * 0.1);
        }
      }

      if (archetypes[archIdx].count >= archetypes[archIdx].cap) {
        const fallback = archetypes.findIndex((a) => a.count < a.cap);
        if (fallback === -1) break;
        archIdx = fallback as 0 | 1 | 2 | 3;
      }

      const s = 0.76 + rng() * 0.96;
      dummy.position.set(x, y - 0.06, z);
      dummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
      dummy.scale.set(s * (0.88 + rng() * 0.34), s * (0.76 + rng() * 0.42), s * (0.88 + rng() * 0.34));
      dummy.updateMatrix();

      const bucket = archetypes[archIdx];
      for (let m = 0; m < 16; m++) bucket.mats.push(dummy.matrix.elements[m]);
      bucket.cols.push(color.r, color.g, color.b);
      bucket.count++;
      placed++;
    }

    for (const bucket of archetypes) {
      if (bucket.count === 0) continue;
      const inst = new THREE.InstancedMesh(bucket.geo, mat, bucket.count);
      inst.receiveShadow = true;
      (inst.instanceMatrix.array as Float32Array).set(bucket.mats);
      const colAttr = new THREE.InstancedBufferAttribute(new Float32Array(bucket.cols), 3);
      inst.instanceColor = colAttr;
      inst.instanceMatrix.needsUpdate = true;
      colAttr.needsUpdate = true;
      inst.computeBoundingSphere();
      this.group.add(inst);
      this.foothillFlowerMeshes.push({ mesh: inst, maxCount: bucket.count });
    }

    this.setQuality(quality);
  }

  private scatterDualLodProp(
    vars0: Array<{ geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }>,
    vars1: Array<{ geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial }>,
    opts: {
      seed: number;
      lod0Count: number;
      lod1Count: number;
      lod0Range: [number, number];
      lod1Range: [number, number];
      minScale: number;
      maxScale: number;
      maxAlt: number;
      minNormalY: number;
      castShadow: boolean;
    },
  ): void {
    const rng = mulberry32(opts.seed);
    const dummy = new THREE.Object3D();

    const perV0 = Math.max(6, Math.floor(opts.lod0Count / vars0.length));
    const perV1 = opts.lod1Count > 0 ? Math.max(6, Math.floor(opts.lod1Count / vars0.length)) : 0;

    vars0.forEach((v0, idx) => {
      const v1 = perV1 > 0 ? (vars1[idx] ?? vars1[0] ?? v0) : null;
      this.geometriesToDispose.push(v0.geometry);
      this.materialsToDispose.push(v0.material);

      const m0 = new THREE.InstancedMesh(v0.geometry, v0.material, perV0);
      m0.castShadow = opts.castShadow;
      m0.receiveShadow = true;

      const fillInst = (inst: THREE.InstancedMesh, targetCount: number, [rMin, rMax]: [number, number]) => {
        let placed = 0;
        let guard = 0;
        while (placed < targetCount && guard < targetCount * 10) {
          guard++;
          const angle = rng() * Math.PI * 2;
          const dist = rMin + rng() * (rMax - rMin);
          const x = Math.cos(angle) * dist;
          const z = Math.sin(angle) * dist - 14;
          if (getPathFactor(x, z) < 0.85 || Math.hypot(x, z - 4) < 8) continue;
          const y = getTerrainHeight(x, z);
          const [, ny] = getTerrainNormal(x, z, 1.4);
          if (y > opts.maxAlt || ny < opts.minNormalY) continue;

          const s = opts.minScale + Math.pow(rng(), 1.3) * (opts.maxScale - opts.minScale);
          dummy.position.set(x, y - 0.34 * s, z);
          dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
          dummy.scale.set(s, s * (0.85 + rng() * 0.3), s);
          dummy.updateMatrix();
          inst.setMatrixAt(placed, dummy.matrix);
          placed++;
        }
        inst.count = placed;
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
      };

      fillInst(m0, perV0, opts.lod0Range);
      this.group.add(m0);

      if (v1 && perV1 > 0) {
        this.geometriesToDispose.push(v1.geometry);
        this.materialsToDispose.push(v1.material);
        const m1 = new THREE.InstancedMesh(v1.geometry, v1.material, perV1);
        m1.receiveShadow = true;
        fillInst(m1, perV1, opts.lod1Range);
        this.group.add(m1);

        this.propInstancedMeshes.push({
          lod0: m0,
          lod1: m1,
          lod0MaxCount: m0.count,
          lod1MaxCount: m1.count,
        });
      } else {
        this.propInstancedMeshes.push({
          lod0: m0,
          lod1: null,
          lod0MaxCount: m0.count,
          lod1MaxCount: 0,
        });
      }
    });
  }

  public setQuality(quality: QualityTier): void {
    const f = quality === 'high' ? 1.0 : quality === 'medium' ? 0.65 : 0.35;
    for (const entry of this.propInstancedMeshes) {
      entry.lod0.count = Math.max(2, Math.round(entry.lod0MaxCount * f));
      if (entry.lod1) {
        entry.lod1.count = Math.max(4, Math.round(entry.lod1MaxCount * f));
      }
    }
    this.alpineForest?.setQuality(quality);
    if (this.midValleyGrass) {
      this.midValleyGrass.count = Math.max(4000, Math.round(this.midValleyGrassMaxCount * f));
    }
    for (const entry of this.foothillFlowerMeshes) {
      entry.mesh.count = Math.max(400, Math.round(entry.maxCount * f));
    }
  }

  public update(time: number): void {
    this.shaderUniforms.uTime.value = time;
  }

  public dispose(): void {
    this.alpineForest?.dispose();
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
  }
}
