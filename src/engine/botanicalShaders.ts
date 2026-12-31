import * as THREE from 'three';

export interface BotanicalSharedUniforms {
  uTime: { value: number };
  uWalkerPos: { value: THREE.Vector3 };
  uWalkerActive: { value: number };
  uSunDir: { value: THREE.Vector3 };
  /** 1.0 on LOW tier for lightweight single-sine wind without multi-octave noise */
  uSimpleWind: { value: number };
  /** Live world-space camera position for seamless per-instance GPU LOD crossfade */
  uCameraPos?: { value: THREE.Vector3 };
}

export interface BotanicalWindOptions {
  shared: BotanicalSharedUniforms;
  /** Physical stem/blade flexibility multiplier */
  flexibility: number;
  /** Additional high-frequency petal/tip flutter */
  flutter: number;
  /** Backlit subsurface scattering intensity (0.14..0.38 for natural daylight) */
  subsurface: number;
  /** If true, reads aSwayWeight vertex attribute; if false, derives sway from position.y / modelHeight */
  useSwayAttribute: boolean;
  /** Reference height (meters) when useSwayAttribute is false */
  modelHeight?: number;
  /** Enables per-instance color tinting via instanceColor when vertexColors is true */
  useInstanceColor?: boolean;
  /** Continuous per-instance LOD fade distances: (fadeInStart, fadeInEnd, fadeOutStart, fadeOutEnd) */
  lodBands?: THREE.Vector4;
}

const DEFAULT_CAMERA_POS = { value: new THREE.Vector3() };
const DEFAULT_LOD_BANDS = new THREE.Vector4(-1, -1, -1, -1);

/**
 * Patches a MeshStandardMaterial with organic non-synchronized multi-frequency
 * wind gusts, species flexibility & phase lag, interactive walker parting,
 * realistic sunlit petal/leaf subsurface translucency, and smooth Bayer LOD crossfade.
 */
export function applyBotanicalWindShader(
  mat: THREE.MeshStandardMaterial,
  opts: BotanicalWindOptions,
): THREE.MeshStandardMaterial {
  const modelH = Math.max(0.12, opts.modelHeight ?? 0.5);
  const lodBandsVec = opts.lodBands ?? DEFAULT_LOD_BANDS;
  const keyParts = [
    opts.useSwayAttribute ? 'SWAY_ATTR' : 'SWAY_Y',
    opts.useInstanceColor ? 'INST_COL' : 'NO_INST_COL',
    'LOD4',
  ].join('_');

  mat.customProgramCacheKey = () => `botanical_pbr_v4_${keyParts}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = opts.shared.uTime;
    shader.uniforms.uWalkerPos = opts.shared.uWalkerPos;
    shader.uniforms.uWalkerActive = opts.shared.uWalkerActive;
    shader.uniforms.uSunDir = opts.shared.uSunDir;
    shader.uniforms.uSimpleWind = opts.shared.uSimpleWind;
    shader.uniforms.uCameraPos = opts.shared.uCameraPos ?? DEFAULT_CAMERA_POS;
    shader.uniforms.uLodBands = { value: lodBandsVec };
    shader.uniforms.uFlexibility = { value: opts.flexibility };
    shader.uniforms.uFlutter = { value: opts.flutter };
    shader.uniforms.uSubsurface = { value: opts.subsurface };
    shader.uniforms.uModelHeight = { value: modelH };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${opts.useSwayAttribute ? 'attribute float aSwayWeight;' : ''}
        uniform float uTime;
        uniform vec3 uWalkerPos;
        uniform float uWalkerActive;
        uniform float uSimpleWind;
        uniform vec3 uCameraPos;
        uniform vec4 uLodBands;
        uniform float uFlexibility;
        uniform float uFlutter;
        uniform float uModelHeight;
        varying vec3 vBotanicalWorldPos;
        varying float vBotanicalHeight;
        varying float vBotanicalSeed;
        varying float vLodFade;
        varying float vLodIsIn;

        float hashWind(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
      `,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 instOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #else
          vec4 instOrigin = vec4(0.0, 0.0, 0.0, 1.0);
        #endif
        vec3 worldCenter = (modelMatrix * instOrigin).xyz;

        float lodAlpha = 1.0;
        float lodIsIn = 0.0;
        #ifdef USE_INSTANCING
          if (uLodBands.y > uLodBands.x || uLodBands.w > uLodBands.z) {
            float camDist = length(worldCenter - uCameraPos);
            if (uLodBands.y > uLodBands.x) {
              float fin = smoothstep(uLodBands.x, uLodBands.y, camDist);
              if (fin < 0.999) {
                lodAlpha = fin;
                lodIsIn = 1.0;
              }
            }
            if (uLodBands.w > uLodBands.z) {
              float fout = 1.0 - smoothstep(uLodBands.z, uLodBands.w, camDist);
              if (fout < lodAlpha) {
                lodAlpha = fout;
                lodIsIn = 0.0;
              }
            }
          }
        #endif
        vLodFade = lodAlpha;
        vLodIsIn = lodIsIn;

        float swayRaw = ${
          opts.useSwayAttribute
            ? 'aSwayWeight'
            : 'clamp(position.y / uModelHeight, 0.0, 1.25)'
        };
        float plantSeed = hashWind(floor(worldCenter.xz * 10.0) * 0.1 + worldCenter.xz * 0.37);
        vBotanicalHeight = swayRaw;
        vBotanicalSeed = plantSeed;

        if (lodAlpha <= 0.002) {
          transformed = vec3(0.0);
        } else {
          float bendProfile = swayRaw * swayRaw;
          // Strict root anchor prevents base vertices from sliding or detaching from soil
          float rootLock = smoothstep(0.0, 0.08, swayRaw);

          vec3 windOffset;
          if (uSimpleWind > 0.5) {
            float w = sin(worldCenter.x * 0.22 + worldCenter.z * 0.16 - uTime * 1.45) * 0.065 * uFlexibility;
            windOffset = vec3(w * bendProfile, -abs(w) * 0.12 * bendProfile, w * 0.5 * bendProfile);
          } else {
            float phaseLag = (1.0 - clamp(uFlexibility * 0.5, 0.1, 0.8)) * 0.92 + plantSeed * 2.85;

            float tWind = uTime - phaseLag * 0.38;
            // Broad organic valley-wide travelling wave band curving gently across the meadow
            float bandPhase = dot(worldCenter.xz, vec2(0.036, 0.025)) + sin(worldCenter.x * 0.018 - worldCenter.z * 0.014) * 1.35;
            float valleySwell = smoothstep(0.12, 0.96, sin(bandPhase - uTime * 0.42) * 0.5 + 0.5);
            float macroWave = sin(worldCenter.x * 0.12 + worldCenter.z * 0.095 - tWind * 1.08);
            float crossEddy = cos(worldCenter.x * 0.26 - worldCenter.z * 0.21 - tWind * 0.76) * 0.55;
            float localSwirl = sin(worldCenter.x * 0.082 - worldCenter.z * 0.092 + uTime * 0.28) * 0.26;

            float amp = (0.032 + valleySwell * 0.078) * uFlexibility * (0.74 + plantSeed * 0.52);
            float dirAngle = 0.46 + sin(uTime * 0.16) * 0.22 + localSwirl + crossEddy * 0.32;
            vec2 windDir = vec2(cos(dirAngle), sin(dirAngle));

            float swayScalar = (0.34 * valleySwell + macroWave * 0.48 + crossEddy * 0.30) * amp;
            // Subtle secondary head-bob lag slightly behind stem flex
            float headLag = sin(tWind * 1.25 - swayRaw * 0.95 + plantSeed * 3.1) * 0.011 * uFlutter * bendProfile;
            float tipFlutter = sin(uTime * (3.5 + plantSeed * 2.6) + worldCenter.x * 3.2 + worldCenter.z * 2.8)
              * uFlutter * clamp(swayRaw - 0.50, 0.0, 1.0) * 0.018;
            float tipLift = cos(uTime * (2.3 + plantSeed * 1.4) + worldCenter.x * 1.8) * uFlutter * 0.004 * bendProfile;

            windOffset = vec3(
              windDir.x * swayScalar * bendProfile + tipFlutter + headLag,
              max(-0.072 * bendProfile, -abs(swayScalar) * 0.14 * bendProfile + tipLift),
              windDir.y * swayScalar * bendProfile + tipFlutter * 0.72 + headLag * 0.65
            );
          }

          if (uWalkerActive > 0.01) {
            vec2 toPlant = worldCenter.xz - uWalkerPos.xz;
            float dist = length(toPlant);
            float wSeed = hashWind(floor(worldCenter.xz * 8.0) * 0.125 + worldCenter.xz * 0.29);
            float falloff = 1.0 - smoothstep(0.16, 1.75, dist);
            float pushFactor = falloff * falloff * uWalkerActive * clamp(swayRaw, 0.0, 1.15);
            // Slight per-plant directional/strength variation avoids a rigid uniform circle
            float pAngle = (wSeed - 0.5) * 0.32;
            vec2 baseDir = dist > 0.001 ? toPlant / dist : vec2(1.0, 0.0);
            vec2 pushDir = vec2(
              baseDir.x * cos(pAngle) - baseDir.y * sin(pAngle),
              baseDir.x * sin(pAngle) + baseDir.y * cos(pAngle)
            );
            float strength = (0.44 * (0.82 + wSeed * 0.36)) * clamp(uFlexibility * 0.85, 0.55, 1.2);
            windOffset.xz += pushDir * pushFactor * strength;
            windOffset.y -= pushFactor * 0.12 * (0.85 + wSeed * 0.3);
          }

          // Apply strict root anchor & clamp maximum vertical dip to prevent ground penetration
          windOffset *= rootLock;
          windOffset.y = max(-0.085 * bendProfile, windOffset.y);
          transformed += windOffset;
        }
      `,
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vBotanicalWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vBotanicalWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif
      `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform float uSubsurface;
        varying vec3 vBotanicalWorldPos;
        varying float vBotanicalHeight;
        varying float vBotanicalSeed;
        varying float vLodFade;
        varying float vLodIsIn;

        float bayer4x4Lod(vec2 p) {
          vec2 m = floor(mod(p, 4.0));
          float x0 = mod(m.x, 2.0);
          float x1 = floor(m.x * 0.5);
          float y0 = mod(m.y, 2.0);
          float y1 = floor(m.y * 0.5);
          float p0 = abs(x0 - y0);
          float p1 = abs(x1 - y1);
          float idx = p0 * 8.0 + y0 * 4.0 + p1 * 2.0 + y1;
          return (idx + 0.5) / 16.0;
        }
      `,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        /* glsl */ `
        #include <clipping_planes_fragment>
        if (vLodFade <= 0.002) discard;
        if (vLodFade < 0.998) {
          float bayerT = bayer4x4Lod(gl_FragCoord.xy);
          if (vLodIsIn > 0.5) {
            if (bayerT < (1.0 - vLodFade)) discard;
          } else {
            if (bayerT >= vLodFade) discard;
          }
        }
      `,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Per-instance micro-tone sunlight warmth breakup + moss-tinted basal root contact AO
        vec3 instWarmth = mix(vec3(0.96, 0.98, 1.03), vec3(1.04, 1.00, 0.95), vBotanicalSeed);
        float aoMask = smoothstep(0.0, 0.38, vBotanicalHeight);
        float baseAO = mix(0.68, 1.0, aoMask);
        vec3 mossBounce = mix(vec3(0.88, 0.96, 0.85), vec3(1.0), aoMask);
        diffuseColor.rgb *= instWarmth * baseAO * mossBounce;
      `,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
        #include <emissivemap_fragment>
        if (uSubsurface > 0.01) {
          vec3 vDir = normalize(cameraPosition - vBotanicalWorldPos);
          vec3 sDir = normalize(uSunDir);
          float backlit = pow(clamp(dot(-vDir, sDir), 0.0, 1.0), 2.8);
          float velvetSheen = pow(1.0 - abs(dot(normal, vDir)), 2.6) * 0.46;
          // Soft warm wrap scatter eliminates harsh flat DoubleSide shading on cupped petals
          float wrapGlow = clamp(dot(-normal, sDir) * 0.5 + 0.5, 0.0, 1.0) * 0.28;
          // Balanced cool twilight sky-bounce fill on shadow sides opposite the low sun
          float shadowFace = clamp(dot(normal, -sDir) * 0.5 + 0.5, 0.0, 1.0) * smoothstep(0.28, 0.95, vBotanicalHeight);
          vec3 warmSun = vec3(1.0, 0.74, 0.44);
          vec3 coolSkyFill = vec3(0.56, 0.68, 0.92);
          vec3 velvetScatter = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.06, 0.98, 0.92), 0.22);
          totalEmissiveRadiance += velvetScatter * warmSun * (backlit * 1.12 + velvetSheen * 0.44 + wrapGlow) * uSubsurface;
          totalEmissiveRadiance += diffuseColor.rgb * coolSkyFill * shadowFace * (uSubsurface * 0.14);
        }
      `,
      );
  };

  return mat;
}
