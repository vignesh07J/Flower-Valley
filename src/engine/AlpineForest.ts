import * as THREE from 'three';
import type { QualityTier } from '../types/experience';
import { fbm2, getTerrainHeight, getTerrainNormal, mulberry32, smoothstep } from './noise';

/**
 * Ecological forest density function shared between AlpineForest (trees)
 * and ValleyTerrain (foothill flower clearings) so flowers fill clearings
 * and trees cluster organically in dense conifer stands.
 */
export function getForestGroveDensity(x: number, z: number): number {
  const dist = Math.hypot(x, z + 15);
  // Keep central flower valley & walking vista wide open
  const clearingMask = smoothstep(66, 122, dist);
  // Keep dramatic sun-pass vista (-Z corridor) lower-density so sunset peaks shine through
  const passAngle = Math.atan2(x, -z);
  const vistaGap = 1 - 0.58 * Math.exp(-Math.pow(passAngle / 0.28, 2)) * (1 - smoothstep(155, 320, dist));

  const groveA = fbm2(x * 0.011 + 4.3, z * 0.011 - 7.1, 4);
  const groveB = fbm2(x * 0.024 - 11.7, z * 0.024 + 5.8, 3);
  const raw = smoothstep(0.02, 0.52, groveA * 0.72 + groveB * 0.28 + 0.14);
  return clearingMask * vistaGap * raw;
}

/**
 * High-resolution 512x512 asymmetric conifer needle spray texture with irregular swirling twiglets,
 * dark shaded interior woody core, and airy feathery spruce/pine needle whorls.
 */
function createConiferSprayTexture(species: 'fir' | 'pine', seed: number): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const rng = mulberry32(seed);
  const cx = size * 0.5;

  // Woody central shoot (deep olive-charcoal so backlit crowns never show flat orange streaks)
  ctx.strokeStyle = species === 'fir' ? 'rgba(24, 28, 20, 0.88)' : 'rgba(28, 28, 21, 0.88)';
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.96);
  ctx.quadraticCurveTo(cx + (rng() - 0.5) * 22, size * 0.52, cx + (rng() - 0.5) * 14, size * 0.08);
  ctx.stroke();

  const branchStep = species === 'fir' ? 0.020 : 0.028;
  for (let yFrac = 0.07; yFrac <= 0.93; yFrac += branchStep) {
    // Organic irregular cluster contour (never a symmetric herringbone paddle!)
    if (rng() < 0.14 && yFrac > 0.18 && yFrac < 0.82) continue;
    const by = size * yFrac + (rng() - 0.5) * 7.0;
    const envelope =
      species === 'fir'
        ? 0.08 + 0.42 * Math.sin(Math.pow(1 - yFrac, 0.62) * Math.PI * 0.92) * (0.68 + rng() * 0.54)
        : 0.11 + 0.39 * Math.sin(Math.pow(1 - yFrac, 0.52) * Math.PI * 0.95) * (0.64 + rng() * 0.62);

    for (const side of [-1, 1]) {
      const span = size * envelope * (0.68 + rng() * 0.46);
      const rise = species === 'fir' ? span * (0.20 + rng() * 0.24) : span * (0.12 + rng() * 0.30);
      const endX = cx + side * span;
      const endY = by - rise;

      // Secondary woody shootlet
      ctx.strokeStyle = 'rgba(22, 30, 20, 0.78)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx + (rng() - 0.5) * 4, by);
      ctx.quadraticCurveTo(cx + side * span * 0.48, by - rise * 0.32 + 7, endX, endY);
      ctx.stroke();

      // Inner feathered foliage body preserves distant mipmap fullness
      ctx.strokeStyle = species === 'fir' ? 'rgba(26, 56, 36, 0.68)' : 'rgba(32, 58, 28, 0.66)';
      ctx.lineWidth = species === 'fir' ? 5.2 : 4.6;
      ctx.beginPath();
      ctx.moveTo(cx + side * span * 0.06, by);
      ctx.quadraticCurveTo(cx + side * span * 0.46, by - rise * 0.32 + 4, cx + side * span * 0.88, by - rise * 0.88);
      ctx.stroke();

      // Radiating irregular organic conifer needle tufts & secondary sub-twigs
      const needleCount = Math.max(10, Math.floor(span / (species === 'fir' ? 3.5 : 4.1)));
      for (let i = 0; i < needleCount; i++) {
        const t = i / needleCount;
        const px = cx + side * span * t;
        const py = by - rise * t + (1 - t) * t * 6;
        const cluster = species === 'fir' ? 4 : 3;

        for (let n = 0; n < cluster; n++) {
          const baseAng = side > 0 ? -0.48 : -Math.PI + 0.48;
          const ang = baseAng + (rng() - 0.5) * (species === 'fir' ? 1.85 : 2.15);
          const len = (species === 'fir' ? 10 : 14) + rng() * (species === 'fir' ? 16 : 18);
          const shade = 0.72 + t * 0.36 + (rng() - 0.5) * 0.26;

          let r: number;
          let g: number;
          let b: number;
          if (species === 'fir') {
            // Deep alpine spruce green -> fresher emerald tip needles
            r = Math.min(255, Math.round((32 + t * 14) * shade));
            g = Math.min(255, Math.round((84 + t * 22) * shade));
            b = Math.min(255, Math.round((50 + t * 8) * shade));
          } else {
            // Lush mountain pine green -> warm mossy tip contrast
            r = Math.min(255, Math.round((42 + t * 16) * shade));
            g = Math.min(255, Math.round((88 + t * 20) * shade));
            b = Math.min(255, Math.round((40 + t * 6) * shade));
          }
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
          ctx.lineWidth = species === 'fir' ? 2.3 : 2.0;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
          ctx.stroke();
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

interface TreeArchetypeGeo {
  trunk: THREE.BufferGeometry;
  foliage: THREE.BufferGeometry;
}

/**
 * Merges an array of non-indexed BufferGeometries preserving position, normal, uv, and optional color.
 */
function mergeSimpleGeos(parts: THREE.BufferGeometry[], withColor: boolean): THREE.BufferGeometry {
  const nonIdx = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const totalV = nonIdx.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(totalV * 3);
  const nor = new Float32Array(totalV * 3);
  const uv = new Float32Array(totalV * 2);
  const col = withColor ? new Float32Array(totalV * 3) : null;

  let off = 0;
  for (const g of nonIdx) {
    if (!g.attributes.normal) g.computeVertexNormals();
    pos.set(g.attributes.position.array as Float32Array, off * 3);
    nor.set(g.attributes.normal.array as Float32Array, off * 3);
    uv.set(g.attributes.uv.array as Float32Array, off * 2);
    if (col && g.attributes.color) {
      col.set(g.attributes.color.array as Float32Array, off * 3);
    }
    off += g.attributes.position.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

/**
 * Builds an asymmetric, natural alpine conifer (zero flat pagoda disc whorls).
 * Uses spiral-distributed drooping arched boughs + slight curved trunk + real bark UV tiling.
 */
function buildConiferArchetype(opts: {
  seed: number;
  height: number;
  crownStart: number;
  baseRadius: number;
  maxSpread: number;
  boughCount: number;
  droopBase: number;
  isPine: boolean;
  lod: 0 | 1;
}): TreeArchetypeGeo {
  const rng = mulberry32(opts.seed);
  const trunkParts: THREE.BufferGeometry[] = [];
  const foliageParts: THREE.BufferGeometry[] = [];

  // Slightly crooked natural tapered trunk
  const bendX = (rng() - 0.5) * 0.45;
  const bendZ = (rng() - 0.5) * 0.45;
  const segsY = opts.lod === 0 ? 5 : 3;
  const radialSegs = opts.lod === 0 ? 7 : 5;
  const trunk = new THREE.CylinderGeometry(opts.baseRadius * 0.14, opts.baseRadius, opts.height, radialSegs, segsY);
  trunk.translate(0, opts.height * 0.5, 0);
  const tp = trunk.attributes.position;
  const tuv = trunk.attributes.uv;
  for (let i = 0; i < tp.count; i++) {
    const t = tp.getY(i) / opts.height;
    tp.setX(i, tp.getX(i) + bendX * t * t);
    tp.setZ(i, tp.getZ(i) + bendZ * t * t);
    tuv.setXY(i, tuv.getX(i) * 1.4, t * 4.2);
  }
  trunk.computeVertexNormals();
  trunkParts.push(trunk);

  // Spiral asymmetric bough distribution with cambered 3D cluster tufts (breaks horizontal card tiers completely!)
  const goldenAngle = 2.3999632;
  let angleAcc = rng() * Math.PI * 2;
  const boughCount = opts.lod === 0 ? opts.boughCount : Math.max(26, Math.round(opts.boughCount * 0.78));

  for (let i = 0; i < boughCount; i++) {
    const frac = i / Math.max(1, boughCount - 1);
    // Occasional small canopy window (kept restrained so crowns never look broken or bare)
    if (frac > 0.18 && frac < 0.74 && rng() < 0.06) {
      angleAcc += goldenAngle * 1.35;
      continue;
    }
    const yFrac = opts.crownStart + (1 - opts.crownStart) * frac + (rng() - 0.5) * 0.044;
    const clampedYFrac = Math.max(opts.crownStart * 0.78, Math.min(0.97, yFrac));
    const y = clampedYFrac * opts.height;

    const tx = bendX * clampedYFrac * clampedYFrac;
    const tz = bendZ * clampedYFrac * clampedYFrac;

    angleAcc += goldenAngle + (rng() - 0.5) * 0.98;
    // Irregular organic branch reach (occasional protruding boughs & shorter inner tufts break uniform cone outlines)
    const spireProfile = opts.isPine
      ? Math.pow(1 - frac * 0.74, 0.54) * (0.58 + rng() * 0.68)
      : Math.pow(1 - frac * 0.80, 0.58) * (0.60 + rng() * 0.66);

    const boughLen = Math.max(0.75, opts.maxSpread * spireProfile * (opts.lod === 1 ? 1.10 : 0.98));
    const droop = opts.isPine
      ? opts.droopBase * (0.62 - frac * 0.58) + (rng() - 0.5) * 0.34
      : opts.droopBase * (1.02 - frac * 0.76) + (rng() - 0.5) * 0.26;

    const whorlShade = 0.80 + 0.20 * Math.sin(i * 2.1 + rng() * 1.4);
    const aoBase = (0.44 + frac * 0.48 + (rng() - 0.5) * 0.12) * whorlShade;

    // Two distinct sub-sprigs per bough with different widths, pitches & 3D convex camber
    // instead of symmetric flat rectangular X-cards!
    const sprigCount = opts.lod === 0 ? 2 : 2;
    for (let c = 0; c < sprigCount; c++) {
      const subScale = c === 0 ? 1.0 : 0.76 + rng() * 0.22;
      const curLen = boughLen * subScale;
      const curW = curLen * (opts.isPine ? 0.86 : 0.76) * (0.85 + rng() * 0.30);
      const card = new THREE.PlaneGeometry(curW, curLen, opts.lod === 0 ? 2 : 1, opts.lod === 0 ? 2 : 1);
      const cp = card.attributes.position;
      const colArr = new Float32Array(cp.count * 3);
      for (let v = 0; v < cp.count; v++) {
        const lenT = Math.max(0, Math.min(1, (cp.getY(v) + curLen * 0.5) / curLen));
        const widT = Math.abs(cp.getX(v)) / Math.max(0.01, curW * 0.5);
        // 3D convex needle-cushion camber across width AND graceful arch along length eliminates flat planar silhouettes
        const archLen = -Math.pow(lenT, 1.75) * curLen * (opts.isPine ? 0.18 : 0.28);
        const camberW = -widT * widT * curW * 0.14;
        cp.setZ(v, cp.getZ(v) + archLen + camberW);

        // Soft interior trunk cavity shading (0.44 near trunk -> 0.96 sunlit tips)
        const cavityAO = 0.44 + 0.52 * Math.pow(lenT, 0.75);
        const cardShade = c === 0 ? 0.92 : 1.05;
        const lum = Math.min(0.95, aoBase * cavityAO * cardShade);
        colArr[v * 3] = lum * (0.88 + 0.14 * lenT);
        colArr[v * 3 + 1] = lum * (0.98 + 0.05 * lenT);
        colArr[v * 3 + 2] = lum * (1.06 - 0.12 * lenT);
      }
      card.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      card.translate(0, curLen * 0.44, 0);
      // Mix steeper upward sprigs on upper/secondary sub-cards to fill horizontal gaps organically
      const sprigPitch = droop + (c === 1 ? -0.32 - rng() * 0.22 : (rng() - 0.5) * 0.16);
      card.rotateX(-Math.PI * 0.5 + sprigPitch);
      card.rotateZ(c === 0 ? -0.44 + (rng() - 0.5) * 0.24 : 0.56 + (rng() - 0.5) * 0.28);
      card.rotateY(angleAcc + (c === 1 ? (rng() - 0.5) * 0.52 : 0));
      card.translate(tx, y + (c === 1 ? curLen * 0.08 : 0), tz);
      card.computeVertexNormals();
      foliageParts.push(card);
    }
  }

  // Tapered spiral conifer leader shoots (rotate FIRST around local base, then translate to crown apex!)
  for (let l = 0; l < 7; l++) {
    const lf = l / 6;
    const tHeight = opts.height * (0.14 - lf * 0.06);
    const tWidth = opts.maxSpread * (0.34 - lf * 0.19);
    const tip = new THREE.PlaneGeometry(tWidth, tHeight, 1, 1);
    const tpArr = tip.attributes.position;
    const colArr = new Float32Array(tpArr.count * 3);
    for (let v = 0; v < tpArr.count; v++) {
      const yT = Math.max(0, Math.min(1, (tpArr.getY(v) + tHeight * 0.5) / tHeight));
      const lum = 0.62 + yT * 0.34;
      colArr[v * 3] = lum * 0.92;
      colArr[v * 3 + 1] = lum;
      colArr[v * 3 + 2] = lum * 0.96;
    }
    tip.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    const apexYFrac = 0.85 + lf * 0.105;
    const apexTx = bendX * apexYFrac * apexYFrac;
    const apexTz = bendZ * apexYFrac * apexYFrac;
    tip.translate(0, tHeight * 0.36, 0);
    tip.rotateX(-0.20 + (rng() - 0.5) * 0.24);
    tip.rotateZ((rng() - 0.5) * 0.28);
    tip.rotateY(l * goldenAngle + rng() * 0.55);
    tip.translate(apexTx, opts.height * apexYFrac, apexTz);
    tip.computeVertexNormals();
    foliageParts.push(tip);
  }

  return {
    trunk: mergeSimpleGeos(trunkParts, false),
    foliage: mergeSimpleGeos(foliageParts, true),
  };
}

/**
 * Multi-species alpine conifer forest (tall fir/spruce, broad mountain pine, young saplings)
 * using real Poly Haven CC0 bark texture, spiral asymmetric bough cards, ecological groves,
 * and dual-tier GPU instancing (only ~6-12 draw calls for ~680+ trees).
 */
export class AlpineForest {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly tiers: Array<{
    lod0: THREE.InstancedMesh[];
    lod1: THREE.InstancedMesh[];
    max0: number;
    max1: number;
  }> = [];

  constructor(quality: QualityTier, sharedTime?: { value: number }) {
    const texLoader = new THREE.TextureLoader();
    const barkTex = texLoader.load('/textures/pine_bark_diff.jpg');
    barkTex.colorSpace = THREE.SRGBColorSpace;
    barkTex.wrapS = THREE.RepeatWrapping;
    barkTex.wrapT = THREE.RepeatWrapping;
    this.disposables.push(barkTex);

    const firTex = createConiferSprayTexture('fir', 3107);
    const pineTex = createConiferSprayTexture('pine', 8241);
    this.disposables.push(firTex, pineTex);

    const timeUniform = sharedTime ?? { value: 0 };
    const sunDirUniform = { value: new THREE.Vector3(-0.46, 0.115, -0.88).normalize() };
    const patchConiferWind = (mat: THREE.MeshStandardMaterial, swayAmp: number) => {
      mat.customProgramCacheKey = () => `conifer_wind_m81_v1_${swayAmp}`;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = timeUniform;
        shader.uniforms.uSwayAmp = { value: swayAmp };
        shader.uniforms.uSunDir = sunDirUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            /* glsl */ `
            #include <common>
            uniform float uTime;
            uniform float uSwayAmp;
            varying vec3 vTreeWorldPos;
            varying float vTreeHeightFrac;
            varying float vCrownOuterFrac;
            varying vec3 vCrownNormalView;
          `,
          )
          .replace(
            '#include <begin_vertex>',
            /* glsl */ `
            #include <begin_vertex>
            #ifdef USE_INSTANCING
              mat4 instMat = instanceMatrix;
              vec3 treeOrigin = (instMat * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
            #else
              mat4 instMat = mat4(1.0);
              vec3 treeOrigin = vec3(0.0);
            #endif
            float hNorm = clamp((position.y - 0.8) / 11.5, 0.0, 1.3);
            vTreeHeightFrac = clamp(hNorm, 0.0, 1.0);
            vCrownOuterFrac = clamp(length(position.xz) / 2.1, 0.0, 1.0);
            // Smooth 3D volumetric conical crown normal avoids DoubleSide card stripes while restoring sunlit/shadow volume!
            vec3 crownObjNorm = normalize(vec3(position.x, (vTreeHeightFrac * 0.72 + 0.36) * 1.45, position.z));
            vec3 crownWorldNorm = normalize((modelMatrix * instMat * vec4(crownObjNorm, 0.0)).xyz);
            vCrownNormalView = normalize((viewMatrix * vec4(crownWorldNorm, 0.0)).xyz);

            float treePhase = fract(sin(dot(treeOrigin.xz, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
            float macro = sin(uTime * 0.58 + treeOrigin.x * 0.045 + treeOrigin.z * 0.038 + treePhase);
            float eddy = cos(uTime * 1.15 + position.y * 0.42 + treePhase * 1.7) * 0.32;
            float flex = hNorm * hNorm * uSwayAmp;
            transformed.x += (macro + eddy) * flex;
            transformed.z += (macro * 0.55 - eddy * 0.65) * flex;
          `,
          )
          .replace(
            '#include <worldpos_vertex>',
            /* glsl */ `
            #include <worldpos_vertex>
            #ifdef USE_INSTANCING
              vTreeWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
            #else
              vTreeWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
            #endif
          `,
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            /* glsl */ `
            #include <common>
            uniform vec3 uSunDir;
            varying vec3 vTreeWorldPos;
            varying float vTreeHeightFrac;
            varying float vCrownOuterFrac;
            varying vec3 vCrownNormalView;
          `,
          )
          .replace(
            '#include <color_fragment>',
            /* glsl */ `
            #include <color_fragment>
            // Apply crown interior depth BEFORE lighting instead of crushing shadows after
            float crownDepth = mix(0.68, 1.08, smoothstep(0.0, 0.85, vTreeHeightFrac));
            diffuseColor.rgb *= crownDepth;
          `,
          )
          .replace(
            '#include <normal_fragment_maps>',
            /* glsl */ `
            #include <normal_fragment_maps>
            normal = normalize(vCrownNormalView);
          `,
          )
          .replace(
            '#include <lights_fragment_end>',
            /* glsl */ `
            #include <lights_fragment_end>
            // Preserve crisp sunlit evergreen foliage response without clamping crowns into black silhouettes
            float ddLum = dot(reflectedLight.directDiffuse, vec3(0.2126, 0.7152, 0.0722));
            if (ddLum > 0.24) {
              reflectedLight.directDiffuse *= 0.24 / ddLum;
            }
            reflectedLight.directDiffuse *= vec3(0.46, 0.96, 0.76);
            reflectedLight.directSpecular *= 0.10;
            // Balanced twilight blue-spruce ambient bounce keeps shadowed trees clearly readable in hills & backlighting
            float shadeFill = mix(0.88, 0.44, vTreeHeightFrac);
            reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.11, 0.20, 0.26) * shadeFill;
            reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.08, 0.15, 0.06) * vCrownOuterFrac * (0.35 + 0.65 * vTreeHeightFrac);
          `,
          )
          .replace(
            '#include <alphatest_fragment>',
            /* glsl */ `
            // Distance-aware mipmap alpha preservation keeps distant LOD1 crowns lush and full
            float cMipDist = length(vTreeWorldPos.xz - cameraPosition.xz);
            diffuseColor.a = clamp(diffuseColor.a * mix(1.0, 1.85, smoothstep(78.0, 265.0, cMipDist)), 0.0, 1.0);
            #include <alphatest_fragment>
          `,
          )
          .replace(
            '#include <emissivemap_fragment>',
            /* glsl */ `
            #include <emissivemap_fragment>
            // Subtle sunlit edge needle translucency on perimeter silhouettes + faint cool forest floor bounce
            vec3 tvDir = normalize(cameraPosition - vTreeWorldPos);
            float tBacklit = pow(clamp(dot(-tvDir, uSunDir), 0.0, 1.0), 3.6);
            vec3 warmRim = vec3(0.14, 0.20, 0.08) * tBacklit * smoothstep(0.38, 0.95, vCrownOuterFrac) * smoothstep(0.28, 0.92, vTreeHeightFrac);
            vec3 coolShadowBounce = vec3(0.016, 0.044, 0.048) * (0.55 + vTreeHeightFrac * 0.45);
            totalEmissiveRadiance += diffuseColor.rgb * (warmRim + vec3(0.022)) + coolShadowBounce * 0.26;
          `,
          );
      };
    };

    const barkMat = new THREE.MeshStandardMaterial({
      map: barkTex,
      color: new THREE.Color('#c8bba8'),
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.24,
    });
    barkMat.customProgramCacheKey = () => 'conifer_bark_m81_v1';
    barkMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_end>',
        /* glsl */ `
        #include <lights_fragment_end>
        // Prevent distant shaded conifer trunks from collapsing into flat pitch-black vertical rectangles
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(0.14, 0.13, 0.13);
      `,
      );
    };
    const firMat = new THREE.MeshStandardMaterial({
      map: firTex,
      alphaTest: 0.22,
      side: THREE.DoubleSide,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.16,
    });
    const pineMat = new THREE.MeshStandardMaterial({
      map: pineTex,
      alphaTest: 0.22,
      side: THREE.DoubleSide,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.16,
    });
    patchConiferWind(firMat, 0.14);
    patchConiferWind(pineMat, 0.16);
    this.disposables.push(barkMat, firMat, pineMat);

    const specs = [
      {
        name: 'fir',
        foliageMat: firMat,
        lod0Count: 95,
        lod1Count: 205,
        seed: 44101,
        height: 14.5,
        crownStart: 0.11,
        baseRadius: 0.25,
        maxSpread: 2.95,
        boughCount: 48,
        droopBase: 0.34,
        isPine: false,
        r0: [72, 210] as [number, number],
        r1: [210, 460] as [number, number],
        scaleRange: [0.74, 1.42] as [number, number],
      },
      {
        name: 'elder_spruce',
        foliageMat: firMat,
        lod0Count: 35,
        lod1Count: 70,
        seed: 77419,
        height: 16.4,
        crownStart: 0.16,
        baseRadius: 0.31,
        maxSpread: 3.45,
        boughCount: 52,
        droopBase: 0.42,
        isPine: false,
        r0: [76, 225] as [number, number],
        r1: [225, 470] as [number, number],
        scaleRange: [0.80, 1.36] as [number, number],
      },
      {
        name: 'pine',
        foliageMat: pineMat,
        lod0Count: 65,
        lod1Count: 145,
        seed: 55203,
        height: 12.2,
        crownStart: 0.25,
        baseRadius: 0.28,
        maxSpread: 3.55,
        boughCount: 40,
        droopBase: 0.18,
        isPine: true,
        r0: [76, 220] as [number, number],
        r1: [220, 440] as [number, number],
        scaleRange: [0.70, 1.36] as [number, number],
      },
      {
        name: 'sapling',
        foliageMat: firMat,
        lod0Count: 60,
        lod1Count: 70,
        seed: 66307,
        height: 8.2,
        crownStart: 0.08,
        baseRadius: 0.17,
        maxSpread: 2.05,
        boughCount: 36,
        droopBase: 0.28,
        isPine: false,
        r0: [68, 185] as [number, number],
        r1: [185, 320] as [number, number],
        scaleRange: [0.68, 1.28] as [number, number],
      },
    ];

    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();

    for (const sp of specs) {
      const g0 = buildConiferArchetype({ ...sp, lod: 0 });
      const g1 = buildConiferArchetype({ ...sp, lod: 1 });
      this.disposables.push(g0.trunk, g0.foliage, g1.trunk, g1.foliage);

      const trunk0 = new THREE.InstancedMesh(g0.trunk, barkMat, sp.lod0Count);
      const fol0 = new THREE.InstancedMesh(g0.foliage, sp.foliageMat, sp.lod0Count);
      const trunk1 = new THREE.InstancedMesh(g1.trunk, barkMat, sp.lod1Count);
      const fol1 = new THREE.InstancedMesh(g1.foliage, sp.foliageMat, sp.lod1Count);

      // Trees sit strictly at r >= 68 m around (0, -15), well outside the +-24 m central shadow frustum
      trunk0.receiveShadow = false;
      fol0.receiveShadow = false;
      fol1.receiveShadow = false;
      // Distant trees skip casting shadow into the tight central meadow shadow frustum

      const rng = mulberry32(sp.seed + 91);
      const populate = (
        tMesh: THREE.InstancedMesh,
        fMesh: THREE.InstancedMesh,
        target: number,
        [rMin, rMax]: [number, number],
      ) => {
        let placed = 0;
        let guard = 0;
        while (placed < target && guard < target * 18) {
          guard++;
          const ang = rng() * Math.PI * 2;
          const dist = rMin + Math.pow(rng(), 0.85) * (rMax - rMin);
          const x = Math.cos(ang) * dist;
          const z = Math.sin(ang) * dist - 15;

          const grove = getForestGroveDensity(x, z);
          if (rng() > grove * 1.15) continue;

          const y = getTerrainHeight(x, z);
          const [, ny] = getTerrainNormal(x, z, 1.8);
          if (y > 60 || ny < 0.74) continue;

          const s = sp.scaleRange[0] + rng() * (sp.scaleRange[1] - sp.scaleRange[0]);
          const sy = s * (0.74 + rng() * 0.54);
          dummy.position.set(x, y - 1.25 * s, z);
          dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
          dummy.scale.set(s * (0.82 + rng() * 0.42), sy, s * (0.82 + rng() * 0.42));
          dummy.updateMatrix();

          tMesh.setMatrixAt(placed, dummy.matrix);
          fMesh.setMatrixAt(placed, dummy.matrix);

          // Natural varied alpine evergreen hues (blue-spruce, alpine emerald, olive pine, mossy spruce)
          const lShift = 0.72 + rng() * 0.42;
          const hueShift = (rng() - 0.5) * 0.20;
          if (sp.isPine) {
            tint.setRGB(lShift * (0.80 + hueShift * 0.65), lShift * 1.03, lShift * (0.72 - hueShift * 0.45));
          } else {
            tint.setRGB(lShift * (0.68 + hueShift * 0.50), lShift * 1.00, lShift * (0.88 - hueShift * 0.38));
          }
          fMesh.setColorAt(placed, tint);
          placed++;
        }

        tMesh.count = placed;
        fMesh.count = placed;
        tMesh.instanceMatrix.needsUpdate = true;
        fMesh.instanceMatrix.needsUpdate = true;
        if (fMesh.instanceColor) fMesh.instanceColor.needsUpdate = true;
        tMesh.computeBoundingSphere();
        fMesh.computeBoundingSphere();
        return placed;
      };

      const max0 = populate(trunk0, fol0, sp.lod0Count, sp.r0);
      const max1 = populate(trunk1, fol1, sp.lod1Count, sp.r1);

      this.group.add(trunk0, fol0, trunk1, fol1);
      this.tiers.push({
        lod0: [trunk0, fol0],
        lod1: [trunk1, fol1],
        max0,
        max1,
      });
    }

    // Low spreading dwarf mountain-pine / juniper feathering (eliminates blocky oval gumdrop shrub mounds)
    const shrubParts: THREE.BufferGeometry[] = [];
    const srng = mulberry32(77213);
    for (let k = 0; k < 7; k++) {
      const sLen = 0.92 + srng() * 0.48;
      const sW = 0.72 + srng() * 0.32;
      const card = new THREE.PlaneGeometry(sW, sLen, 1, 2);
      const cp = card.attributes.position;
      const cols = new Float32Array(cp.count * 3);
      for (let v = 0; v < cp.count; v++) {
        const lenT = Math.max(0, Math.min(1, (cp.getY(v) + sLen * 0.5) / sLen));
        cp.setZ(v, cp.getZ(v) - Math.pow(lenT, 1.7) * sLen * 0.24);
        const lum = 0.46 + 0.50 * lenT;
        cols[v * 3] = lum * 0.90;
        cols[v * 3 + 1] = lum;
        cols[v * 3 + 2] = lum * 0.88;
      }
      card.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      card.translate(0, sLen * 0.44, 0);
      card.rotateX(-Math.PI * 0.5 + 0.32 + srng() * 0.28);
      card.rotateZ((srng() - 0.5) * 0.45);
      card.rotateY((k / 7) * Math.PI * 2 + srng() * 0.5);
      card.translate(0, 0.08 + srng() * 0.14, 0);
      card.computeVertexNormals();
      shrubParts.push(card);
    }
    const shrubGeo = mergeSimpleGeos(shrubParts, true);
    this.disposables.push(shrubGeo);

    const shrubMax = 320;
    const shrubInst = new THREE.InstancedMesh(shrubGeo, pineMat, shrubMax);
    // Forest-margin shrubs sit at dist >= 54 m around (0, -15), strictly outside the +-24 m shadow frustum
    shrubInst.receiveShadow = false;
    const shRng = mulberry32(99017);
    let shPlaced = 0;
    let shGuard = 0;
    while (shPlaced < shrubMax && shGuard < shrubMax * 14) {
      shGuard++;
      const ang = shRng() * Math.PI * 2;
      const dist = 54 + Math.pow(shRng(), 0.78) * 195;
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist - 15;
      const grove = getForestGroveDensity(x, z);
      // Cluster naturally along forest margins (grove ~ 0.15..0.85)
      if (shRng() > Math.max(0.18, grove * 1.15)) continue;
      const y = getTerrainHeight(x, z);
      const [, ny] = getTerrainNormal(x, z, 1.4);
      if (y > 54 || ny < 0.76) continue;
      const s = 0.65 + shRng() * 1.15;
      dummy.position.set(x, y - 0.16 * s, z);
      dummy.rotation.set((shRng() - 0.5) * 0.16, shRng() * Math.PI * 2, (shRng() - 0.5) * 0.16);
      dummy.scale.set(s * (0.9 + shRng() * 0.35), s * (0.7 + shRng() * 0.45), s * (0.9 + shRng() * 0.35));
      dummy.updateMatrix();
      shrubInst.setMatrixAt(shPlaced, dummy.matrix);
      const l = 0.86 + shRng() * 0.32;
      tint.setRGB(l * 0.92, l * 1.06, l * 0.86);
      shrubInst.setColorAt(shPlaced, tint);
      shPlaced++;
    }
    shrubInst.count = shPlaced;
    shrubInst.instanceMatrix.needsUpdate = true;
    if (shrubInst.instanceColor) shrubInst.instanceColor.needsUpdate = true;
    shrubInst.computeBoundingSphere();
    this.group.add(shrubInst);
    this.tiers.push({ lod0: [shrubInst], lod1: [], max0: shPlaced, max1: 0 });

    this.setQuality(quality);
  }

  public setQuality(quality: QualityTier): void {
    const f0 = quality === 'high' ? 1.0 : quality === 'medium' ? 0.72 : 0.42;
    const f1 = quality === 'high' ? 1.0 : quality === 'medium' ? 0.65 : 0.35;
    for (const tier of this.tiers) {
      const c0 = Math.max(8, Math.round(tier.max0 * f0));
      const c1 = Math.max(12, Math.round(tier.max1 * f1));
      for (const m of tier.lod0) m.count = c0;
      for (const m of tier.lod1) m.count = c1;
    }
  }

  public dispose(): void {
    for (const d of this.disposables) d.dispose();
  }
}
