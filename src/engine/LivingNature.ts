import * as THREE from 'three';
import type { QualityTier } from '../types/experience';
import { getTerrainHeight, mulberry32 } from './noise';
import { createSoftGlowTexture } from './textures';

interface ButterflyData {
  anchor: THREE.Vector3;
  wanderCenter: THREE.Vector3;
  orbitRadius: number;
  speed: number;
  phase: number;
  verticalBob: number;
  size: number;
  crossTrail: boolean;
}

interface BeeData {
  anchorA: THREE.Vector3;
  anchorB: THREE.Vector3;
  speed: number;
  phase: number;
  worldPos: THREE.Vector3;
}

interface BirdData {
  originX: number;
  originZ: number;
  dirX: number;
  dirZ: number;
  radius: number;
  speed: number;
  phase: number;
  altitude: number;
  scale: number;
  flapSpeed: number;
  isFlock: boolean;
  orbitMode: boolean;
}

const BUTTERFLY_VERTEX = /* glsl */ `
  uniform float uTime;
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aSpecies;
  varying vec2 vUv;
  varying float vSpecies;

  void main() {
    vUv = uv;
    vSpecies = aSpecies;
    vec3 pos = position;
    // Alternate between lively nectar-flight wingbeats and graceful wide-winged sunlit glides
    float cadence = smoothstep(-0.32, 0.38, sin(uTime * 1.12 + aPhase * 19.0));
    float flapFreq = aSpeed * (0.62 + 0.54 * cadence);
    float rawFlap = sin(uTime * flapFreq + aPhase * 6.2831);
    float wingSpread = mix(0.30, 0.84, cadence) * rawFlap + (1.0 - cadence) * 0.28;

    float wingDist = abs(pos.x);
    float wingFrac = wingDist / 0.043;
    float bend = wingSpread * pow(wingFrac, 0.82);
    pos.y += sin(bend * 1.18) * wingDist * 1.38;
    pos.x = sign(pos.x) * cos(bend * 0.65) * wingDist;
    // Subtle forewing sweep during glide/upstroke
    pos.z -= sin(bend) * wingFrac * 0.009;

    #ifdef USE_INSTANCING
      vec4 worldPos = modelMatrix * instanceMatrix * vec4(pos, 1.0);
    #else
      vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    #endif
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BUTTERFLY_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying float vSpecies;

  void main() {
    vec2 p = vec2(abs(vUv.x - 0.5) * 2.0, vUv.y);
    // Slender dark thorax & abdomen down center so butterfly silhouette is unmistakable
    float bodyMask = step(p.x, 0.068) * smoothstep(0.14, 0.24, p.y) * (1.0 - smoothstep(0.70, 0.82, p.y));

    // Scalloped forewing + tapered hindwing with distinct center waist indentation
    float fore = length((p - vec2(0.50, 0.70)) * vec2(0.95, 1.44));
    float hind = length((p - vec2(0.35, 0.30)) * vec2(1.32, 1.48));
    float wingMask = min(fore, hind);
    if (bodyMask < 0.5 && (wingMask > 0.52 || p.x < 0.055)) discard;

    float border = smoothstep(0.38, 0.52, wingMask);
    float veins = pow(clamp(abs(sin((p.y - 0.46) * 19.0 - p.x * 8.2)), 0.0, 1.0), 6.5) * 0.48;
    float spots = smoothstep(0.062, 0.018, length(p - vec2(0.72, 0.76)));
    float eyeSpot = smoothstep(0.058, 0.020, length(p - vec2(0.46, 0.27)));

    // High-contrast authentic alpine butterfly palettes popping clearly over meadows:
    // azure-blue, brimstone sulphur-gold, monarch amber-orange, plum-violet swallowtail, warm sunlit apricot
    vec3 cBlue   = mix(vec3(0.20, 0.58, 1.00), vec3(0.55, 0.84, 1.00), p.y);
    vec3 cGold   = mix(vec3(0.98, 0.76, 0.12), vec3(1.00, 0.92, 0.34), p.y);
    vec3 cOrange = mix(vec3(0.96, 0.40, 0.08), vec3(1.00, 0.66, 0.22), p.y);
    vec3 cViolet = mix(vec3(0.52, 0.34, 0.92), vec3(0.76, 0.62, 0.98), p.y);
    vec3 cCream  = mix(vec3(0.88, 0.82, 0.68), vec3(0.98, 0.92, 0.78), p.y);

    float idx = floor(vSpecies * 6.0);
    vec3 wingCol = cOrange;
    if (idx >= 1.0 && idx < 2.0) wingCol = cBlue;
    else if (idx >= 2.0 && idx < 3.0) wingCol = cGold;
    else if (idx >= 3.0 && idx < 4.0) wingCol = cViolet;
    else if (idx >= 4.0 && idx < 5.0) wingCol = cOrange * vec3(1.02, 1.15, 1.05);
    else if (idx >= 5.0) wingCol = cCream;

    wingCol = mix(wingCol, vec3(0.11, 0.09, 0.08), veins * smoothstep(0.14, 0.46, p.x));
    wingCol = mix(wingCol, vec3(0.10, 0.08, 0.08), border * 0.88);
    wingCol += vec3(0.94, 0.92, 0.86) * (spots * 0.50 + eyeSpot * 0.26);

    vec3 finalCol = mix(wingCol, vec3(0.09, 0.08, 0.08), bodyMask);
    gl_FragColor = vec4(finalCol, 0.98);
  }
`;

const BIRD_VERTEX = /* glsl */ `
  uniform float uTime;
  uniform vec3 uCameraPos;
  uniform vec4 uLodBands;
  attribute float aSpan;
  attribute float aChord;
  attribute float aTail;
  attribute float aBirdPhase;
  attribute float aFlapSpeed;
  varying float vDist;
  varying float vSpan;
  varying float vRim;
  varying float vLodFade;
  varying float vLodIsIn;
  varying vec3 vBirdColor;
  varying vec3 vBirdWorldNormal;

  void main() {
    vSpan = aSpan;
    vBirdColor = color;
    vec3 pos = position;

    #ifdef USE_INSTANCING
      vec3 worldCenter = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    #else
      vec3 worldCenter = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    #endif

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

    vec3 localNorm = normal;
    if (lodAlpha <= 0.002) {
      pos = vec3(0.0);
    } else {
      // Non-synchronized intermittent burst-flapping & long serene soaring glides
      float glideWindow = sin(uTime * 0.44 + aBirdPhase * 13.7) * 0.65 + cos(uTime * 0.19 + aBirdPhase * 5.3) * 0.35;
      float activeFlap = smoothstep(-0.18, 0.42, glideWindow);
      float phi = uTime * aFlapSpeed + aBirdPhase * 6.28318;
      // Snappier power downstroke paired with tucked carpal recovery upstroke
      float stroke = sin(phi) + 0.18 * sin(phi * 2.0);
      float phaseVel = cos(phi);

      // Two-segment wing articulation: shoulder/inner arm + carpal wrist hinge for outer primaries
      float innerSpan = smoothstep(0.05, 0.50, aSpan);
      float outerSpan = smoothstep(0.46, 1.00, aSpan);
      float upFlex = max(0.0, stroke);
      float downPower = max(0.0, -stroke);

      // Dihedral arch during soaring glide + upward aeroelastic curl at slotted primary tips
      float glideArch = 0.12 * sin(aSpan * 2.4) + 0.06 * pow(outerSpan, 1.8);
      float innerLift = stroke * 0.34 * activeFlap * pow(innerSpan, 1.15);
      float wristFold = (upFlex * 0.18 - downPower * 0.28) * activeFlap * pow(outerSpan, 1.35);
      float aeroCurl = downPower * 0.09 * activeFlap * pow(outerSpan, 1.75);
      float yWing = innerLift + wristFold + aeroCurl + glideArch * (1.0 - activeFlap) * pow(aSpan, 1.15);

      // Primary feather tip sweep back & pull-in on upstroke recovery
      float sweepZ = (-upFlex * 0.11 * outerSpan - phaseVel * 0.06 * pow(aSpan, 1.6)) * activeFlap;
      float twist = phaseVel * 0.045 * aChord * outerSpan * activeFlap;

      // Subtle thoracic recoil heave counter-balancing powerful downstrokes + glide tail fan
      float bodyHeave = -stroke * 0.028 * activeFlap * (1.0 - smoothstep(0.0, 0.24, aSpan));
      float tailFan = (1.0 - activeFlap) * aTail;

      pos.y += yWing + twist + bodyHeave - tailFan * 0.025;
      pos.x *= 1.0 - clamp(abs(yWing) * 0.16 * aSpan, 0.0, 0.28) + tailFan * 0.24;
      pos.z += sweepZ;

      // Tilt dorsal/ventral wing normal smoothly with flap angle so sunlit rim gleams during beats
      float spanSign = sign(position.x);
      float slopeTilt = clamp((innerLift + wristFold) * 1.15, -0.55, 0.55);
      localNorm = normalize(vec3(
        localNorm.x - spanSign * localNorm.y * slopeTilt * innerSpan,
        localNorm.y + spanSign * localNorm.x * slopeTilt * 0.35,
        localNorm.z
      ));
      vRim = smoothstep(0.18, 0.88, aSpan) * smoothstep(-0.14, 0.44, yWing);
    }

    #ifdef USE_INSTANCING
      mat4 instMat = modelMatrix * instanceMatrix;
      vec4 worldPos = instMat * vec4(pos, 1.0);
      vBirdWorldNormal = normalize(mat3(instMat) * localNorm);
    #else
      vec4 worldPos = modelMatrix * vec4(pos, 1.0);
      vBirdWorldNormal = normalize(mat3(modelMatrix) * localNorm);
    #endif
    vDist = length(worldPos.xz - cameraPosition.xz);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BIRD_FRAGMENT = /* glsl */ `
  uniform vec3 uSunDir;
  varying float vDist;
  varying float vSpan;
  varying float vRim;
  varying float vLodFade;
  varying float vLodIsIn;
  varying vec3 vBirdColor;
  varying vec3 vBirdWorldNormal;

  float bayer4x4Bird(vec2 p) {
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

  void main() {
    if (vLodFade <= 0.002) discard;
    if (vLodFade < 0.998) {
      float bayerT = bayer4x4Bird(gl_FragCoord.xy);
      if (vLodIsIn > 0.5) {
        if (bayerT < (1.0 - vLodFade)) discard;
      } else {
        if (bayerT >= vLodFade) discard;
      }
    }

    vec3 n = normalize(vBirdWorldNormal);
    vec3 sDir = normalize(uSunDir);
    float nDotS = clamp(dot(n, sDir) * 0.5 + 0.5, 0.0, 1.0);
    float hemi = clamp(n.y * 0.5 + 0.5, 0.0, 1.0);

    // Sculpted dorsal sunset shading + warm valley sky bounce on pale belly & underwings
    vec3 skyFill = mix(vec3(0.46, 0.42, 0.48), vec3(0.76, 0.80, 0.95), hemi);
    vec3 sunLit = vec3(1.18, 0.84, 0.56) * pow(nDotS, 1.4) * 0.68;
    vec3 col = vBirdColor * (skyFill * 0.72 + sunLit);
    col += vec3(0.28, 0.18, 0.10) * vRim * 0.55;

    float haze = clamp(smoothstep(125.0, 390.0, vDist) * 0.42, 0.0, 0.44);
    vec3 skyMist = vec3(0.56, 0.49, 0.50);
    gl_FragColor = vec4(mix(col, skyMist, haze), 1.0);
  }
`;

interface BirdVertexBuilderState {
  pos: number[];
  cols: number[];
  span: number[];
  chord: number[];
  tail: number[];
  indices: number[];
}

function pushBirdVertex(
  s: BirdVertexBuilderState,
  x: number,
  y: number,
  z: number,
  c: THREE.Color,
  sp: number,
  ch: number,
  tl: number,
): number {
  const idx = s.pos.length / 3;
  s.pos.push(x, y, z);
  s.cols.push(c.r, c.g, c.b);
  s.span.push(sp);
  s.chord.push(ch);
  s.tail.push(tl);
  return idx;
}

function addBirdTri(s: BirdVertexBuilderState, a: number, b: number, c: number): void {
  s.indices.push(a, b, c);
}

function buildBirdMeshGeometry(
  highDetail: boolean,
  sharedPhase: THREE.InstancedBufferAttribute,
  sharedFlapSpeed: THREE.InstancedBufferAttribute,
): THREE.InstancedBufferGeometry {
  const s: BirdVertexBuilderState = { pos: [], cols: [], span: [], chord: [], tail: [], indices: [] };

  const darkSlate = new THREE.Color('#252229');
  const warmUmber = new THREE.Color('#423630');
  const paleBelly = new THREE.Color('#86796c');
  const primaryTipCol = new THREE.Color('#1a181e');
  const beakCol = new THREE.Color('#2d2522');
  const tmpCol = new THREE.Color();

  // 1. Volumetric Lofted Bird Body: Rump -> Keel Chest -> Neck -> Head -> Curved Beak
  const stations: ReadonlyArray<readonly [number, number, number, number, number, boolean]> = highDetail
    ? [
        [-0.25, 0.01, 0.028, 0.026, 0.022, false],
        [-0.12, 0.005, 0.068, 0.056, 0.058, false],
        [0.05, 0.0, 0.092, 0.072, 0.088, false],
        [0.20, 0.018, 0.068, 0.058, 0.064, false],
        [0.31, 0.044, 0.044, 0.044, 0.042, false],
        [0.39, 0.062, 0.048, 0.048, 0.042, false],
        [0.45, 0.052, 0.022, 0.02, 0.018, true],
      ]
    : [
        [-0.25, 0.01, 0.028, 0.026, 0.022, false],
        [0.05, 0.0, 0.092, 0.072, 0.088, false],
        [0.28, 0.036, 0.048, 0.046, 0.044, false],
        [0.41, 0.058, 0.038, 0.038, 0.032, true],
      ];
  const radialSegs = highDetail ? 8 : 6;
  const rings: number[][] = [];
  for (let st = 0; st < stations.length; st++) {
    const [z, cy, rx, ryTop, ryBot, isBeak] = stations[st];
    const ring: number[] = [];
    for (let r = 0; r < radialSegs; r++) {
      const ang = (r / radialSegs) * Math.PI * 2; // 0 = right, PI/2 = top dorsal, PI = left, 3PI/2 = belly keel
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const ry = sa >= 0 ? ryTop : ryBot;
      const dorsalMix = sa * 0.5 + 0.5;
      tmpCol.copy(isBeak ? beakCol : paleBelly).lerp(isBeak ? beakCol : darkSlate, Math.pow(dorsalMix, 0.85));
      ring.push(pushBirdVertex(s, ca * rx, cy + sa * ry, z, tmpCol, 0, z > 0.2 ? 0.4 : 0, 0));
    }
    rings.push(ring);
  }

  for (let st = 0; st < rings.length - 1; st++) {
    const r0 = rings[st];
    const r1 = rings[st + 1];
    for (let r = 0; r < radialSegs; r++) {
      const rn = (r + 1) % radialSegs;
      addBirdTri(s, r0[r], r1[r], r1[rn]);
      addBirdTri(s, r0[r], r1[rn], r0[rn]);
    }
  }
  const rumpCenter = pushBirdVertex(s, 0, 0.01, -0.27, warmUmber, 0, 0, 0);
  const beakTip = pushBirdVertex(s, 0, 0.038, 0.55, beakCol, 0, 0.5, 0);
  const lastRing = rings[rings.length - 1];
  for (let r = 0; r < radialSegs; r++) {
    const rn = (r + 1) % radialSegs;
    addBirdTri(s, rumpCenter, rings[0][rn], rings[0][r]);
    addBirdTri(s, lastRing[r], beakTip, lastRing[rn]);
  }

  // 2. Sculpted Fanned Tail Feathers (5 rectrices LOD0, 3 LOD1)
  const tailFeathers = highDetail ? 5 : 3;
  const tailTipCol = new THREE.Color('#27222b');
  for (let f = 0; f < tailFeathers; f++) {
    const u = (f / (tailFeathers - 1)) * 2 - 1; // -1..+1
    const baseW = 0.021;
    const tipW = highDetail ? 0.028 : 0.034;
    const zStart = -0.20;
    const zEnd = -0.45 + Math.abs(u) * 0.032;
    const xEnd = u * 0.105;
    const yArch = (1 - u * u) * 0.018;
    const colTail = tmpCol.copy(darkSlate).lerp(warmUmber, (1 - Math.abs(u)) * 0.38);

    const bL = pushBirdVertex(s, u * 0.024 - baseW, 0.008, zStart, warmUmber, 0.04, -0.5, 0.12);
    const bR = pushBirdVertex(s, u * 0.024 + baseW, 0.008, zStart, warmUmber, 0.04, -0.5, 0.12);
    const tL = pushBirdVertex(s, xEnd - tipW, 0.014 + yArch, zEnd, colTail, 0.07, -0.9, 1.0);
    const tC = pushBirdVertex(s, xEnd, 0.018 + yArch, zEnd - 0.018, tailTipCol, 0.07, -1.0, 1.0);
    const tR = pushBirdVertex(s, xEnd + tipW, 0.014 + yArch, zEnd, colTail, 0.07, -0.9, 1.0);
    addBirdTri(s, bL, tL, tC);
    addBirdTri(s, bL, tC, bR);
    addBirdTri(s, bR, tC, tR);
  }

  // 3. Cambered 3D Wings + Slotted Primary Feathers (Right +1 & mirrored Left -1)
  const armStations = highDetail
    ? [
        [0.068, 0.028, 0.17, 0.01, -0.17],
        [0.24, 0.044, 0.19, 0.02, -0.19],
        [0.44, 0.058, 0.20, 0.01, -0.18],
        [0.62, 0.064, 0.18, -0.02, -0.15],
      ]
    : [
        [0.068, 0.028, 0.17, 0.0, -0.17],
        [0.36, 0.052, 0.195, 0.01, -0.18],
        [0.62, 0.064, 0.18, -0.02, -0.15],
      ];

  for (const side of [1, -1] as const) {
    const dorsalRows: Array<[number, number, number]> = [];
    const ventralRows: Array<[number, number]> = [];

    for (let i = 0; i < armStations.length; i++) {
      const [absX, yMid, zL, zC, zT] = armStations[i];
      const sp = Math.min(1, absX / 1.26);
      const x = side * absX;
      const camber = 0.028 * (1 - sp * 0.45);
      const thick = 0.016 * (1 - sp * 0.45);

      const dLead = pushBirdVertex(s, x, yMid, zL, darkSlate, sp, 1.0, 0);
      const dTop = pushBirdVertex(s, x, yMid + camber, zC, warmUmber, sp, 0.0, 0);
      const dTrail = pushBirdVertex(s, x, yMid - 0.006, zT, darkSlate, sp, -1.0, 0);
      const vMid = pushBirdVertex(s, x, yMid - thick, zC, paleBelly, sp, 0.0, 0);

      dorsalRows.push([dLead, dTop, dTrail]);
      ventralRows.push([dLead, vMid]);
    }

    for (let i = 0; i < dorsalRows.length - 1; i++) {
      const a = dorsalRows[i];
      const b = dorsalRows[i + 1];
      const va = ventralRows[i];
      const vb = ventralRows[i + 1];
      const vaTrail = dorsalRows[i][2];
      const vbTrail = dorsalRows[i + 1][2];

      if (side === 1) {
        addBirdTri(s, a[0], a[1], b[1]);
        addBirdTri(s, a[0], b[1], b[0]);
        addBirdTri(s, a[1], a[2], b[2]);
        addBirdTri(s, a[1], b[2], b[1]);
        // Underside airfoil surfaces
        addBirdTri(s, va[0], vb[1], va[1]);
        addBirdTri(s, va[0], vb[0], vb[1]);
        addBirdTri(s, va[1], vb[1], vbTrail);
        addBirdTri(s, va[1], vbTrail, vaTrail);
      } else {
        addBirdTri(s, a[0], b[1], a[1]);
        addBirdTri(s, a[0], b[0], b[1]);
        addBirdTri(s, a[1], b[2], a[2]);
        addBirdTri(s, a[1], b[1], b[2]);
        addBirdTri(s, va[0], va[1], vb[1]);
        addBirdTri(s, va[0], vb[1], vb[0]);
        addBirdTri(s, va[1], vbTrail, vb[1]);
        addBirdTri(s, va[1], vaTrail, vbTrail);
      }
    }

    // Outer Hand & Individually Readable Primary Feathers (solid quad vanes to prevent sub-pixel tip dots)
    const wristD = dorsalRows[dorsalRows.length - 1];
    const outerHandX = side * 0.94;
    const oLead = pushBirdVertex(s, outerHandX, 0.068, 0.045, darkSlate, 0.94 / 1.26, 0.9, 0);
    const oMid = pushBirdVertex(s, outerHandX * 0.96, 0.066, -0.05, warmUmber, 0.90 / 1.26, 0.1, 0);
    const oBack = pushBirdVertex(s, outerHandX * 0.91, 0.056, -0.17, darkSlate, 0.85 / 1.26, -0.7, 0);
    if (side === 1) {
      addBirdTri(s, wristD[0], wristD[1], oLead);
      addBirdTri(s, wristD[1], oMid, oLead);
      addBirdTri(s, wristD[1], oBack, oMid);
      addBirdTri(s, wristD[1], wristD[2], oBack);
    } else {
      addBirdTri(s, wristD[0], oLead, wristD[1]);
      addBirdTri(s, wristD[1], oLead, oMid);
      addBirdTri(s, wristD[1], oMid, oBack);
      addBirdTri(s, wristD[1], oBack, wristD[2]);
    }

    // [baseX, baseZ, tipX, tipZ, tipY, baseHalfZ, tipHalfZ]
    const primaries = highDetail
      ? [
          [0.91, 0.025, 1.25, -0.035, 0.094, 0.026, 0.014], // P10 leading slotted primary
          [0.90, -0.015, 1.21, -0.115, 0.088, 0.027, 0.015], // P9
          [0.88, -0.055, 1.15, -0.185, 0.079, 0.028, 0.015], // P8
          [0.85, -0.095, 1.07, -0.245, 0.070, 0.028, 0.016], // P7
          [0.81, -0.130, 0.98, -0.275, 0.062, 0.029, 0.016], // P6
        ]
      : [
          [0.91, 0.02, 1.25, -0.05, 0.094, 0.044, 0.024],
          [0.87, -0.05, 1.14, -0.17, 0.078, 0.046, 0.026],
          [0.82, -0.12, 1.01, -0.25, 0.064, 0.046, 0.026],
        ];

    for (let k = 0; k < primaries.length; k++) {
      const [bxAbs, bz, txAbs, tz, ty, baseHalf, tipHalf] = primaries[k];
      const spBase = bxAbs / 1.26;
      const spTip = txAbs / 1.26;
      const pBF = pushBirdVertex(s, side * (bxAbs - 0.04), 0.062, bz + baseHalf, warmUmber, spBase, 0.35, 0);
      const pBB = pushBirdVertex(s, side * (bxAbs - 0.04), 0.059, bz - baseHalf, darkSlate, spBase, -0.55, 0);
      const pTF = pushBirdVertex(s, side * txAbs, ty, tz + tipHalf, primaryTipCol, spTip, k === 0 ? 0.5 : -0.2, 0);
      const pTB = pushBirdVertex(s, side * (txAbs - 0.018), ty - 0.004, tz - tipHalf, primaryTipCol, spTip, -0.6, 0);
      if (side === 1) {
        addBirdTri(s, pBF, pBB, pTB);
        addBirdTri(s, pBF, pTB, pTF);
      } else {
        addBirdTri(s, pBF, pTB, pBB);
        addBirdTri(s, pBF, pTF, pTB);
      }
    }
  }

  const baseGeo = new THREE.BufferGeometry();
  baseGeo.setAttribute('position', new THREE.Float32BufferAttribute(s.pos, 3));
  baseGeo.setAttribute('color', new THREE.Float32BufferAttribute(s.cols, 3));
  baseGeo.setAttribute('aSpan', new THREE.Float32BufferAttribute(s.span, 1));
  baseGeo.setAttribute('aChord', new THREE.Float32BufferAttribute(s.chord, 1));
  baseGeo.setAttribute('aTail', new THREE.Float32BufferAttribute(s.tail, 1));
  baseGeo.setIndex(s.indices);
  baseGeo.computeVertexNormals();

  const instGeo = new THREE.InstancedBufferGeometry();
  instGeo.index = baseGeo.index;
  instGeo.attributes.position = baseGeo.attributes.position;
  instGeo.attributes.normal = baseGeo.attributes.normal;
  instGeo.attributes.color = baseGeo.attributes.color;
  instGeo.attributes.aSpan = baseGeo.attributes.aSpan;
  instGeo.attributes.aChord = baseGeo.attributes.aChord;
  instGeo.attributes.aTail = baseGeo.attributes.aTail;
  instGeo.setAttribute('aBirdPhase', sharedPhase);
  instGeo.setAttribute('aFlapSpeed', sharedFlapSpeed);
  baseGeo.dispose();

  return instGeo;
}

const POLLEN_VERTEX = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform vec3 uSunDir;
  varying float vAlpha;
  varying float vSunGlow;

  void main() {
    vec3 pos = position;
    float s = 0.55 + fract(aPhase * 13.37) * 0.65;
    // Bounded multi-harmonic breeze drift (no harsh wrap-around pop)
    float t = uTime * 0.24 * s + aPhase * 6.28318;
    pos.x += sin(t) * 2.2 + cos(t * 0.61 + aPhase * 17.0) * 1.15;
    pos.y += sin(t * 1.35 + aPhase * 11.0) * 0.36 + cos(t * 0.48 + aPhase * 5.0) * 0.16;
    pos.z += cos(t * 0.78 + aPhase * 9.0) * 1.85 + sin(t * 0.43) * 0.75;

    vec4 worldPos = modelMatrix * vec4(pos, 1.0);
    vec4 mvPos = viewMatrix * worldPos;
    float dist = -mvPos.z;

    // Gently clear the mailbox & letter framing zone (0, -4.2) so motes never distract
    float mailboxDist = length(worldPos.xz - vec2(0.0, -4.2));
    float mailboxClear = smoothstep(0.85, 2.5, mailboxDist);

    // Subtle sunlit shimmer more noticeable when looking toward the golden-hour sun
    vec3 viewDir = normalize(worldPos.xyz - cameraPosition);
    float backlit = pow(clamp(dot(viewDir, normalize(uSunDir)), 0.0, 1.0), 2.2);
    vSunGlow = backlit;

    // Softly fade near camera (<2.2m) & distant horizon (>34m), plus slow twinkle
    float pulse = 0.48 + 0.52 * sin(uTime * (0.95 + s * 0.7) + aPhase * 23.0);
    vAlpha = smoothstep(34.0, 10.0, dist) * smoothstep(2.0, 4.6, dist) * pulse * mailboxClear;
    gl_PointSize = clamp(aSize * uPixelRatio * (18.5 / max(2.4, dist)), 1.3, 6.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const POLLEN_FRAGMENT = /* glsl */ `
  uniform sampler2D uGlowTex;
  varying float vAlpha;
  varying float vSunGlow;

  void main() {
    vec4 t = texture2D(uGlowTex, gl_PointCoord);
    float a = t.a * vAlpha * (0.28 + vSunGlow * 0.22);
    if (a < 0.01) discard;
    vec3 baseGold = vec3(0.95, 0.86, 0.67);
    vec3 backlitGold = vec3(1.0, 0.81, 0.52);
    vec3 col = mix(baseGold, backlitGold, vSunGlow);
    gl_FragColor = vec4(col, a);
  }
`;

/**
 * Instanced living valley wildlife (butterflies, bees, distant soaring birds,
 * sunlit pollen motes, and breeze-carried petals) consolidated to 6 total draw calls.
 */
export class LivingNature {
  public readonly group = new THREE.Group();
  private readonly butterflyAgents: ButterflyData[] = [];
  private readonly beeAgents: BeeData[] = [];
  private readonly birdAgents: BirdData[] = [];

  private readonly butterflyInst: THREE.InstancedMesh;
  private readonly butterflyMat: THREE.ShaderMaterial;
  private readonly beeBodyInst: THREE.InstancedMesh;
  private readonly beeWingInst: THREE.InstancedMesh;
  private readonly birdInst: THREE.InstancedMesh;
  private readonly birdLod1Inst: THREE.InstancedMesh;
  private readonly birdMat: THREE.ShaderMaterial;
  private readonly birdLod1Mat: THREE.ShaderMaterial;
  private readonly birdSharedCamPos = new THREE.Vector3();
  private readonly pollenPoints: THREE.Points;
  private readonly pollenMaterial: THREE.ShaderMaterial;
  private readonly petalParticles: THREE.InstancedMesh;
  private readonly petalSeeds: Float32Array;
  private readonly dummy = new THREE.Object3D();

  private readonly maxButterflies = 42;
  private readonly maxBees = 18;
  private readonly maxBirds = 22;
  private readonly maxPetals = 80;

  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];
  private readonly texturesToDispose: THREE.Texture[] = [];

  constructor(
    quality: QualityTier,
    hotspots: THREE.Vector3[],
    pixelRatio: number,
  ) {
    const rng = mulberry32(48912);
    const glowTex = createSoftGlowTexture(64);
    this.texturesToDispose.push(glowTex);

    const safeHotspots =
      hotspots.length > 0
        ? hotspots
        : [
            new THREE.Vector3(-2.5, getTerrainHeight(-2.5, 6) + 0.55, 6),
            new THREE.Vector3(2.8, getTerrainHeight(2.8, 2) + 0.55, 2),
            new THREE.Vector3(-1.8, getTerrainHeight(-1.8, -2) + 0.55, -2),
            new THREE.Vector3(3.2, getTerrainHeight(3.2, 8) + 0.55, 8),
          ];

    // 1. Colourful Alpine Butterflies (1 draw call via InstancedBufferAttribute aPhase/aSpeed/aSpecies)
    // Natural readable alpine swallowtail/Apollo/monarch span (~8.6 cm) clearly visible around foreground blooms
    const baseBfly = new THREE.PlaneGeometry(0.086, 0.068, 6, 3);
    const bGeo = new THREE.InstancedBufferGeometry();
    bGeo.index = baseBfly.index;
    bGeo.attributes.position = baseBfly.attributes.position;
    bGeo.attributes.uv = baseBfly.attributes.uv;
    baseBfly.dispose();

    const phases = new Float32Array(this.maxButterflies);
    const speeds = new Float32Array(this.maxButterflies);
    const species = new Float32Array(this.maxButterflies);
    for (let i = 0; i < this.maxButterflies; i++) {
      phases[i] = rng();
      speeds[i] = 9.8 + rng() * 5.6;
      species[i] = ((i % 6) + 0.35) / 6.0;

      // Distribute gently along visible foreground flower beds & meadow margins,
      // strictly clear of camera/walker zone and mailbox/letter framing zone (0, -4.2)
      const foreViewSpot = i < 14;
      const crossTrail = !foreViewSpot && i % 5 === 2;
      const baseAnchor = safeHotspots[i % safeHotspots.length];
      let ax = baseAnchor.x + (rng() - 0.5) * 6.0;
      let az = baseAnchor.z + (rng() - 0.5) * 6.0;
      if (foreViewSpot) {
        const side = i % 2 === 0 ? -1 : 1;
        ax = side * (1.35 + rng() * 3.8);
        az = -0.8 + rng() * 10.2;
      } else if (crossTrail) {
        ax = (rng() - 0.5) * 1.6;
        az = 1.6 + rng() * 9.0;
      }
      if (Math.hypot(ax, az + 4.2) < 2.55) {
        ax += ax >= 0 ? 2.7 : -2.7;
      }
      const ay = getTerrainHeight(ax, az) + 0.56 + rng() * 0.64;
      this.butterflyAgents.push({
        anchor: new THREE.Vector3(ax, ay, az),
        wanderCenter: new THREE.Vector3(ax, ay, az),
        orbitRadius: foreViewSpot ? 0.65 + rng() * 1.15 : crossTrail ? 1.3 + rng() * 1.7 : 0.75 + rng() * 1.9,
        speed: 0.40 + rng() * 0.42,
        phase: rng() * Math.PI * 2,
        verticalBob: 0.14 + rng() * 0.22,
        size: 0.88 + rng() * 0.38,
        crossTrail,
      });
    }
    bGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    bGeo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(speeds, 1));
    bGeo.setAttribute('aSpecies', new THREE.InstancedBufferAttribute(species, 1));
    this.geometriesToDispose.push(bGeo);

    this.butterflyMat = new THREE.ShaderMaterial({
      vertexShader: BUTTERFLY_VERTEX,
      fragmentShader: BUTTERFLY_FRAGMENT,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      side: THREE.DoubleSide,
    });
    this.materialsToDispose.push(this.butterflyMat);

    this.butterflyInst = new THREE.InstancedMesh(bGeo, this.butterflyMat, this.maxButterflies);
    this.butterflyInst.frustumCulled = false;
    this.group.add(this.butterflyInst);

    // 2. Bees (2 draw calls total: 1 body InstancedMesh + 1 wings InstancedMesh)
    const beeBodyGeo = new THREE.SphereGeometry(0.015, 6, 5);
    beeBodyGeo.scale(1, 0.9, 1.45);
    const beeWingGeo = new THREE.PlaneGeometry(0.03, 0.014);
    beeWingGeo.rotateX(-Math.PI / 2);
    this.geometriesToDispose.push(beeBodyGeo, beeWingGeo);

    const beeBodyMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#c88b22'),
      roughness: 0.75,
    });
    const beeWingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#eef4fa'),
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
    });
    this.materialsToDispose.push(beeBodyMat, beeWingMat);

    this.beeBodyInst = new THREE.InstancedMesh(beeBodyGeo, beeBodyMat, this.maxBees);
    this.beeWingInst = new THREE.InstancedMesh(beeWingGeo, beeWingMat, this.maxBees * 2);
    this.beeBodyInst.frustumCulled = false;
    this.beeWingInst.frustumCulled = false;
    this.group.add(this.beeBodyInst, this.beeWingInst);

    for (let i = 0; i < this.maxBees; i++) {
      const anchorA = safeHotspots[Math.floor(rng() * safeHotspots.length)].clone();
      const anchorB = safeHotspots[Math.floor(rng() * safeHotspots.length)].clone();
      this.beeAgents.push({
        anchorA,
        anchorB,
        speed: 0.42 + rng() * 0.45,
        phase: rng() * Math.PI * 2,
        worldPos: anchorA.clone(),
      });
    }

    // 3. Natural Alpine Bird Life (3D sculpted feathered wings + body + fanned tail across 2 seamless LODs)
    const birdPhases = new Float32Array(this.maxBirds);
    const birdFlapSpeeds = new Float32Array(this.maxBirds);

    // Build 3 loose flocks crossing the mid-valley sky vista & mountain pass (clear of treeline, camera & mailbox)
    const flocks = [
      { ox: -78, oz: -58, dx: 0.94, dz: -0.34, alt: 23, speed: 4.8, count: 6 },
      { ox: 72, oz: -88, dx: -0.92, dz: -0.38, alt: 29, speed: 5.1, count: 5 },
      { ox: -85, oz: -135, dx: 0.89, dz: 0.45, alt: 40, speed: 5.4, count: 4 },
    ];
    let bIdx = 0;
    for (let f = 0; f < flocks.length; f++) {
      const fl = flocks[f];
      for (let k = 0; k < fl.count && bIdx < this.maxBirds; k++) {
        const side = k % 2 === 0 ? -1 : 1;
        const rank = Math.ceil(k / 2);
        birdPhases[bIdx] = rng();
        birdFlapSpeeds[bIdx] = 5.4 + rng() * 1.7;
        this.birdAgents.push({
          originX: fl.ox + side * rank * (4.4 + rng() * 2.2) - fl.dx * rank * 3.2,
          originZ: fl.oz + rank * (3.6 + rng() * 1.8) - fl.dz * rank * 2.8,
          dirX: fl.dx,
          dirZ: fl.dz,
          radius: 0,
          speed: fl.speed + (rng() - 0.5) * 0.45,
          phase: f * 2.1 + k * 0.48,
          altitude: fl.alt + (rng() - 0.5) * 3.5,
          scale: 1.18 + rng() * 0.42,
          flapSpeed: birdFlapSpeeds[bIdx],
          isFlock: true,
          orbitMode: false,
        });
        bIdx++;
      }
    }
    while (bIdx < this.maxBirds) {
      birdPhases[bIdx] = rng();
      birdFlapSpeeds[bIdx] = 4.8 + rng() * 1.6;
      this.birdAgents.push({
        originX: (rng() - 0.5) * 78,
        originZ: -46 - rng() * 76,
        dirX: 1,
        dirZ: 0,
        radius: 26 + rng() * 36,
        speed: 0.13 + rng() * 0.10,
        phase: rng() * Math.PI * 2,
        altitude: 22 + rng() * 24,
        scale: 1.15 + rng() * 0.45,
        flapSpeed: birdFlapSpeeds[bIdx],
        isFlock: false,
        orbitMode: true,
      });
      bIdx++;
    }

    const phaseAttr = new THREE.InstancedBufferAttribute(birdPhases, 1);
    const flapAttr = new THREE.InstancedBufferAttribute(birdFlapSpeeds, 1);
    const birdGeo0 = buildBirdMeshGeometry(true, phaseAttr, flapAttr);
    const birdGeo1 = buildBirdMeshGeometry(false, phaseAttr, flapAttr);
    this.geometriesToDispose.push(birdGeo0, birdGeo1);

    const sunDir = new THREE.Vector3(-0.46, 0.115, -0.88).normalize();
    this.birdMat = new THREE.ShaderMaterial({
      vertexShader: BIRD_VERTEX,
      fragmentShader: BIRD_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uCameraPos: { value: this.birdSharedCamPos },
        uLodBands: { value: new THREE.Vector4(-1, -1, 68, 84) },
        uSunDir: { value: sunDir },
      },
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    this.birdLod1Mat = new THREE.ShaderMaterial({
      vertexShader: BIRD_VERTEX,
      fragmentShader: BIRD_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uCameraPos: { value: this.birdSharedCamPos },
        uLodBands: { value: new THREE.Vector4(68, 84, -1, -1) },
        uSunDir: { value: sunDir },
      },
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    this.materialsToDispose.push(this.birdMat, this.birdLod1Mat);

    this.birdInst = new THREE.InstancedMesh(birdGeo0, this.birdMat, this.maxBirds);
    this.birdLod1Inst = new THREE.InstancedMesh(birdGeo1, this.birdLod1Mat, this.maxBirds);
    this.birdLod1Inst.instanceMatrix = this.birdInst.instanceMatrix;
    this.birdInst.frustumCulled = false;
    this.birdLod1Inst.frustumCulled = false;
    this.group.add(this.birdInst, this.birdLod1Inst);

    // 4. Fine Sunlit Golden-Hour Pollen Motes (1 draw call, GPU-only motion)
    const pollenCount = 340;
    const pGeo = new THREE.BufferGeometry();
    const pPos = new Float32Array(pollenCount * 3);
    const pSizes = new Float32Array(pollenCount);
    const pPhases = new Float32Array(pollenCount);

    for (let i = 0; i < pollenCount; i++) {
      const px = (rng() - 0.5) * 44;
      const pz = (rng() - 0.5) * 40 + 3;
      // Concentrate motes naturally close to the flowering meadow canopy
      const heightBias = Math.pow(rng(), 1.45);
      const py = getTerrainHeight(px, pz) + 0.32 + heightBias * 3.0;
      pPos[i * 3] = px;
      pPos[i * 3 + 1] = py;
      pPos[i * 3 + 2] = pz;
      pSizes[i] = 0.72 + rng() * 1.05;
      pPhases[i] = rng();
    }
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSizes, 1));
    pGeo.setAttribute('aPhase', new THREE.BufferAttribute(pPhases, 1));
    this.geometriesToDispose.push(pGeo);

    this.pollenMaterial = new THREE.ShaderMaterial({
      vertexShader: POLLEN_VERTEX,
      fragmentShader: POLLEN_FRAGMENT,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uGlowTex: { value: glowTex },
        uSunDir: { value: new THREE.Vector3(-0.46, 0.115, -0.88).normalize() },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.materialsToDispose.push(this.pollenMaterial);

    this.pollenPoints = new THREE.Points(pGeo, this.pollenMaterial);
    this.group.add(this.pollenPoints);

    // 5. Drifting Petals (1 draw call)
    const petalGeo = new THREE.PlaneGeometry(0.036, 0.024);
    this.geometriesToDispose.push(petalGeo);
    const petalMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.78,
      envMapIntensity: 0.14,
      side: THREE.DoubleSide,
    });
    this.materialsToDispose.push(petalMat);

    this.petalParticles = new THREE.InstancedMesh(petalGeo, petalMat, this.maxPetals);
    this.petalSeeds = new Float32Array(this.maxPetals * 4);
    const pColor = new THREE.Color();
    const petalTints = ['#efe7d8', '#de7668', '#b8a6da', '#91b470'];

    for (let i = 0; i < this.maxPetals; i++) {
      this.petalSeeds[i * 4] = (rng() - 0.5) * 32;
      this.petalSeeds[i * 4 + 1] = 0.6 + rng() * 3.2;
      this.petalSeeds[i * 4 + 2] = (rng() - 0.5) * 34 + 3;
      this.petalSeeds[i * 4 + 3] = rng() * Math.PI * 2;
      pColor.set(petalTints[i % petalTints.length]);
      this.petalParticles.setColorAt(i, pColor);
    }
    if (this.petalParticles.instanceColor) {
      this.petalParticles.instanceColor.needsUpdate = true;
    }
    this.group.add(this.petalParticles);

    this.setQuality(quality);
    // Initialize all wildlife & petal instance matrices immediately so no unpositioned (0,0,0) geometry renders during transitions
    this.update(0, new THREE.Vector3(0, 4, 11));
  }

  public setQuality(quality: QualityTier): void {
    const scale = quality === 'high' ? 1.0 : quality === 'medium' ? 0.6 : 0.3;
    this.butterflyInst.count = Math.max(6, Math.round(this.maxButterflies * scale));
    const bees = Math.max(4, Math.round(this.maxBees * scale));
    this.beeBodyInst.count = bees;
    this.beeWingInst.count = bees * 2;
    const birdsCount = Math.max(4, Math.round(this.maxBirds * scale));
    this.birdInst.count = birdsCount;
    this.birdLod1Inst.count = birdsCount;
    this.petalParticles.count = Math.max(16, Math.round(this.maxPetals * scale));
    this.pollenPoints.visible = true;
  }

  public update(time: number, listenerPos: THREE.Vector3): { nearestBeeDist: number; nearestBeePan: number } {
    this.pollenMaterial.uniforms.uTime.value = time;
    this.butterflyMat.uniforms.uTime.value = time;
    this.birdSharedCamPos.copy(listenerPos);
    this.birdMat.uniforms.uTime.value = time;
    this.birdLod1Mat.uniforms.uTime.value = time;

    // Update instanced alpine butterflies (gentle meandering hover near flowers, camera/mailbox safe)
    for (let i = 0; i < this.butterflyInst.count; i++) {
      const b = this.butterflyAgents[i];
      const t = time * b.speed + b.phase;
      // Smooth figure-8 + organic drift across neighbor flower clusters
      const shiftX = Math.sin(time * 0.14 + b.phase * 2.0) * 1.1;
      const shiftZ = Math.cos(time * 0.11 + b.phase * 1.7) * 1.1;
      let nx = b.anchor.x + shiftX + Math.sin(t) * b.orbitRadius + Math.cos(t * 1.65) * 0.42;
      let nz = b.anchor.z + shiftZ + Math.sin(t * 0.85) * Math.cos(t * 0.55) * b.orbitRadius * 1.15;
      let ny = b.anchor.y + Math.sin(t * 2.15) * b.verticalBob + Math.cos(t * 0.9) * 0.12;

      // Gently deflect away from camera/listener lens AND mailbox/letter frame zone (0, -4.2)
      const camDx = nx - listenerPos.x;
      const camDz = nz - listenerPos.z;
      const camDist = Math.hypot(camDx, camDz);
      if (camDist < 2.35 && camDist > 0.001) {
        const push = (2.35 - camDist) / 2.35;
        nx += (camDx / camDist) * push * 1.45;
        nz += (camDz / camDist) * push * 1.45;
        ny += push * 0.28;
      }
      const mbDx = nx;
      const mbDz = nz + 4.2;
      const mbDist = Math.hypot(mbDx, mbDz);
      let mbScale = 1.0;
      if (mbDist < 2.35 && mbDist > 0.001) {
        mbScale = THREE.MathUtils.smoothstep(mbDist, 1.05, 2.35);
      }

      const dx = Math.cos(t) * b.orbitRadius * b.speed - Math.sin(t * 1.65) * 0.42 * 1.65 * b.speed;
      const dz = Math.cos(t * 0.85) * Math.cos(t * 0.55) * b.orbitRadius * b.speed;

      this.dummy.position.set(nx, ny, nz);
      // Present upper wing surfaces slightly toward standing observer/sun without unnatural static lock
      this.dummy.rotation.set(0.42 + Math.sin(t * 2.0) * 0.16, Math.atan2(dx, dz), Math.sin(t * 1.7) * 0.30);
      this.dummy.scale.setScalar(b.size * mbScale);
      this.dummy.updateMatrix();
      this.butterflyInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.butterflyInst.instanceMatrix.needsUpdate = true;

    // Update instanced bees & compute spatial proximity
    let nearestBeeDist = 999;
    let nearestBeePan = 0;

    for (let i = 0; i < this.beeBodyInst.count; i++) {
      const bee = this.beeAgents[i];
      const t = time * bee.speed + bee.phase;
      const pingPong = Math.sin(t) * 0.5 + 0.5;
      bee.worldPos.lerpVectors(bee.anchorA, bee.anchorB, pingPong);
      bee.worldPos.x += Math.sin(t * 5.2) * 0.16;
      bee.worldPos.y += Math.sin(t * 7.8) * 0.09 + 0.15;
      bee.worldPos.z += Math.cos(t * 4.6) * 0.16;

      const yaw = Math.atan2(bee.anchorB.x - bee.anchorA.x, bee.anchorB.z - bee.anchorA.z);
      this.dummy.position.copy(bee.worldPos);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.beeBodyInst.setMatrixAt(i, this.dummy.matrix);

      const flutter = Math.sin(time * 58 + bee.phase) * 0.65;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      this.dummy.position.set(bee.worldPos.x - 0.013 * cosY, bee.worldPos.y + 0.013, bee.worldPos.z + 0.013 * sinY);
      this.dummy.rotation.set(0, yaw, flutter);
      this.dummy.updateMatrix();
      this.beeWingInst.setMatrixAt(i * 2, this.dummy.matrix);

      this.dummy.position.set(bee.worldPos.x + 0.013 * cosY, bee.worldPos.y + 0.013, bee.worldPos.z - 0.013 * sinY);
      this.dummy.rotation.set(0, yaw, -flutter);
      this.dummy.updateMatrix();
      this.beeWingInst.setMatrixAt(i * 2 + 1, this.dummy.matrix);

      const dist = bee.worldPos.distanceTo(listenerPos);
      if (dist < nearestBeeDist) {
        nearestBeeDist = dist;
        nearestBeePan = THREE.MathUtils.clamp((bee.worldPos.x - listenerPos.x) / 6, -1, 1);
      }
    }
    this.beeBodyInst.instanceMatrix.needsUpdate = true;
    this.beeWingInst.instanceMatrix.needsUpdate = true;

    // Update instanced crossing flocks & soaring alpine birds (zero allocations, GPU hinged wings)
    for (let i = 0; i < this.birdInst.count; i++) {
      const bird = this.birdAgents[i];
      let bx = 0;
      let by = 0;
      let bz = 0;
      let vx = 0;
      let vz = 1;
      let roll = 0;

      let pitch = 0.08;
      if (bird.orbitMode) {
        const t = time * bird.speed + bird.phase;
        bx = bird.originX + Math.cos(t) * bird.radius;
        bz = bird.originZ + Math.sin(t) * bird.radius;
        const dAlt = Math.cos(t * 2.0) * 0.14;
        by = bird.altitude + Math.sin(t * 2.0) * 3.8;
        vx = -Math.sin(t);
        vz = Math.cos(t);
        roll = 0.34 + Math.sin(time * 0.45 + bird.phase) * 0.08;
        pitch = 0.06 - dAlt * 0.6;
      } else {
        // Periodic wide valley sky sweep crossing over mid-valley & mountain pass
        const spanLen = 195;
        const travel = ((time * bird.speed + bird.phase * 15.0) % spanLen) - 10;
        const curveOffset = Math.sin(travel * 0.022 + bird.phase) * 11.0;
        bx = bird.originX + bird.dirX * travel - bird.dirZ * curveOffset;
        bz = bird.originZ + bird.dirZ * travel + bird.dirX * curveOffset;
        const dAlt = Math.cos(time * 0.35 + bird.phase) * 0.14;
        by = bird.altitude + Math.sin(time * 0.35 + bird.phase) * 2.8;
        const dCurve = Math.cos(travel * 0.022 + bird.phase) * 0.26;
        vx = bird.dirX - bird.dirZ * dCurve;
        vz = bird.dirZ + bird.dirX * dCurve;
        roll = dCurve * 0.72 + Math.sin(time * 0.55 + bird.phase) * 0.08;
        pitch = 0.08 - dAlt * 0.5;
      }

      this.dummy.position.set(bx, by, bz);
      this.dummy.rotation.set(pitch, Math.atan2(vx, vz), roll);
      this.dummy.scale.setScalar(bird.scale);
      this.dummy.updateMatrix();
      this.birdInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.birdInst.instanceMatrix.needsUpdate = true;

    // Update drifting petals
    const count = this.petalParticles.count;
    for (let i = 0; i < count; i++) {
      const sx = this.petalSeeds[i * 4];
      const sy = this.petalSeeds[i * 4 + 1];
      const sz = this.petalSeeds[i * 4 + 2];
      const ph = this.petalSeeds[i * 4 + 3];

      const driftX = ((sx + time * 0.55 + 22) % 44) - 22;
      const driftZ = ((sz + time * 0.28 + 20) % 40) - 18;
      const groundY = getTerrainHeight(driftX, driftZ);
      const yCycle = sy - ((time * 0.18 + ph) % sy);
      const py = groundY + 0.25 + Math.max(0, yCycle);

      this.dummy.position.set(
        driftX + Math.sin(time * 1.4 + ph) * 0.35,
        py,
        driftZ + Math.cos(time * 1.2 + ph) * 0.3,
      );
      this.dummy.rotation.set(
        time * 1.8 + ph,
        time * 1.1 + ph * 2,
        Math.sin(time * 2.2 + ph) * 0.8,
      );
      // Shrink petals gently near mailbox/letter zone (0, -4.2) and right next to camera lens
      const mbDist = Math.hypot(this.dummy.position.x, this.dummy.position.z + 4.2);
      const camDist = this.dummy.position.distanceTo(listenerPos);
      const mbScale = THREE.MathUtils.smoothstep(mbDist, 0.75, 1.85) * THREE.MathUtils.smoothstep(camDist, 1.1, 2.5);
      this.dummy.scale.setScalar(mbScale);
      this.dummy.updateMatrix();
      this.petalParticles.setMatrixAt(i, this.dummy.matrix);
    }
    this.petalParticles.instanceMatrix.needsUpdate = true;

    return { nearestBeeDist, nearestBeePan };
  }

  public setPixelRatio(pixelRatio: number): void {
    this.pollenMaterial.uniforms.uPixelRatio.value = pixelRatio;
  }

  public dispose(): void {
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
  }
}
