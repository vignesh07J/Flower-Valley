import * as THREE from 'three';
import { clamp, lerp, mulberry32, smoothstep } from './noise';
import { createCloudPuffTexture, createSoftGlowTexture } from './textures';

const CLOUD_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aOffset;
  attribute vec3 aScale;
  attribute float aRotation;
  attribute float aSeed;
  attribute float aLayer;

  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uSunDir;

  varying vec2 vUv;
  varying float vShade;
  varying float vAlpha;
  varying float vForwardScatter;
  varying float vFogFactor;
  varying float vSunHeight;

  void main() {
    vUv = uv;

    // Slow bounded atmospheric drift per layer (preserves sculpted corridor clearance & eliminates wrap pops)
    float driftSpeed = mix(0.85, 2.2, aLayer);
    vec3 center = aOffset;
    center.x += sin(uTime * 0.032 * driftSpeed + aSeed * 6.28) * 7.5;
    center.z += cos(uTime * 0.025 * driftSpeed + aSeed * 9.42) * 8.5;

    // Early vertex-stage rejection using rotation-invariant world-space distance
    vec3 toCam = cameraPosition - center;
    float centerDist = length(toCam);
    float maxHalf = max(aScale.x, aScale.y) * 0.72;
    if (uOpacity <= 0.004 || (centerDist + maxHalf) < 28.0 || (centerDist - maxHalf) > 850.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    // World-space spherical basis facing cameraPosition with world up (0, 1, 0):
    // 100% independent of camera yaw/pitch/roll AND free of vertical-wall stretching
    // when looking steeply upward or downward through the clouds.
    vec3 toCamDir = toCam / max(centerDist, 0.001);
    vec3 refUp = abs(toCamDir.y) < 0.96 ? vec3(0.0, 1.0, 0.0) : vec3(0.0, 0.0, 1.0);
    vec3 right = normalize(cross(refUp, toCamDir));
    vec3 up = cross(toCamDir, right);

    float angle = aRotation + sin(uTime * 0.055 + aSeed * 10.0) * 0.06;
    float cs = cos(angle);
    float sn = sin(angle);
    // Flip UV horizontally on half of clouds so shapes never look repetitively mirrored
    float flipX = aSeed > 0.5 ? -1.0 : 1.0;
    vUv = vec2(flipX > 0.0 ? uv.x : 1.0 - uv.x, uv.y);
    vec2 rotated = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);

    vec3 worldPos = center + right * (rotated.x * aScale.x) + up * (rotated.y * aScale.y);
    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    float dist = length(worldPos - cameraPosition);

    // Soft camera-proximity dissipation so clouds never pop or fill the lens as blurry smudges
    float nearFade = smoothstep(38.0, 88.0, dist);
    float farFade = 1.0 - smoothstep(420.0, 820.0, dist);
    // Crisp layered opacity so distinct 3D cumulus banks show strong depth against sky
    vAlpha = nearFade * farFade * uOpacity * (0.34 + 0.32 * aLayer);
    if (vAlpha < 0.006 || mvPos.z > -2.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }

    // Distance atmospheric perspective factor
    vFogFactor = clamp(1.0 - exp(-dist * 0.00145), 0.0, 0.72);

    // Sculptural cloud illumination: bright sunlit tops, cooler slate-blue shadowed undersides
    float localTop = clamp(rotated.y + 0.5, 0.0, 1.0);
    float sunAlign = dot(normalize(center - cameraPosition + vec3(0.0, 14.0, 0.0)), normalize(uSunDir));
    vShade = mix(0.28, 1.0, localTop) * (0.76 + 0.24 * clamp(sunAlign * 0.5 + 0.5, 0.0, 1.0));
    vSunHeight = clamp(aLayer * 0.65 + localTop * 0.35, 0.0, 1.0);

    vec3 viewDir = normalize(worldPos - cameraPosition);
    vForwardScatter = pow(max(dot(viewDir, normalize(uSunDir)), 0.0), 6.0);

    gl_Position = projectionMatrix * mvPos;
  }
`;

const CLOUD_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uCloudTex;
  uniform vec3 uSunColor;
  uniform vec3 uShadowColor;
  uniform vec3 uHazeColor;

  varying vec2 vUv;
  varying float vShade;
  varying float vAlpha;
  varying float vForwardScatter;
  varying float vFogFactor;
  varying float vSunHeight;

  void main() {
    vec4 tex = texture2D(uCloudTex, vUv);
    float shapeAlpha = smoothstep(0.08, 0.86, tex.a);
    float alpha = shapeAlpha * vAlpha;
    if (alpha < 0.008) discard;

    // High-contrast volumetric shading: deep cool indigo-slate undersides -> crisp alabaster midtones -> golden sunlit crests
    float lit = clamp(vShade * (0.28 + tex.r * 0.88), 0.0, 1.0);
    vec3 shadowCol = uShadowColor * (0.62 + 0.33 * vSunHeight);
    vec3 midCol = vec3(0.90, 0.91, 0.94);
    vec3 warmCrest = mix(vec3(1.0, 0.97, 0.92), uSunColor, 0.36);

    vec3 baseCol = mix(shadowCol, midCol, smoothstep(0.16, 0.62, lit));
    baseCol = mix(baseCol, warmCrest, smoothstep(0.64, 0.98, lit));

    // Subtle backlit golden silver-lining along thin cumulus rims
    float edgeMask = 1.0 - smoothstep(0.22, 0.84, tex.a);
    vec3 silverLining = uSunColor * vForwardScatter * edgeMask * 0.38;
    vec3 finalCol = baseCol + silverLining;

    // Cool atmospheric perspective so distant clouds recede in depth (avoids flat peach wash)
    finalCol = mix(finalCol, uHazeColor, vFogFactor * 0.34);

    gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.86));
  }
`;

const SKY_CLOUD_DOME_VERTEX = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_CLOUD_DOME_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uShadowColor;
  uniform vec3 uHazeColor;

  varying vec3 vWorldDir;

  float hashCloud(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.345);
    return fract(p.x * p.y);
  }

  float noiseCloud(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hashCloud(i);
    float b = hashCloud(i + vec2(1.0, 0.0));
    float c = hashCloud(i + vec2(0.0, 1.0));
    float d = hashCloud(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbmCloud(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += a * noiseCloud(p);
      p = rot * p * 2.04 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    if (dir.y < 0.01 || uOpacity <= 0.004) discard;

    // Pure world-space planar projection onto a curved high-altitude cloud canopy:
    // 100% invariant under camera yaw, pitch, roll, and continuous 360° rotation.
    vec2 p = dir.xz / (dir.y + 0.145);
    vec2 drift1 = vec2(uTime * 0.0085, uTime * 0.0042);
    vec2 drift2 = vec2(uTime * 0.0048, -uTime * 0.0024);

    float dBase = fbmCloud(p * 1.65 + drift1);
    float dDetail = fbmCloud(p * 3.40 - drift2);
    float cumulus = smoothstep(0.39, 0.72, dBase * 0.78 + dDetail * 0.22);

    // Subtle high-altitude wispy cirrus layer
    float cirrus = smoothstep(0.52, 0.86, fbmCloud(p * vec2(1.85, 3.60) + drift2 * 0.6)) * 0.28;
    float shapeAlpha = clamp(cumulus + cirrus, 0.0, 0.94);
    if (shapeAlpha < 0.006) discard;

    // World-space directional sun-offset self-shadowing (zero camera dependence)
    vec3 sunDir = normalize(uSunDir);
    float sunSample = fbmCloud((p + sunDir.xz * 0.09) * 1.65 + drift1);
    float selfLit = clamp(0.52 + (dBase - sunSample) * 2.9, 0.0, 1.0);
    float sunDot = max(dot(dir, sunDir), 0.0);
    float forwardScatter = pow(sunDot, 5.0);

    vec3 shadowCol = uShadowColor * 0.76;
    vec3 midCol = vec3(0.91, 0.91, 0.94);
    vec3 warmCrest = mix(vec3(1.0, 0.96, 0.90), uSunColor, 0.42);

    vec3 baseCol = mix(shadowCol, midCol, smoothstep(0.16, 0.62, selfLit));
    baseCol = mix(baseCol, warmCrest, smoothstep(0.60, 0.96, selfLit));

    // Gentle backlit golden silver-lining along thin cumulus edges near the sun
    float edgeMask = 1.0 - smoothstep(0.18, 0.82, cumulus);
    baseCol += uSunColor * forwardScatter * edgeMask * 0.36;

    // Soft atmospheric perspective & horizon fade behind mountain peaks
    float horizonFade = smoothstep(0.02, 0.22, dir.y);
    float haze = smoothstep(0.32, 0.04, dir.y);
    vec3 finalCol = mix(baseCol, uHazeColor, haze * 0.42);

    float alpha = shapeAlpha * horizonFade * uOpacity * 0.88;
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.86));
  }
`;

const SUN_SHAFT_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying float vFacing;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vec3 viewNormal = normalize(normalMatrix * normal);
    vFacing = abs(viewNormal.z);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SUN_SHAFT_FRAGMENT = /* glsl */ `
  uniform float uIntensity;
  uniform float uTime;
  varying vec2 vUv;
  varying float vFacing;

  void main() {
    float edgeFade = sin(vUv.x * 3.14159265);
    edgeFade = pow(max(edgeFade, 0.0), 2.4);
    // Soft feathered top and bottom fade so shafts never leave a hard intersection line on the ground
    float verticalFade = pow(smoothstep(0.0, 0.48, vUv.y), 1.6) * (1.0 - smoothstep(0.55, 1.0, vUv.y));
    float shimmer = 0.88 + 0.12 * sin(uTime * 0.65 + vUv.x * 10.0);
    float alpha = edgeFade * verticalFade * vFacing * uIntensity * shimmer;
    gl_FragColor = vec4(1.0, 0.78, 0.56, clamp(alpha, 0.0, 0.28));
  }
`;

interface CloudPoint {
  x: number;
  y: number;
  z: number;
  radius: number;
}

export class CloudDescentScene {
  public readonly group = new THREE.Group();
  private readonly cloudMaterial: THREE.ShaderMaterial;
  private readonly descentCloudGeo: THREE.InstancedBufferGeometry;
  private readonly descentMesh: THREE.Mesh;
  private readonly skyCloudsMesh: THREE.Mesh;
  private readonly skyCloudMaterial: THREE.ShaderMaterial;
  private readonly shaftMaterial: THREE.ShaderMaterial;
  private readonly shaftsGroup = new THREE.Group();

  private readonly cloudCores: CloudPoint[] = [];
  private readonly startPos = new THREE.Vector3(-18, 252, 86);
  private readonly midCloudPos = new THREE.Vector3(8, 128, 44);
  private readonly breakOutPos = new THREE.Vector3(12, 62, 34);
  private readonly earlyLook = new THREE.Vector3(2, 118, -14);
  private readonly midLook = new THREE.Vector3(0, 18, -18);
  private readonly scratchCamPos = new THREE.Vector3();
  private readonly scratchMidBreak = new THREE.Vector3();
  private readonly scratchTargetLook = new THREE.Vector3();
  private readonly scratchCore = new THREE.Vector3();
  private readonly texturesToDispose: THREE.Texture[] = [];
  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];

  constructor(sunDir: THREE.Vector3) {
    const cloudTex = createCloudPuffTexture(256, 37);
    const glowTex = createSoftGlowTexture(128);
    this.texturesToDispose.push(cloudTex, glowTex);

    // 1. Sculpted Layered Cumulus Descent Deck (surrounds descent corridor y = 58 .. 240)
    const puffCount = 380;
    this.descentCloudGeo = this.buildCloudInstances(puffCount, true);
    this.geometriesToDispose.push(this.descentCloudGeo);

    this.cloudMaterial = new THREE.ShaderMaterial({
      vertexShader: CLOUD_VERTEX_SHADER,
      fragmentShader: CLOUD_FRAGMENT_SHADER,
      uniforms: {
        uCloudTex: { value: cloudTex },
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uSunDir: { value: sunDir.clone().normalize() },
        uSunColor: { value: new THREE.Color('#ffbe7d') },
        uShadowColor: { value: new THREE.Color('#334366') },
        uHazeColor: { value: new THREE.Color('#7d8da8') },
      },
      transparent: true,
      depthWrite: false,
    });
    this.materialsToDispose.push(this.cloudMaterial);

    this.descentMesh = new THREE.Mesh(this.descentCloudGeo, this.cloudMaterial);
    this.descentMesh.frustumCulled = false;
    this.descentMesh.renderOrder = 10;
    this.group.add(this.descentMesh);

    // 2. High-altitude Persistent Valley Sky Clouds (true world-space atmospheric dome layer)
    // Purely anchored to vWorldDir — zero camera-rotation, billboard, or perspective slant artifacts.
    const skyCloudGeo = new THREE.SphereGeometry(1720, 48, 24);
    this.geometriesToDispose.push(skyCloudGeo);
    this.skyCloudMaterial = new THREE.ShaderMaterial({
      vertexShader: SKY_CLOUD_DOME_VERTEX,
      fragmentShader: SKY_CLOUD_DOME_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0.68 },
        uSunDir: { value: sunDir.clone().normalize() },
        uSunColor: { value: new THREE.Color('#ffbe7d') },
        uShadowColor: { value: new THREE.Color('#3b4c70') },
        uHazeColor: { value: new THREE.Color('#8091ad') },
      },
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.materialsToDispose.push(this.skyCloudMaterial);

    this.skyCloudsMesh = new THREE.Mesh(skyCloudGeo, this.skyCloudMaterial);
    this.skyCloudsMesh.frustumCulled = false;
    this.skyCloudsMesh.renderOrder = 5;
    this.group.add(this.skyCloudsMesh);

    // 3. Soft Sun Shafts piercing between clouds into the mountain valley
    this.shaftMaterial = new THREE.ShaderMaterial({
      vertexShader: SUN_SHAFT_VERTEX,
      fragmentShader: SUN_SHAFT_FRAGMENT,
      uniforms: {
        uIntensity: { value: 0 },
        uTime: { value: 0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.materialsToDispose.push(this.shaftMaterial);

    const shaftGeo = new THREE.PlaneGeometry(52, 118);
    this.geometriesToDispose.push(shaftGeo);
    const shaftPositions: ReadonlyArray<readonly [number, number, number, number]> = [
      [-32, 116, -48, 0.2],
      [18, 122, -68, -0.35],
      [48, 112, -32, 0.65],
      [-58, 126, -88, -0.1],
      [6, 118, -110, 0.4],
    ];
    for (const [sx, sy, sz, rotY] of shaftPositions) {
      const m = new THREE.Mesh(shaftGeo, this.shaftMaterial);
      m.position.set(sx, sy, sz);
      m.rotation.set(0.28, rotY, -0.34);
      this.shaftsGroup.add(m);
    }
    this.group.add(this.shaftsGroup);
  }

  private buildCloudInstances(count: number, isDescentDeck: boolean): THREE.InstancedBufferGeometry {
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.attributes.position = base.attributes.position;
    geo.attributes.uv = base.attributes.uv;
    base.dispose();

    const offsets = new Float32Array(count * 3);
    const scales = new Float32Array(count * 3);
    const rotations = new Float32Array(count);
    const seeds = new Float32Array(count);
    const layers = new Float32Array(count);

    const rng = mulberry32(isDescentDeck ? 61209 : 99123);

    for (let i = 0; i < count; i++) {
      let x: number;
      let y: number;
      let z: number;
      let sx: number;
      let sy: number;
      let layer: number;

      if (isDescentDeck) {
        // Natural irregular cumulus deck with organic sunlit clearings (no artificial central corridor or stacked side walls)
        const clusterAngle = rng() * Math.PI * 2;
        const clumping = 0.78 + 0.22 * Math.sin(clusterAngle * 3.0 + 1.1) + 0.15 * Math.cos(clusterAngle * 5.0 - 0.7);
        const clusterRadius = Math.pow(rng(), 0.62) * 265 * clumping;
        x = Math.cos(clusterAngle) * clusterRadius + (rng() - 0.5) * 42;
        z = Math.sin(clusterAngle) * clusterRadius - 20 + (rng() - 0.5) * 42;

        // Three distinct altitude strata: high sunlit cirrus, sculpted mid cumulus, lower wispy deck
        const band = rng();
        if (band < 0.26) {
          y = 182 + rng() * 64;
          layer = 0.92;
          sx = 62 + rng() * 72;
          sy = sx * (0.36 + rng() * 0.16);
        } else if (band < 0.76) {
          y = 104 + rng() * 78;
          layer = 0.68;
          sx = 50 + rng() * 62;
          sy = sx * (0.48 + rng() * 0.24);
          if (Math.hypot(x - 10, z - 15) < 76) {
            this.cloudCores.push({ x, y, z, radius: 34 });
          }
        } else {
          y = 58 + rng() * 44;
          layer = 0.40;
          sx = 46 + rng() * 56;
          sy = sx * (0.44 + rng() * 0.20);
        }

        // Only gently deflect puffs that sit directly on the camera centerline (keeps nearFade smooth without forming ring walls)
        const pathT = clamp((252 - y) / (252 - 62), 0, 1);
        const pathX = lerp(-18, 12, pathT);
        const pathZ = lerp(86, 34, pathT);
        const dx = x - pathX;
        const dz = z - pathZ;
        const lateralDist = Math.hypot(dx, dz);
        const softClearance = 18 + rng() * 24;
        if (lateralDist < softClearance) {
          const pushAngle = lateralDist > 0.001 ? Math.atan2(dz, dx) : clusterAngle;
          x = pathX + Math.cos(pushAngle) * (softClearance + rng() * 28);
          z = pathZ + Math.sin(pushAngle) * (softClearance + rng() * 28);
        }
      } else {
        // Persistent distant alpine sky clouds above the peaks
        const angle = rng() * Math.PI * 2;
        const dist = 160 + rng() * 680;
        x = Math.cos(angle) * dist;
        z = Math.sin(angle) * dist - 60;
        y = 225 + rng() * 115;
        sx = 95 + rng() * 145;
        sy = sx * (0.34 + rng() * 0.16);
        layer = 0.75 + rng() * 0.25;
      }

      offsets[i * 3] = x;
      offsets[i * 3 + 1] = y;
      offsets[i * 3 + 2] = z;

      scales[i * 3] = sx;
      scales[i * 3 + 1] = sy;
      scales[i * 3 + 2] = 1;

      rotations[i] = (rng() - 0.5) * 0.65;
      seeds[i] = rng();
      layers[i] = layer;
    }

    geo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
    geo.setAttribute('aScale', new THREE.InstancedBufferAttribute(scales, 3));
    geo.setAttribute('aRotation', new THREE.InstancedBufferAttribute(rotations, 1));
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    geo.setAttribute('aLayer', new THREE.InstancedBufferAttribute(layers, 1));
    geo.instanceCount = count;

    return geo;
  }

  /**
   * Animates the descent camera plunging from upper atmosphere -> dense cloud layer ->
   * breaking beneath the cloud deck to reveal the sunlit mountain flower valley.
   */
  public updateDescent(
    time: number,
    descentProgress: number,
    camera: THREE.PerspectiveCamera,
    valleyOverviewPos: THREE.Vector3,
    valleyOverviewLook: THREE.Vector3,
  ): { cloudImmersion: number; valleyRevealFactor: number } {
    const t = clamp(descentProgress, 0, 1);

    this.cloudMaterial.uniforms.uTime.value = time;
    this.skyCloudMaterial.uniforms.uTime.value = time;
    this.shaftMaterial.uniforms.uTime.value = time;

    // Descent curve:
    // Start high above the cumulus canopy (y = 245) and swoop smoothly down to valleyOverviewPos
    const camPos = this.scratchCamPos;
    if (t < 0.55) {
      const k = smoothstep(0, 0.55, t);
      camPos.lerpVectors(this.startPos, this.midCloudPos, k);
      camPos.lerp(this.breakOutPos, Math.pow(k, 2.2) * 0.45);
    } else {
      const k = smoothstep(0.55, 1.0, t);
      const easeOut = 1 - Math.pow(1 - k, 2.6);
      this.scratchMidBreak.lerpVectors(this.midCloudPos, this.breakOutPos, 0.45);
      camPos.lerpVectors(this.scratchMidBreak, valleyOverviewPos, easeOut);
    }

    // Subtle organic atmospheric turbulence inside the clouds, smoothing out upon valley arrival
    const turbAmp = Math.sin(t * Math.PI) * (1 - smoothstep(0.68, 0.95, t));
    camPos.x += Math.sin(time * 1.45) * 1.15 * turbAmp;
    camPos.y += Math.cos(time * 1.85) * 0.65 * turbAmp;

    camera.position.copy(camPos);

    // Look downward through clouds initially, then tilt horizon smoothly upward so mountains frame the breakout
    const lookBlend = smoothstep(0.08, 0.56, t);
    const finalBlend = smoothstep(0.42, 0.98, t);

    this.scratchTargetLook
      .lerpVectors(this.earlyLook, this.midLook, lookBlend)
      .lerp(valleyOverviewLook, finalBlend);
    camera.lookAt(this.scratchTargetLook);

    // Gentle aerial banking sway during cloud fly-through
    camera.rotation.z += Math.sin(t * Math.PI * 1.2) * 0.035 * (1 - smoothstep(0.75, 1.0, t));

    // Cloud density visibility: fade in seamlessly on entry (no pop) and clear gradually beneath cloud base
    const entryFadeIn = smoothstep(0.0, 0.16, t);
    const cloudDeckOpacity = entryFadeIn * (1 - smoothstep(0.62, 0.96, t));
    this.cloudMaterial.uniforms.uOpacity.value = cloudDeckOpacity;
    this.descentMesh.visible = cloudDeckOpacity > 0.004;
    const skyOpacity = lerp(0.28, 0.78, smoothstep(0.08, 0.85, t));
    this.skyCloudMaterial.uniforms.uOpacity.value = skyOpacity;
    this.skyCloudsMesh.visible = skyOpacity > 0.004;

    // Sun shafts bloom right as camera breaks beneath the cloud base
    this.shaftMaterial.uniforms.uIntensity.value =
      smoothstep(0.42, 0.72, t) * (1 - smoothstep(0.86, 1.0, t)) * 0.95;
    this.shaftsGroup.visible = t > 0.4 && t < 0.99;

    // Proximity cloud immersion factor (gives changing visibility as puffs sweep past camera)
    let localPuffDensity = 0;
    for (let i = 0; i < this.cloudCores.length; i++) {
      const c = this.cloudCores[i];
      this.scratchCore.set(c.x, c.y, c.z);
      const d = camPos.distanceTo(this.scratchCore);
      if (d < c.radius) {
        localPuffDensity = Math.max(localPuffDensity, 1 - d / c.radius);
      }
    }

    // Seamless cloud veil handoff matched to end of Space phase (~0.14 -> clears cleanly)
    const entryVeil = (1 - smoothstep(0.0, 0.24, t)) * 0.14;
    const midDeckSurge = Math.exp(-Math.pow((t - 0.36) / 0.14, 2)) * 0.02;
    const cloudImmersion = clamp(
      Math.max(entryVeil, midDeckSurge) + localPuffDensity * 0.04 * cloudDeckOpacity,
      0,
      0.16,
    );
    const valleyRevealFactor = smoothstep(0.32, 0.82, t);

    return { cloudImmersion, valleyRevealFactor };
  }

  public updateSkyClouds(time: number): void {
    this.cloudMaterial.uniforms.uOpacity.value = 0;
    this.descentMesh.visible = false;
    this.shaftsGroup.visible = false;
    this.skyCloudsMesh.visible = true;
    this.skyCloudMaterial.uniforms.uTime.value = time;
    this.skyCloudMaterial.uniforms.uOpacity.value = 0.74;
  }

  public dispose(): void {
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
  }
}
