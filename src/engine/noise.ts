// Deterministic PRNG and multi-octave terrain noise shared across all valley systems.

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

// Fast 2D gradient noise
const PERM = new Uint8Array(512);
const GRAD2: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

(() => {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  const rng = mulberry32(42197);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) {
    PERM[i] = p[i & 255];
  }
})();

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function noise2D(x: number, y: number): number {
  const X = Math.floor(x) & 255;
  const Y = Math.floor(y) & 255;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);

  const aa = PERM[PERM[X] + Y] & 7;
  const ab = PERM[PERM[X] + Y + 1] & 7;
  const ba = PERM[PERM[X + 1] + Y] & 7;
  const bb = PERM[PERM[X + 1] + Y + 1] & 7;

  const gAA = GRAD2[aa][0] * xf + GRAD2[aa][1] * yf;
  const gBA = GRAD2[ba][0] * (xf - 1) + GRAD2[ba][1] * yf;
  const gAB = GRAD2[ab][0] * xf + GRAD2[ab][1] * (yf - 1);
  const gBB = GRAD2[bb][0] * (xf - 1) + GRAD2[bb][1] * (yf - 1);

  return lerp(lerp(gAA, gBA, u), lerp(gAB, gBB, u), v);
}

export function fbm2(x: number, y: number, octaves = 5, lacunarity = 2.02, gain = 0.5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2D(x * freq, y * freq);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return sum / norm;
}

export function ridged2(x: number, y: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let signal = 1 - Math.abs(noise2D(x * freq, y * freq));
    signal *= signal * weight;
    weight = clamp(signal * 1.85, 0.15, 1.0);
    sum += signal * amp;
    norm += amp;
    freq *= 2.08;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Evaluates the walking curve center X coordinate at a given Z.
 * Gentle S-curve leading gracefully from (0, +16.5) to the letterbox at (0, -4.2).
 */
export function getWalkPathCenterX(z: number): number {
  // Approaches x=0 cleanly near letterbox (z = -4.2) and starts near x=0.45 at z=16.5
  const t = clamp((16.5 - z) / 20.7, 0, 1);
  return Math.sin(t * Math.PI * 1.35) * 0.95 * (1 - smoothstep(0.75, 1.0, t));
}

/**
 * Returns 0 on the footpath centerline and 1 outside the subtle trail clearing.
 * Used to soften flower density right beneath the camera's feet without making an artificial road.
 */
export function getPathFactor(x: number, z: number): number {
  if (z > 20 || z < -6.5) return 1;
  const cx = getWalkPathCenterX(z);
  const dist = Math.abs(x - cx);
  // Subtle narrow natural meadow trail + small cozy clearing directly under the letterbox post
  const pathClear = smoothstep(0.18, 0.62, dist);
  const boxClear = smoothstep(0.22, 0.68, Math.hypot(x, z + 4.2));
  return Math.min(pathClear, boxClear);
}

/**
 * Deterministic alpine valley heightfield used identically by terrain mesh,
 * grass, instanced flowers, letterbox prop, and first-person walker camera.
 */
export function getTerrainHeight(x: number, z: number): number {
  const dist = Math.hypot(x, z + 15);

  // Gentle rolling meadow swells across the central valley
  const meadowSwell =
    fbm2(x * 0.014 + 3.1, z * 0.014 - 1.7, 3) * 2.4 +
    fbm2(x * 0.045 - 8.2, z * 0.045 + 4.4, 2) * 0.45;

  // Keep the walking zone and letterbox area softly leveled for smooth comfortable walking
  const walkAnchorFactor = 1 - smoothstep(4.0, 26.0, Math.hypot(x, z - 5.0));
  const flattenedMeadow = meadowSwell * (1 - walkAnchorFactor * 0.72);

  // Gently rolling open foothills framing the wide meadow
  const foothillMask = smoothstep(82, 315, dist);
  const foothillHeight =
    foothillMask * (11 + fbm2(x * 0.0068 + 12.0, z * 0.0068 - 5.0, 4) * 18);

  // Distant mountain range kept graceful and non-dominating beneath the sunset sky
  const mountainMask = smoothstep(285, 780, dist);
  // Domain-warp strictly on outer alpine massifs so ridges curve organically instead of repeating linear cones
  const ridgeWarp = smoothstep(310, 680, dist) * 62;
  const wx = x + fbm2(x * 0.0021 - 5.3, z * 0.0021 + 3.7, 2) * ridgeWarp;
  const wz = z + fbm2(x * 0.0021 + 7.9, z * 0.0021 - 4.4, 2) * ridgeWarp;

  const ridge = ridged2(wx * 0.0034 + 1.7, wz * 0.0034 - 2.3, 4);
  const secondaryRidge = ridged2(wx * 0.0076 - 4.1, wz * 0.0076 + 6.2, 3);
  // Broad cirque bowls & stepped rock shoulders (sub-grid rock crags handled analytically in fragment shader)
  const cragMask = smoothstep(335, 620, dist);
  const cirque = Math.pow(Math.max(0, fbm2(wx * 0.0052 + 8.4, wz * 0.0052 - 3.6, 2) * 0.5 + 0.5), 1.4);
  const erosionOffset = cragMask * (ridged2(wx * 0.011 - 2.1, wz * 0.011 + 5.3, 2) * 16 - cirque * 11);

  // Wide graceful sunset pass in the distant mountain backdrop (-Z)
  const angle = Math.atan2(x, -z);
  const passDip = 1 - 0.32 * Math.exp(-Math.pow(angle / 0.48, 2));

  // Balanced alpine peaks (wide open horizon, never steep canyon walls)
  const mountainHeight =
    mountainMask * (24 + ridge * 134 + secondaryRidge * 44 + erosionOffset) * passDip;

  return flattenedMeadow + foothillHeight + mountainHeight;
}

/**
 * Computes approximate terrain surface normal via central finite difference.
 */
export function getTerrainNormal(x: number, z: number, step = 0.6): [number, number, number] {
  const hL = getTerrainHeight(x - step, z);
  const hR = getTerrainHeight(x + step, z);
  const hD = getTerrainHeight(x, z - step);
  const hU = getTerrainHeight(x, z + step);
  const nx = hL - hR;
  const ny = 2 * step;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}
