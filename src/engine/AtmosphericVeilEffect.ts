import { Uniform, Vector2 } from 'three';
import { BlendFunction, Effect } from 'postprocessing';

const VEIL_FRAGMENT = /* glsl */ `
  uniform float uCloudVeil;
  uniform float uDreamFocus;
  uniform vec2 uSunPos;
  uniform float uRayStrength;
  uniform float uValleyGrade;

  // Interleaved gradient noise eliminates radial banding in low-sample screen-space rays
  float ign(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    vec3 col = inputColor.rgb;

    // 1. Single-pass screen-space golden-hour crepuscular light shafts (sky-pass occluded)
    if (uRayStrength > 0.004) {
      const int SAMPLES = 12;
      vec2 toSun = uSunPos - uv;
      float sunDist = length(toSun);
      vec2 stepUv = toSun * (0.82 / float(SAMPLES));
      float jitter = ign(gl_FragCoord.xy);
      vec2 sampleUv = uv + stepUv * jitter;

      float illumination = 0.0;
      float weight = 1.0;
      float weightSum = 0.0;
      for (int i = 0; i < SAMPLES; i++) {
        vec2 clampedUv = clamp(sampleUv, vec2(0.002), vec2(0.998));
        vec3 sCol = texture2D(inputBuffer, clampedUv).rgb;
        float sLum = dot(sCol, vec3(0.2126, 0.7152, 0.0722));
        // Gate strictly to bright warm horizon sky above treeline/peaks (never mid-ground foliage)
        float skyMask = smoothstep(0.42, 0.90, sLum) * smoothstep(0.02, 0.32, sCol.r - sCol.b * 0.32);
        illumination += skyMask * weight;
        weightSum += weight;
        weight *= 0.90;
        sampleUv += stepUv;
      }

      // Compute occlusion contrast so mountain ridges & conifers cast soft natural shadows through the haze
      float baseRay = illumination / max(0.001, weightSum);
      float radialFade = exp(-sunDist * 1.35);
      float vertFade = smoothstep(0.24, 0.68, uv.y);
      float shafts = baseRay * radialFade * mix(0.10, 1.0, vertFade);
      // Keep dark conifer crowns untouched (prevents muddy peach spotlight wash over left treeline)
      float selfLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float darkTreeGuard = mix(0.04, 1.0, smoothstep(0.05, 0.30, selfLum));
      float brightSkyGuard = mix(1.0, 0.32, smoothstep(0.46, 1.05, selfLum));
      vec3 rayTint = mix(vec3(1.0, 0.77, 0.48), vec3(1.0, 0.66, 0.38), clamp(sunDist * 0.85, 0.0, 1.0));
      col += rayTint * shafts * darkTreeGuard * brightSkyGuard * (uRayStrength * 0.46);
    }

    // 2. Restrained filmic golden-hour split-tone (cool twilight shadows, warm sunlit highlights)
    if (uValleyGrade > 0.004) {
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      float shadowW = 1.0 - smoothstep(0.02, 0.28, lum);
      float highW = smoothstep(0.30, 0.90, lum);
      col += vec3(-0.008, 0.002, 0.019) * shadowW * uValleyGrade;
      col += vec3(0.022, 0.008, -0.008) * highW * uValleyGrade;
      col = max(col, vec3(0.0));
    }

    // 3. Subtle soft-focus depth softening when reading the personal letter
    if (uDreamFocus > 0.01) {
      vec2 off = vec2(0.0026, 0.0026) * uDreamFocus;
      vec3 blurred = (
        col +
        texture2D(inputBuffer, uv + vec2(off.x, 0.0)).rgb +
        texture2D(inputBuffer, uv - vec2(off.x, 0.0)).rgb +
        texture2D(inputBuffer, uv + vec2(0.0, off.y)).rgb +
        texture2D(inputBuffer, uv - vec2(0.0, off.y)).rgb
      ) * 0.2;
      col = mix(col, blurred * 0.84, uDreamFocus);
    }

    // 4. Subtle cool-neutral cloud mist when slicing directly through dense cumulus layers
    vec3 cloudMist = vec3(0.84, 0.82, 0.88);
    col = mix(col, cloudMist, clamp(uCloudVeil, 0.0, 0.64));

    outputColor = vec4(col, inputColor.a);
  }
`;

export class AtmosphericVeilEffect extends Effect {
  constructor() {
    super('AtmosphericVeilEffect', VEIL_FRAGMENT, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform<number | Vector2>>([
        ['uCloudVeil', new Uniform(0)],
        ['uDreamFocus', new Uniform(0)],
        ['uSunPos', new Uniform(new Vector2(0.4, 0.62))],
        ['uRayStrength', new Uniform(0)],
        ['uValleyGrade', new Uniform(0)],
      ]),
    });
  }

  public setVeil(cloudVeil: number, dreamFocus: number): void {
    const uCloud = this.uniforms.get('uCloudVeil');
    const uDream = this.uniforms.get('uDreamFocus');
    if (uCloud) uCloud.value = cloudVeil;
    if (uDream) uDream.value = dreamFocus;
  }

  public setCinematicAtmosphere(
    sunX: number,
    sunY: number,
    rayStrength: number,
    valleyGrade: number,
  ): void {
    const uSun = this.uniforms.get('uSunPos');
    if (uSun && uSun.value instanceof Vector2) {
      uSun.value.set(sunX, sunY);
    }
    const uRay = this.uniforms.get('uRayStrength');
    if (uRay) uRay.value = rayStrength;
    const uGrade = this.uniforms.get('uValleyGrade');
    if (uGrade) uGrade.value = valleyGrade;
  }
}
