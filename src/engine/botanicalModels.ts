import * as THREE from 'three';
import { clamp, mulberry32 } from './noise';

export interface MeshPart {
  geo: THREE.BufferGeometry;
  color: THREE.Color;
  swayScale?: number;
  maxHeight?: number;
}

export interface BotanicalSpeciesGeometry {
  /** Petals & blossoms (receives petalMaps + per-instance tinting via instanceColor) */
  petals: THREE.BufferGeometry;
  /** Stems, leaves, sepals, bracts (receives leafMaps + subtle chlorophyll variation) */
  foliage: THREE.BufferGeometry;
  /** Optional textured flower seed disc / stamens (receives discMaps) */
  disc: THREE.BufferGeometry | null;
  /** Normalized plant height in meters */
  height: number;
}

/**
 * Merges multiple sub-geometries into a single BufferGeometry with position, normal,
 * uv, vertex color, and aSwayWeight attributes ready for GPU instancing.
 */
export function mergeSpeciesParts(parts: MeshPart[], defaultMaxHeight: number): THREE.BufferGeometry {
  if (parts.length === 0) {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
    empty.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3));
    empty.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(0), 2));
    empty.setAttribute('color', new THREE.BufferAttribute(new Float32Array(0), 3));
    empty.setAttribute('aSwayWeight', new THREE.BufferAttribute(new Float32Array(0), 1));
    return empty;
  }

  let totalVerts = 0;
  const normalized = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    totalVerts += g.attributes.position.count;
    return { ...p, geo: g };
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);
  const sway = new Float32Array(totalVerts);

  let offset = 0;
  for (const part of normalized) {
    const pos = part.geo.attributes.position;
    const nor = part.geo.attributes.normal;
    const uv = part.geo.attributes.uv;
    const localCol = part.geo.attributes.color;
    const count = pos.count;
    const maxH = Math.max(0.08, part.maxHeight ?? defaultMaxHeight);
    const swayMult = part.swayScale ?? 1.0;

    for (let i = 0; i < count; i++) {
      const i3 = (offset + i) * 3;
      const i2 = (offset + i) * 2;
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);

      positions[i3] = vx;
      positions[i3 + 1] = vy;
      positions[i3 + 2] = vz;

      normals[i3] = nor.getX(i);
      normals[i3 + 1] = nor.getY(i);
      normals[i3 + 2] = nor.getZ(i);

      if (uv) {
        uvs[i2] = uv.getX(i);
        uvs[i2 + 1] = uv.getY(i);
      } else {
        uvs[i2] = 0.5;
        uvs[i2 + 1] = 0.5;
      }

      const hNorm = clamp(vy / maxH, 0, 1);
      // Realistic basal contact AO: softly shade bottom 0..10 cm into soil humus
      const rootAO = 0.34 + 0.66 * Math.min(1, hNorm * 2.1);
      const cr = localCol ? localCol.getX(i) * part.color.r : part.color.r;
      const cg = localCol ? localCol.getY(i) * part.color.g : part.color.g;
      const cb = localCol ? localCol.getZ(i) * part.color.b : part.color.b;

      colors[i3] = cr * rootAO;
      colors[i3 + 1] = cg * rootAO;
      colors[i3 + 2] = cb * rootAO;

      sway[offset + i] = clamp(vy / maxH, 0, 1.25) * swayMult;
    }

    offset += count;
    part.geo.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  out.setAttribute('aSwayWeight', new THREE.BufferAttribute(sway, 1));
  out.computeBoundingSphere();
  return out;
}

/**
 * Generates a curved tapered stem along a 3D Catmull-Rom path.
 */
function createTaperedStem(
  points: THREE.Vector3[],
  rBottom: number,
  rTop: number,
  tubularSegs = 5,
  radialSegs = 4,
): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const geo = new THREE.TubeGeometry(curve, tubularSegs, 1, radialSegs, false);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const vertsPerRing = radialSegs + 1;

  for (let s = 0; s <= tubularSegs; s++) {
    const t = s / tubularSegs;
    const center = curve.getPointAt(t);
    const radius = rBottom + (rTop - rBottom) * t;
    for (let r = 0; r < vertsPerRing; r++) {
      const idx = s * vertsPerRing + r;
      if (idx >= pos.count) break;
      const dx = pos.getX(idx) - center.x;
      const dy = pos.getY(idx) - center.y;
      const dz = pos.getZ(idx) - center.z;
      pos.setXYZ(
        idx,
        center.x + dx * radius,
        center.y + dy * radius,
        center.z + dz * radius,
      );
      if (uv) {
        uv.setXY(idx, r / radialSegs, t);
      }
    }
  }
  geo.computeVertexNormals();
  return geo;
}

interface PetalContourOpts {
  length: number;
  width: number;
  cupDepth: number;
  reflexTip?: number;
  crinkleAmp?: number;
  notchDepth?: number;
  fringeCount?: number;
  baseColor?: THREE.Color;
  tipColor?: THREE.Color;
  seed?: number;
}

/**
 * Sculpted multi-segment botanical petal with natural silhouette tapering,
 * transverse cupping, reflexed edge curl, optional apical notch or fringe,
 * silk crinkles, and smooth throat-to-tip vertex color gradient.
 */
function createSculptedPetal(opts: PetalContourOpts): THREE.BufferGeometry {
  // Smooth multi-segment tessellation on broad cupped petals (poppy/rose/wild rose) eliminates faceted edges
  const segW = opts.fringeCount ? 6 : opts.width >= 0.04 ? 6 : 3;
  const segL = opts.width >= 0.04 ? 6 : 4;
  const geo = new THREE.PlaneGeometry(opts.width, opts.length, segW, segL);
  geo.translate(0, opts.length / 2, 0);

  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const rng = mulberry32(opts.seed ?? 42);
  const asym = (rng() - 0.5) * 0.16;
  const edgeWave = (rng() - 0.5) * 0.08;

  const baseC = opts.baseColor ?? new THREE.Color('#e6e6e6');
  const tipC = opts.tipColor ?? new THREE.Color('#ffffff');
  const tmpC = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const rawX = pos.getX(i);
    const rawY = pos.getY(i);
    const u = rawX / (opts.width * 0.5 + 1e-5); // -1..1
    const v = clamp(rawY / opts.length, 0, 1); // 0..1

    // Broad obovate botanical contour: softly rounded petal tips on roses/poppies/wild roses
    // (eliminates pinched pointy triangle tips visible in macro close-ups)
    const isBroad = opts.width >= 0.03 && !opts.fringeCount;
    const tipArc = isBroad
      ? Math.sqrt(Math.max(0.06, 1 - Math.pow(Math.max(0, v - 0.62) / 0.38, 2.0) * 0.72))
      : Math.sin(Math.pow(v, 0.56) * Math.PI * 0.94);
    const widthProfile =
      (isBroad
        ? (0.28 + 0.84 * Math.pow(Math.min(1, v / 0.68), 0.55)) * tipArc
        : tipArc * (0.24 + 0.88 * Math.pow(v, 0.34))) *
      (1.0 + Math.sin(v * 7.5 + (opts.seed ?? 1) * 0.7) * edgeWave * v);
    let x = rawX * widthProfile + v * asym * opts.width * 0.16;
    let y = rawY;
    // Softly round apical edge corners across the upper tip row for broad petals
    if (isBroad && v > 0.78) {
      y -= u * u * opts.length * 0.08 * smoothstepLocal(0.78, 1.0, v);
    }

    // Optional obcordate heart-notch (wild rose / poppy) or fringed cornflower tip
    if (opts.notchDepth && v > 0.72) {
      const centerDip = Math.exp(-u * u * 10.0) * smoothstepLocal(0.72, 1.0, v);
      y -= centerDip * opts.notchDepth;
    }
    if (opts.fringeCount && v > 0.75) {
      const tooth = Math.abs(Math.sin(u * Math.PI * opts.fringeCount)) * smoothstepLocal(0.75, 1.0, v);
      y -= (1.0 - tooth) * opts.length * 0.22;
      x *= 1.0 + v * 0.24;
    }

    // Transverse bowl cupping + smooth outward lip reflex + soft organic silk undulation
    const cup = (1.0 - u * u) * Math.sin(v * Math.PI) * opts.cupDepth;
    const reflex = opts.reflexTip ? Math.pow(Math.max(0, v - 0.52) / 0.48, 2.0) * opts.reflexTip : 0;
    const crinkle = opts.crinkleAmp
      ? (Math.sin(u * 4.6 + v * 6.0 + (opts.seed ?? 1)) * 0.7 + Math.cos(u * 8.2 - v * 4.5) * 0.3) * opts.crinkleAmp * v
      : 0;

    pos.setXYZ(i, x, y, cup - reflex + crinkle);

    tmpC.lerpColors(baseC, tipC, Math.pow(v, 0.75));
    col[i * 3] = tmpC.r;
    col[i * 3 + 1] = tmpC.g;
    col[i * 3 + 2] = tmpC.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  // Softly blend broad petal normals slightly forward/upward to eliminate harsh flat-plane shading jumps
  if (opts.width >= 0.03) {
    const nAttr = geo.attributes.normal;
    const tmpN = new THREE.Vector3();
    for (let i = 0; i < nAttr.count; i++) {
      tmpN.set(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
      const uNorm = Math.min(1, Math.abs(pos.getX(i)) / (opts.width * 0.5 + 1e-5));
      tmpN.x += Math.sign(pos.getX(i)) * uNorm * 0.14;
      tmpN.z += 0.24;
      tmpN.normalize();
      nAttr.setXYZ(i, tmpN.x, tmpN.y, tmpN.z);
    }
    nAttr.needsUpdate = true;
  }
  return geo;
}

/**
 * Sculpted botanical leaf with natural midrib fold, serrated or lobed edge contour,
 * and downward arching gravity curve.
 */
function createBotanicalLeaf(
  length: number,
  width: number,
  archDrop: number,
  serrations = 0,
  lobed = false,
): THREE.BufferGeometry {
  const segW = 2;
  const segL = 4;
  const geo = new THREE.PlaneGeometry(width, length, segW, segL);
  geo.translate(0, length / 2, 0);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const rawX = pos.getX(i);
    const rawY = pos.getY(i);
    const u = rawX / (width * 0.5 + 1e-5);
    const v = clamp(rawY / length, 0, 1);

    let contour = Math.sin(Math.pow(v, 0.72) * Math.PI);
    if (lobed) {
      contour *= 0.55 + 0.55 * Math.abs(Math.sin(v * Math.PI * 3.5));
    }
    if (serrations > 0 && Math.abs(u) > 0.7) {
      contour *= 0.88 + 0.14 * Math.sin(v * Math.PI * serrations);
    }

    const x = rawX * contour;
    // Midrib V-crease + natural downward arch
    const vFold = Math.abs(u) * 0.012 * contour;
    const archZ = -Math.pow(v, 1.75) * archDrop + vFold;
    pos.setXYZ(i, x, rawY, archZ);
  }

  geo.computeVertexNormals();
  return geo;
}

function smoothstepLocal(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Compound pinnate rose leaf (petiole + 5 serrated leaflets).
 */
function createCompoundRoseLeafParts(
  scale: number,
  origin: THREE.Vector3,
  yaw: number,
  tiltOut: number,
  maxH: number,
): MeshPart[] {
  const parts: MeshPart[] = [];
  const leafColor = new THREE.Color('#395f27');
  const leafletSpecs: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.085, 0.044, 0, 0.075], // terminal leaflet
    [0.068, 0.036, 0.95, 0.042], // upper pair
    [0.068, 0.036, -0.95, 0.042],
    [0.056, 0.030, 1.15, 0.016], // lower pair
    [0.056, 0.030, -1.15, 0.016],
  ];

  // Petiole rachis
  const rachis = createTaperedStem(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0.04 * scale, 0.04 * scale),
      new THREE.Vector3(0, 0.055 * scale, 0.082 * scale),
    ],
    0.003 * scale,
    0.0018 * scale,
    4,
    4,
  );
  rachis.rotateX(tiltOut * 0.4);
  rachis.rotateY(yaw);
  rachis.translate(origin.x, origin.y, origin.z);
  parts.push({ geo: rachis, color: leafColor, maxHeight: maxH });

  for (const [lLen, lWid, sideAng, distAlong] of leafletSpecs) {
    const lf = createBotanicalLeaf(lLen * scale, lWid * scale, 0.015 * scale, 10, false);
    lf.rotateX(Math.PI * 0.44);
    lf.rotateY(sideAng);
    lf.translate(0, 0.045 * scale, distAlong * scale);
    lf.rotateX(tiltOut * 0.35);
    lf.rotateY(yaw);
    lf.translate(origin.x, origin.y, origin.z);
    parts.push({ geo: lf, color: leafColor, maxHeight: maxH });
  }

  return parts;
}

// ============================================================================
// 1. GARDEN ROSES (3 blooming stages: full, half-open, bud)
// ============================================================================
export function buildRoseSpecies(stage: 'full' | 'half' | 'bud'): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const stemH = stage === 'full' ? 0.62 : stage === 'half' ? 0.56 : 0.48;
  const bendX = stage === 'full' ? 0.04 : stage === 'half' ? -0.03 : 0.025;
  const stemColor = new THREE.Color('#3b5a28');

  // Curved thorny cane
  const cane = createTaperedStem(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(bendX * 0.25, stemH * 0.35, 0.012),
      new THREE.Vector3(bendX * 0.75, stemH * 0.72, -0.008),
      new THREE.Vector3(bendX, stemH, 0),
    ],
    0.0095,
    0.0055,
    9,
    6,
  );
  foliageParts.push({ geo: cane, color: stemColor, maxHeight: stemH });

  // Curved rose thorns along the stem
  for (let t = 0; t < 4; t++) {
    const ty = 0.12 + t * 0.1;
    const thorn = new THREE.ConeGeometry(0.0032, 0.013, 5);
    thorn.rotateZ(-1.15);
    thorn.rotateY(t * 2.1);
    thorn.translate(bendX * (ty / stemH), ty, 0);
    foliageParts.push({ geo: thorn, color: new THREE.Color('#5a4b32'), maxHeight: stemH });
  }

  // Compound pinnate rose leaves (compact real-world rose foliage proportions)
  foliageParts.push(
    ...createCompoundRoseLeafParts(0.72, new THREE.Vector3(bendX * 0.3, stemH * 0.32, 0), 0.5, 0.3, stemH),
    ...createCompoundRoseLeafParts(0.64, new THREE.Vector3(bendX * 0.65, stemH * 0.6, 0), -2.4, 0.25, stemH),
  );

  // Swollen green receptacle (hip) & 5 reflexed calyx sepals
  const hip = new THREE.SphereGeometry(0.014, 8, 6);
  hip.scale(1, 1.25, 1);
  hip.translate(bendX, stemH + 0.005, 0);
  foliageParts.push({ geo: hip, color: new THREE.Color('#3b5d27'), maxHeight: stemH + 0.08 });

  for (let s = 0; s < 5; s++) {
    const sepal = createBotanicalLeaf(0.032, 0.012, stage === 'bud' ? -0.012 : 0.015, 0, false);
    sepal.rotateX(stage === 'bud' ? 0.3 : 1.28);
    sepal.rotateY((s / 5) * Math.PI * 2);
    sepal.translate(bendX, stemH + 0.013, 0);
    foliageParts.push({ geo: sepal, color: new THREE.Color('#3b5d27'), maxHeight: stemH + 0.08 });
  }

  // Concentric Fibonacci spiraled imbricated petals with high-centered heart bud
  const petalCount = stage === 'full' ? 28 : stage === 'half' ? 16 : 8;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const throatTint = new THREE.Color('#5f4045');
  const tipTint = new THREE.Color('#fbf7f2');

  const roseRng = mulberry32(stage === 'full' ? 311 : stage === 'half' ? 312 : 313);
  for (let i = 0; i < petalCount; i++) {
    const frac = i / Math.max(1, petalCount - 1); // 0 = innermost heart spiral, 1 = outermost
    const angle = i * goldenAngle + (roseRng() - 0.5) * 0.14;
    const radiusOffset = 0.0035 + Math.pow(frac, 1.15) * (stage === 'full' ? 0.025 : stage === 'half' ? 0.016 : 0.008);

    // High-centered conical spiral inside -> gracefully opening & reflexed outer whorls with subtle organic jitter
    const tiltOut =
      (stage === 'full'
        ? frac < 0.3
          ? 0.06 + frac * 0.65
          : 0.25 + Math.pow((frac - 0.3) / 0.7, 0.9) * 0.92
        : stage === 'half'
          ? 0.06 + frac * 0.56
          : 0.04 + frac * 0.2) + (roseRng() - 0.5) * 0.09;

    const pLen = (0.038 + frac * (stage === 'full' ? 0.03 : stage === 'half' ? 0.022 : 0.012)) * (0.94 + roseRng() * 0.13);
    const pWid = (0.032 + frac * (stage === 'full' ? 0.036 : stage === 'half' ? 0.022 : 0.014)) * (0.93 + roseRng() * 0.14);

    const petal = createSculptedPetal({
      length: pLen,
      width: pWid,
      cupDepth: 0.016 + (1 - frac) * 0.009,
      reflexTip: frac > 0.38 && stage !== 'bud' ? 0.016 * frac : 0,
      crinkleAmp: 0.0016,
      baseColor: throatTint,
      tipColor: tipTint,
      seed: 100 + i,
    });

    petal.rotateX(tiltOut);
    petal.rotateZ((frac - 0.5) * 0.12);
    petal.translate(0, 0, radiusOffset);
    petal.rotateY(angle);
    petal.translate(bendX, stemH + 0.017 - frac * 0.005, 0);

    petalParts.push({
      geo: petal,
      color: new THREE.Color('#ffffff'),
      maxHeight: stemH + 0.1,
    });
  }

  // Detailed golden stamen cluster & anthers inside open rose heart
  if (stage === 'full') {
    const core = new THREE.SphereGeometry(0.0068, 7, 5);
    core.translate(bendX, stemH + 0.025, 0);
    discParts.push({ geo: core, color: new THREE.Color('#c88b1e'), maxHeight: stemH + 0.1 });

    for (let st = 0; st < 10; st++) {
      const sAng = (st / 10) * Math.PI * 2 + (st % 2) * 0.2;
      const rad = 0.0085 + (st % 3) * 0.0018;
      const anther = new THREE.SphereGeometry(0.0021, 5, 4);
      anther.translate(
        bendX + Math.cos(sAng) * rad,
        stemH + 0.0285 + (st % 2) * 0.0022,
        Math.sin(sAng) * rad,
      );
      discParts.push({ geo: anther, color: new THREE.Color('#f0c243'), maxHeight: stemH + 0.1 });
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, stemH + 0.1),
    foliage: mergeSpeciesParts(foliageParts, stemH + 0.1),
    disc: discParts.length > 0 ? mergeSpeciesParts(discParts, stemH + 0.1) : null,
    height: stemH + 0.09,
  };
}

// ============================================================================
// 2. WILD ROSE (Rosa canina / Dog Rose)
// ============================================================================
export function buildWildRoseSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const stemH = 0.58;

  const mainStem = createTaperedStem(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.04, 0.24, 0.02),
      new THREE.Vector3(0.11, 0.44, -0.02),
      new THREE.Vector3(0.14, stemH, 0.01),
    ],
    0.008,
    0.004,
    8,
    5,
  );
  foliageParts.push({ geo: mainStem, color: new THREE.Color('#42612b'), maxHeight: stemH });

  // Secondary arching branch carrying a second open blossom
  const sideBranch = createTaperedStem(
    [
      new THREE.Vector3(0.06, 0.31, 0.01),
      new THREE.Vector3(-0.04, 0.42, 0.05),
      new THREE.Vector3(-0.09, 0.49, 0.07),
    ],
    0.005,
    0.003,
    6,
    5,
  );
  foliageParts.push({ geo: sideBranch, color: new THREE.Color('#42612b'), maxHeight: stemH });

  foliageParts.push(
    ...createCompoundRoseLeafParts(0.85, new THREE.Vector3(0.03, 0.2, 0.01), 0.7, 0.35, stemH),
    ...createCompoundRoseLeafParts(0.75, new THREE.Vector3(0.08, 0.38, -0.01), -1.8, 0.3, stemH),
  );

  const heads: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.14, stemH, 0.01, 1.0],
    [-0.09, 0.49, 0.07, 0.84],
  ];

  for (const [hx, hy, hz, hScale] of heads) {
    // Receptacle + 5 sepals
    for (let s = 0; s < 5; s++) {
      const sep = createBotanicalLeaf(0.028 * hScale, 0.009 * hScale, 0.01, 0, false);
      sep.rotateX(1.38);
      sep.rotateY((s / 5) * Math.PI * 2 + 0.3);
      sep.translate(hx, hy, hz);
      foliageParts.push({ geo: sep, color: new THREE.Color('#466c2d'), maxHeight: stemH + 0.06 });
    }

    // 5 organically varied notched heart-shaped cupped petals (natural overlap & blush throat)
    const wrRng = mulberry32(219 + Math.round(hx * 100));
    for (let p = 0; p < 5; p++) {
      const lenJitter = 0.92 + wrRng() * 0.18;
      const widJitter = 0.94 + wrRng() * 0.16;
      const pet = createSculptedPetal({
        length: 0.052 * hScale * lenJitter,
        width: 0.05 * hScale * widJitter,
        cupDepth: (0.013 + wrRng() * 0.004) * hScale,
        reflexTip: 0.003 * hScale,
        notchDepth: (0.005 + wrRng() * 0.003) * hScale,
        crinkleAmp: 0.0022,
        baseColor: new THREE.Color('#e2b1a4'),
        tipColor: new THREE.Color('#fffaf6'),
        seed: 200 + p,
      });
      pet.rotateX(1.04 + (p % 2) * 0.14 + (wrRng() - 0.5) * 0.14);
      pet.rotateZ((wrRng() - 0.5) * 0.12);
      pet.rotateY((p / 5) * Math.PI * 2 + (wrRng() - 0.5) * 0.16);
      pet.translate(hx, hy + 0.005 + (p % 2) * 0.0012, hz);
      petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: stemH + 0.06 });
    }

    // Golden stamen ring
    const center = new THREE.TorusGeometry(0.012 * hScale, 0.0055 * hScale, 6, 12);
    center.rotateX(Math.PI / 2);
    center.translate(hx, hy + 0.012, hz);
    discParts.push({ geo: center, color: new THREE.Color('#ebb12c'), maxHeight: stemH + 0.06 });
  }

  return {
    petals: mergeSpeciesParts(petalParts, stemH + 0.06),
    foliage: mergeSpeciesParts(foliageParts, stemH + 0.06),
    disc: mergeSpeciesParts(discParts, stemH + 0.06),
    height: stemH + 0.05,
  };
}

// ============================================================================
// 3. OXEYE DAISY (Leucanthemum vulgare)
// ============================================================================
export function buildOxeyeDaisySpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const stemH = 0.48;
  const bend = 0.032;

  const stem = createTaperedStem(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(bend * 0.25, stemH * 0.35, 0.008),
      new THREE.Vector3(bend * 0.72, stemH * 0.7, -0.006),
      new THREE.Vector3(bend, stemH, 0),
    ],
    0.0072,
    0.0046,
    8,
    5,
  );
  foliageParts.push({ geo: stem, color: new THREE.Color('#3b6425'), maxHeight: stemH });

  // Lobed cauline leaves along stem (compact proportional scale)
  for (let l = 0; l < 3; l++) {
    const ly = 0.06 + l * 0.09;
    const leaf = createBotanicalLeaf(0.095 - l * 0.015, 0.024 - l * 0.003, 0.018, 8, true);
    leaf.rotateX(0.98);
    leaf.rotateY(l * 2.2 + 0.3);
    leaf.translate(bend * (ly / stemH), ly, 0);
    foliageParts.push({ geo: leaf, color: new THREE.Color('#345921'), maxHeight: stemH });
  }

  // Rounded green involucre cup beneath disc (eliminates sharp downward cone poke)
  const cup = new THREE.SphereGeometry(0.021, 12, 6, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
  cup.scale(1, 0.52, 1);
  cup.translate(bend, stemH + 0.002, 0);
  foliageParts.push({ geo: cup, color: new THREE.Color('#3e6428'), maxHeight: stemH + 0.04 });

  // Raised convex Fibonacci floret dome + subtle golden pollen anthers
  const disc = new THREE.SphereGeometry(0.021, 14, 7, 0, Math.PI * 2, 0, Math.PI * 0.56);
  disc.scale(1, 0.46, 1);
  disc.translate(bend, stemH + 0.003, 0);
  discParts.push({ geo: disc, color: new THREE.Color('#dda322'), maxHeight: stemH + 0.04 });

  for (let d = 0; d < 10; d++) {
    const a = d * Math.PI * (3 - Math.sqrt(5));
    const r = Math.sqrt((d + 0.5) / 10) * 0.014;
    const tuft = new THREE.SphereGeometry(0.0022, 4, 4);
    tuft.translate(bend + Math.cos(a) * r, stemH + 0.012 + (1 - r / 0.016) * 0.002, Math.sin(a) * r);
    discParts.push({ geo: tuft, color: new THREE.Color('#f0c64b'), maxHeight: stemH + 0.04 });
  }

  // 24 relaxed, gently curving ray petals (natural open saucer rather than spiky upward crown)
  const rng = mulberry32(771);
  const petalCount = 24;
  for (let p = 0; p < petalCount; p++) {
    const ring = p % 2;
    const angle = (p / petalCount) * Math.PI * 2 + (rng() - 0.5) * 0.12;
    const pet = createSculptedPetal({
      length: 0.068 + (rng() - 0.5) * 0.014,
      width: 0.0168 + (rng() - 0.5) * 0.0032,
      cupDepth: 0.0024,
      reflexTip: -0.006 - ring * 0.005, // Gently arch outward/downward at the tips
      notchDepth: 0.0022,
      baseColor: new THREE.Color('#d8cfb4'),
      tipColor: new THREE.Color('#f1ede1'),
      seed: 300 + p,
    });
    // Natural flat-to-slightly-relaxed ray plane (no spiky upward cone)
    pet.rotateX(Math.PI * 0.5 + 0.04 + ring * 0.07 + (rng() - 0.5) * 0.08);
    pet.rotateZ((rng() - 0.5) * 0.08);
    pet.translate(0, 0, 0.016);
    pet.rotateY(angle);
    pet.translate(bend, stemH + 0.003 + ring * 0.002, 0);
    petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: stemH + 0.05 });
  }

  return {
    petals: mergeSpeciesParts(petalParts, stemH + 0.05),
    foliage: mergeSpeciesParts(foliageParts, stemH + 0.05),
    disc: mergeSpeciesParts(discParts, stemH + 0.05),
    height: stemH + 0.04,
  };
}

// ============================================================================
// 4. SILK POPPY (Papaver rhoeas)
// ============================================================================
export function buildPoppySpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const stemH = 0.58;
  const bend = 0.055;

  const mainStem = createTaperedStem(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(bend * 0.2, stemH * 0.34, 0.015),
      new THREE.Vector3(bend * 0.72, stemH * 0.7, -0.01),
      new THREE.Vector3(bend, stemH, 0),
    ],
    0.0075,
    0.0042,
    9,
    5,
  );
  foliageParts.push({ geo: mainStem, color: new THREE.Color('#44642e'), maxHeight: stemH });

  // Secondary arching stem with characteristic drooping poppy bud
  const budStem = createTaperedStem(
    [
      new THREE.Vector3(0.01, 0.16, 0),
      new THREE.Vector3(-0.045, 0.34, 0.03),
      new THREE.Vector3(-0.075, 0.41, 0.05),
      new THREE.Vector3(-0.088, 0.385, 0.06),
    ],
    0.0045,
    0.003,
    7,
    5,
  );
  foliageParts.push({ geo: budStem, color: new THREE.Color('#44642e'), maxHeight: stemH });

  const budHead = new THREE.SphereGeometry(0.014, 8, 6);
  budHead.scale(0.85, 1.35, 0.85);
  budHead.rotateZ(0.85);
  budHead.translate(-0.092, 0.376, 0.062);
  foliageParts.push({ geo: budHead, color: new THREE.Color('#4f6f34'), maxHeight: stemH });

  // Pinnately lobed poppy basal leaves (slender natural fern-like cut)
  for (let l = 0; l < 3; l++) {
    const lf = createBotanicalLeaf(0.115, 0.032, 0.02, 0, true);
    lf.rotateX(1.06);
    lf.rotateY(l * 2.1 + 0.5);
    lf.translate(0, 0.03 + l * 0.02, 0);
    foliageParts.push({ geo: lf, color: new THREE.Color('#395826'), maxHeight: stemH });
  }

  // Ribbed dark stigmatic seed capsule + radiating silk stamen halo
  const capsule = new THREE.CylinderGeometry(0.0125, 0.0085, 0.02, 10);
  capsule.translate(bend, stemH + 0.013, 0);
  discParts.push({ geo: capsule, color: new THREE.Color('#516232'), maxHeight: stemH + 0.06 });

  const capCrown = new THREE.CylinderGeometry(0.0132, 0.012, 0.0035, 10);
  capCrown.translate(bend, stemH + 0.0235, 0);
  discParts.push({ geo: capCrown, color: new THREE.Color('#2d211d'), maxHeight: stemH + 0.06 });

  for (let st = 0; st < 16; st++) {
    const sAng = (st / 16) * Math.PI * 2 + (st % 2) * 0.14;
    const rad = 0.0155 + (st % 3) * 0.0022;
    const anther = new THREE.SphereGeometry(0.0026, 4, 4);
    anther.scale(1, 0.85, 1.35);
    anther.rotateY(sAng);
    anther.translate(
      bend + Math.cos(sAng) * rad,
      stemH + 0.012 + (st % 2) * 0.0025,
      Math.sin(sAng) * rad,
    );
    discParts.push({ geo: anther, color: new THREE.Color('#1a1014'), maxHeight: stemH + 0.06 });
  }

  // 4 broad overlapping tissue-silk petals (smooth curved cups, varied asymmetry, dark maroon blotches)
  const popRng = mulberry32(417);
  for (let p = 0; p < 4; p++) {
    const isInner = p % 2 === 1;
    const angle = (p / 4) * Math.PI * 2 + (isInner ? 0.16 : -0.1) + (popRng() - 0.5) * 0.1;
    const pet = createSculptedPetal({
      length: (isInner ? 0.078 : 0.084) * (0.94 + popRng() * 0.12),
      width: (isInner ? 0.084 : 0.09) * (0.94 + popRng() * 0.12),
      cupDepth: isInner ? 0.026 : 0.022,
      reflexTip: -0.004,
      crinkleAmp: 0.0038,
      notchDepth: 0.0032,
      baseColor: new THREE.Color('#1b090b'),
      tipColor: new THREE.Color('#f4edea'),
      seed: 400 + p,
    });
    pet.rotateX((isInner ? 0.68 : 0.9) + (popRng() - 0.5) * 0.08);
    pet.translate(0, 0, isInner ? 0.004 : 0.007);
    pet.rotateY(angle);
    pet.translate(bend, stemH + (isInner ? 0.003 : 0.001), 0);
    petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: stemH + 0.08 });
  }

  return {
    petals: mergeSpeciesParts(petalParts, stemH + 0.08),
    foliage: mergeSpeciesParts(foliageParts, stemH + 0.08),
    disc: mergeSpeciesParts(discParts, stemH + 0.08),
    height: stemH + 0.06,
  };
}

// ============================================================================
// 5. ALPINE LAVENDER (Lavandula angustifolia) — Sculpted Whorled Florets
// ============================================================================
export function buildLavenderSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const maxH = 0.56;

  const stems: ReadonlyArray<readonly [number, number, number, number]> = [
    [0, 0, 0.02, 0.55],
    [0.032, -0.024, 0.045, 0.51],
    [-0.034, 0.028, -0.04, 0.49],
    [0.018, 0.035, 0.03, 0.46],
  ];

  const sageLeafColor = new THREE.Color('#6a8262');

  for (let s = 0; s < stems.length; s++) {
    const [ox, oz, tipX, h] = stems[s];
    const stem = createTaperedStem(
      [
        new THREE.Vector3(ox * 0.4, 0, oz * 0.4),
        new THREE.Vector3(ox * 0.8, h * 0.45, oz * 0.8),
        new THREE.Vector3(ox + tipX, h, oz),
      ],
      0.0048,
      0.0026,
      7,
      4,
    );
    foliageParts.push({ geo: stem, color: sageLeafColor, maxHeight: maxH });

    // Opposite narrow silvery-sage linear leaves along lower half
    for (let l = 0; l < 4; l++) {
      const ly = 0.05 + l * 0.045;
      for (const side of [-1, 1]) {
        const leaf = createBotanicalLeaf(0.065, 0.01, 0.008, 0, false);
        leaf.rotateX(0.65);
        leaf.rotateY(l * 1.57 + (side > 0 ? 0 : Math.PI));
        leaf.translate(ox * 0.7, ly, oz * 0.7);
        foliageParts.push({ geo: leaf, color: sageLeafColor, maxHeight: maxH });
      }
    }

    // Stacked whorls of tubular calyxes + tiny sculpted 2-lipped florets (no spheres!)
    for (let tier = 0; tier < 8; tier++) {
      const frac = tier / 7;
      const ty = h * (0.64 + frac * 0.34);
      const tScale = 1.0 - frac * 0.38;
      const cx = ox + tipX * (ty / h);

      for (let f = 0; f < 4; f++) {
        const ang = tier * 0.78 + (f / 4) * Math.PI * 2;
        const calyx = new THREE.ConeGeometry(0.0055 * tScale, 0.016 * tScale, 5);
        calyx.rotateX(0.55);
        calyx.rotateY(ang);
        calyx.translate(cx + Math.cos(ang) * 0.006, ty, oz + Math.sin(ang) * 0.006);
        foliageParts.push({ geo: calyx, color: new THREE.Color('#5a5b6a'), maxHeight: maxH });

        const upperLip = createSculptedPetal({
          length: 0.014 * tScale,
          width: 0.011 * tScale,
          cupDepth: 0.003 * tScale,
          baseColor: new THREE.Color('#6a4fa3'),
          tipColor: new THREE.Color('#ffffff'),
          seed: 500 + tier * 4 + f,
        });
        upperLip.rotateX(0.75);
        upperLip.rotateY(ang);
        upperLip.translate(cx + Math.cos(ang) * 0.009, ty + 0.004, oz + Math.sin(ang) * 0.009);
        petalParts.push({ geo: upperLip, color: new THREE.Color('#ffffff'), maxHeight: maxH });
      }
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: null,
    height: maxH,
  };
}

// ============================================================================
// 6. WOODLAND BLUEBELL (Hyacinthoides non-scripta) — Arching Nodding Bells
// ============================================================================
export function buildBluebellSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const maxH = 0.52;

  // Glossy strap-like basal leaves
  for (let l = 0; l < 4; l++) {
    const lf = createBotanicalLeaf(0.24, 0.022, 0.065, 0, false);
    lf.rotateX(0.62);
    lf.rotateY((l / 4) * Math.PI * 2 + 0.4);
    lf.translate(0, 0.01, 0);
    foliageParts.push({ geo: lf, color: new THREE.Color('#2f5924'), maxHeight: maxH });
  }

  // Arching scape bending gracefully toward one side
  const scapeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.015, 0.22, 0.01),
    new THREE.Vector3(0.065, 0.42, 0.02),
    new THREE.Vector3(0.145, 0.47, 0.03),
    new THREE.Vector3(0.185, 0.42, 0.035),
  ]);
  const scape = createTaperedStem(scapeCurve.getPoints(4), 0.006, 0.0028, 12, 5);
  foliageParts.push({ geo: scape, color: new THREE.Color('#3b642c'), maxHeight: maxH });

  // 8 nodding 6-lobed tubular bell flowers hanging along the arch
  for (let b = 0; b < 8; b++) {
    const t = 0.46 + (b / 7) * 0.52;
    const pt = scapeCurve.getPointAt(t);
    const bellScale = 1.0 - (b / 7) * 0.32;

    // Slender pedicel
    const ped = createTaperedStem(
      [pt, new THREE.Vector3(pt.x + 0.014, pt.y - 0.015, pt.z + (b % 2 === 0 ? 0.01 : -0.01))],
      0.002,
      0.0016,
      3,
      4,
    );
    foliageParts.push({ geo: ped, color: new THREE.Color('#476b39'), maxHeight: maxH });

    // 6 curved bell-tepal lobes flared gracefully outward at bottom rim (true open bell, no closed pods!)
    const bellBase = new THREE.Vector3(pt.x + 0.014, pt.y - 0.016, pt.z + (b % 2 === 0 ? 0.01 : -0.01));
    const droopJitter = ((b % 3) - 1) * 0.1;
    for (let k = 0; k < 6; k++) {
      const pet = createSculptedPetal({
        length: 0.034 * bellScale,
        width: 0.0125 * bellScale,
        cupDepth: -0.003 * bellScale,
        reflexTip: 0.012 * bellScale, // Flare outward gracefully at lower lip!
        baseColor: new THREE.Color('#8ea0f2'),
        tipColor: new THREE.Color('#ffffff'),
        seed: 600 + b * 6 + k,
      });
      pet.rotateX(Math.PI - 0.42 + droopJitter); // Open downward-flared drooping bell
      pet.translate(0, 0, 0.005 * bellScale);
      pet.rotateY((k / 6) * Math.PI * 2 + b * 0.35);
      pet.translate(bellBase.x, bellBase.y, bellBase.z);
      petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: maxH });
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: null,
    height: maxH,
  };
}

// ============================================================================
// 7. MEADOW BUTTERCUP (Ranunculus acris)
// ============================================================================
export function buildButtercupSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const maxH = 0.44;

  const branches: ReadonlyArray<readonly [THREE.Vector3[], number]> = [
    [[new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.018, 0.2, 0.01), new THREE.Vector3(0.04, 0.42, 0.015)], 1.0],
    [[new THREE.Vector3(0.014, 0.16, 0.008), new THREE.Vector3(-0.045, 0.28, -0.02), new THREE.Vector3(-0.068, 0.36, -0.035)], 0.86],
    [[new THREE.Vector3(0.022, 0.22, 0.01), new THREE.Vector3(0.075, 0.3, 0.04), new THREE.Vector3(0.095, 0.35, 0.055)], 0.78],
  ];

  for (const [pts, scale] of branches) {
    const st = createTaperedStem(pts, 0.0045 * scale, 0.0025, 6, 4);
    foliageParts.push({ geo: st, color: new THREE.Color('#3b6525'), maxHeight: maxH });

    const tip = pts[pts.length - 1];
    // Green-gold central achene dome
    const center = new THREE.SphereGeometry(0.009 * scale, 7, 5);
    center.translate(tip.x, tip.y + 0.004, tip.z);
    discParts.push({ geo: center, color: new THREE.Color('#d29b24'), maxHeight: maxH });

    // 5 glossy cupped petals
    for (let p = 0; p < 5; p++) {
      const pet = createSculptedPetal({
        length: 0.03 * scale,
        width: 0.026 * scale,
        cupDepth: 0.009 * scale,
        baseColor: new THREE.Color('#e0a010'),
        tipColor: new THREE.Color('#ffffff'),
        seed: 700 + p,
      });
      pet.rotateX(0.92);
      pet.rotateY((p / 5) * Math.PI * 2);
      pet.translate(tip.x, tip.y, tip.z);
      petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: maxH });
    }
  }

  // Deeply palmate-lobed basal leaves
  for (let l = 0; l < 3; l++) {
    const lf = createBotanicalLeaf(0.11, 0.075, 0.02, 6, true);
    lf.rotateX(1.05);
    lf.rotateY(l * 2.1);
    lf.translate(0, 0.03 + l * 0.015, 0);
    foliageParts.push({ geo: lf, color: new THREE.Color('#325b1f'), maxHeight: maxH });
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: mergeSpeciesParts(discParts, maxH),
    height: maxH,
  };
}

// ============================================================================
// 8. TALL LUPINE (Lupinus polyphyllus) — Palmate Leaves & Pea-Blossom Raceme
// ============================================================================
export function buildLupineSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const maxH = 0.78;

  const stem = createTaperedStem(
    [
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.015, 0.35, 0.008),
      new THREE.Vector3(0.025, maxH, 0.012),
    ],
    0.011,
    0.0045,
    10,
    6,
  );
  foliageParts.push({ geo: stem, color: new THREE.Color('#3e652b'), maxHeight: maxH });

  // Signature radiating 7-leaflet palmate compound leaves
  for (let w = 0; w < 2; w++) {
    const petioleEnd = new THREE.Vector3(w === 0 ? 0.08 : -0.07, 0.14 + w * 0.09, w === 0 ? 0.06 : -0.05);
    const petiole = createTaperedStem(
      [new THREE.Vector3(0.01, 0.06 + w * 0.08, 0), petioleEnd],
      0.004,
      0.0025,
      4,
      4,
    );
    foliageParts.push({ geo: petiole, color: new THREE.Color('#3f672c'), maxHeight: maxH });

    for (let k = 0; k < 7; k++) {
      const ang = (k / 7) * Math.PI * 2;
      const leaflet = createBotanicalLeaf(0.095, 0.022, 0.022, 0, false);
      leaflet.rotateX(1.18);
      leaflet.rotateY(ang);
      leaflet.translate(petioleEnd.x, petioleEnd.y, petioleEnd.z);
      foliageParts.push({ geo: leaflet, color: new THREE.Color('#396128'), maxHeight: maxH });
    }
  }

  // 26 whorled pea-like florets (banner + wings) spiraling up the spire
  const floretCount = 26;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < floretCount; i++) {
    const frac = i / (floretCount - 1);
    const ty = 0.36 + frac * 0.38;
    const scale = 1.0 - frac * 0.58;
    const angle = i * goldenAngle;
    const cx = 0.022 * (ty / maxH);

    // Upright banner petal
    const banner = createSculptedPetal({
      length: 0.032 * scale,
      width: 0.026 * scale,
      cupDepth: 0.008 * scale,
      baseColor: new THREE.Color('#d2c2f0'),
      tipColor: new THREE.Color('#ffffff'),
      seed: 800 + i,
    });
    banner.rotateX(0.42);
    banner.translate(0, 0, 0.012);
    banner.rotateY(angle);
    banner.translate(cx, ty, 0.01);
    petalParts.push({ geo: banner, color: new THREE.Color('#ffffff'), maxHeight: maxH });

    // Forward keel/wing petal
    const keel = createSculptedPetal({
      length: 0.028 * scale,
      width: 0.018 * scale,
      cupDepth: -0.006 * scale,
      baseColor: new THREE.Color('#ffffff'),
      tipColor: new THREE.Color('#e2daf6'),
      seed: 850 + i,
    });
    keel.rotateX(1.35);
    keel.translate(0, 0, 0.014);
    keel.rotateY(angle);
    keel.translate(cx, ty - 0.004, 0.01);
    petalParts.push({ geo: keel, color: new THREE.Color('#ffffff'), maxHeight: maxH });
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: null,
    height: maxH,
  };
}

// ============================================================================
// 9. CORNFLOWER (Centaurea cyanus) — Fringed Trumpet Ray Florets
// ============================================================================
export function buildCornflowerSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const stemH = 0.54;

  const mainStem = createTaperedStem(
    [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.02, 0.27, 0.01), new THREE.Vector3(0.04, stemH, 0.015)],
    0.0055,
    0.0032,
    8,
    5,
  );
  const sideStem = createTaperedStem(
    [new THREE.Vector3(0.018, 0.24, 0.008), new THREE.Vector3(-0.045, 0.37, -0.02), new THREE.Vector3(-0.065, 0.45, -0.03)],
    0.0038,
    0.0024,
    6,
    4,
  );
  foliageParts.push(
    { geo: mainStem, color: new THREE.Color('#56734e'), maxHeight: stemH },
    { geo: sideStem, color: new THREE.Color('#56734e'), maxHeight: stemH },
  );

  // Narrow silvery-green lance leaves
  for (let l = 0; l < 4; l++) {
    const lf = createBotanicalLeaf(0.11, 0.014, 0.012, 0, false);
    lf.rotateX(0.72);
    lf.rotateY(l * 1.9);
    lf.translate(0.01, 0.08 + l * 0.08, 0);
    foliageParts.push({ geo: lf, color: new THREE.Color('#56734e'), maxHeight: stemH });
  }

  const heads: ReadonlyArray<readonly [number, number, number, number]> = [
    [0.04, stemH, 0.015, 1.0],
    [-0.065, 0.45, -0.03, 0.8],
  ];

  for (const [hx, hy, hz, sc] of heads) {
    // Involucre cup
    const cup = new THREE.CylinderGeometry(0.014 * sc, 0.008 * sc, 0.022 * sc, 10);
    cup.translate(hx, hy - 0.006, hz);
    foliageParts.push({ geo: cup, color: new THREE.Color('#4d6442'), maxHeight: stemH + 0.04 });

    // Inner violet-blue florets
    const inner = new THREE.SphereGeometry(0.013 * sc, 8, 6);
    inner.scale(1, 0.7, 1);
    inner.translate(hx, hy + 0.008, hz);
    discParts.push({ geo: inner, color: new THREE.Color('#2d3e8f'), maxHeight: stemH + 0.04 });

    // 14 deeply fringed ragged cornflower ray florets
    for (let p = 0; p < 14; p++) {
      const pet = createSculptedPetal({
        length: 0.036 * sc,
        width: 0.019 * sc,
        cupDepth: 0.004 * sc,
        fringeCount: 3,
        baseColor: new THREE.Color('#4863c9'),
        tipColor: new THREE.Color('#ffffff'),
        seed: 900 + p,
      });
      pet.rotateX(1.06 + (p % 2) * 0.16);
      pet.translate(0, 0, 0.01 * sc);
      pet.rotateY((p / 14) * Math.PI * 2);
      pet.translate(hx, hy + 0.006, hz);
      petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: stemH + 0.04 });
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, stemH + 0.04),
    foliage: mergeSpeciesParts(foliageParts, stemH + 0.04),
    disc: mergeSpeciesParts(discParts, stemH + 0.04),
    height: stemH + 0.04,
  };
}

// ============================================================================
// 10. FORGET-ME-NOT (Myosotis sylvatica) — Delicate Sky-Blue Clusters
// ============================================================================
export function buildForgetMeNotSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const maxH = 0.28;

  // Basal oval foliage cluster
  for (let l = 0; l < 5; l++) {
    const lf = createBotanicalLeaf(0.085, 0.026, 0.014, 0, false);
    lf.rotateX(1.05);
    lf.rotateY((l / 5) * Math.PI * 2);
    lf.translate(0, 0.015, 0);
    foliageParts.push({ geo: lf, color: new THREE.Color('#3e682a'), maxHeight: maxH });
  }

  // Forking delicate cymes
  const sprigs: ReadonlyArray<readonly [number, number, number]> = [
    [0, 0.24, 0],
    [0.045, 0.22, 0.03],
    [-0.04, 0.21, -0.025],
    [0.02, 0.19, -0.045],
  ];

  for (let s = 0; s < sprigs.length; s++) {
    const [tx, ty, tz] = sprigs[s];
    const st = createTaperedStem(
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(tx * 0.5, ty * 0.5, tz * 0.5), new THREE.Vector3(tx, ty, tz)],
      0.0032,
      0.0018,
      5,
      4,
    );
    foliageParts.push({ geo: st, color: new THREE.Color('#477032'), maxHeight: maxH });

    // 3 tiny 5-lobed sky-blue blooms per sprig
    for (let b = 0; b < 3; b++) {
      const bx = tx + (b - 1) * 0.018;
      const by = ty + (b === 1 ? 0.014 : 0);
      const bz = tz + (b % 2 === 0 ? 0.014 : -0.01);

      const eye = new THREE.SphereGeometry(0.0038, 6, 5);
      eye.translate(bx, by + 0.002, bz);
      discParts.push({ geo: eye, color: new THREE.Color('#ffe04d'), maxHeight: maxH });

      for (let p = 0; p < 5; p++) {
        const pet = createSculptedPetal({
          length: 0.011,
          width: 0.01,
          cupDepth: 0.0015,
          baseColor: new THREE.Color('#fef7c8'),
          tipColor: new THREE.Color('#ffffff'),
          seed: 1000 + s * 15 + b * 5 + p,
        });
        pet.rotateX(1.38);
        pet.rotateY((p / 5) * Math.PI * 2);
        pet.translate(bx, by, bz);
        petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: maxH });
      }
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: mergeSpeciesParts(discParts, maxH),
    height: maxH,
  };
}

// ============================================================================
// 11. ALPINE ASTER (Aster alpinus)
// ============================================================================
export function buildAlpineAsterSpecies(): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const stemH = 0.34;
  const bend = 0.025;

  const stem = createTaperedStem(
    [new THREE.Vector3(0, 0, 0), new THREE.Vector3(bend * 0.4, stemH * 0.5, 0.01), new THREE.Vector3(bend, stemH, 0)],
    0.0052,
    0.0034,
    6,
    5,
  );
  foliageParts.push({ geo: stem, color: new THREE.Color('#42682f'), maxHeight: stemH });

  for (let l = 0; l < 4; l++) {
    const lf = createBotanicalLeaf(0.095, 0.024, 0.018, 0, false);
    lf.rotateX(1.04);
    lf.rotateY((l / 4) * Math.PI * 2 + 0.3);
    lf.translate(0, 0.02 + l * 0.012, 0);
    foliageParts.push({ geo: lf, color: new THREE.Color('#3b6229'), maxHeight: stemH });
  }

  // Rounded green involucre cup + convex golden floret dome
  const cup = new THREE.SphereGeometry(0.018, 10, 5, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5);
  cup.scale(1, 0.52, 1);
  cup.translate(bend, stemH + 0.002, 0);
  foliageParts.push({ geo: cup, color: new THREE.Color('#486e32'), maxHeight: stemH + 0.04 });

  const disc = new THREE.SphereGeometry(0.0185, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
  disc.scale(1, 0.48, 1);
  disc.translate(bend, stemH + 0.003, 0);
  discParts.push({ geo: disc, color: new THREE.Color('#eaac2b'), maxHeight: stemH + 0.04 });

  // 28 relaxed irregular starry ray florets
  const rng = mulberry32(1102);
  for (let p = 0; p < 28; p++) {
    const ring = p % 2;
    const pet = createSculptedPetal({
      length: 0.056 + (rng() - 0.5) * 0.011,
      width: 0.0122 + (rng() - 0.5) * 0.0022,
      cupDepth: 0.002,
      reflexTip: -0.004 - ring * 0.004,
      baseColor: new THREE.Color('#cfbbf6'),
      tipColor: new THREE.Color('#ffffff'),
      seed: 1100 + p,
    });
    pet.rotateX(Math.PI * 0.5 + 0.04 + ring * 0.06 + (rng() - 0.5) * 0.07);
    pet.translate(0, 0, 0.014);
    pet.rotateY((p / 28) * Math.PI * 2 + (rng() - 0.5) * 0.08);
    pet.translate(bend, stemH + 0.003 + ring * 0.0015, 0);
    petalParts.push({ geo: pet, color: new THREE.Color('#ffffff'), maxHeight: stemH + 0.04 });
  }

  return {
    petals: mergeSpeciesParts(petalParts, stemH + 0.04),
    foliage: mergeSpeciesParts(foliageParts, stemH + 0.04),
    disc: mergeSpeciesParts(discParts, stemH + 0.04),
    height: stemH + 0.04,
  };
}

// ============================================================================
// 12. TEXTURED GRASS TUFT + FEATHERY GRASS SEED PLUME
// ============================================================================
export function buildDetailedGrassTuft(): THREE.BufferGeometry {
  const parts: MeshPart[] = [];
  const rng = mulberry32(4419);
  const bladeCount = 6;

  for (let b = 0; b < bladeCount; b++) {
    const h = 0.22 + rng() * 0.36;
    const w = 0.013 + rng() * 0.008;
    const blade = new THREE.PlaneGeometry(w, h, 1, 4);
    blade.translate(0, h / 2, 0);

    const pos = blade.attributes.position;
    const lean = 0.045 + rng() * 0.14;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const t = clamp(y / h, 0, 1);
      const widthScale = 1.0 - Math.pow(t, 1.25) * 0.96;
      const arch = Math.pow(t, 1.95) * lean;
      pos.setXYZ(i, x * widthScale, y * (1 - 0.09 * t * t), arch);
    }
    blade.rotateY((b / bladeCount) * Math.PI * 2 + (rng() - 0.5) * 0.85);
    blade.translate((rng() - 0.5) * 0.14, 0, (rng() - 0.5) * 0.14);
    blade.computeVertexNormals();

    // Natural varied olive, meadow emerald, and occasional warm straw tones
    const isDryBlade = rng() < 0.14;
    parts.push({
      geo: blade,
      color: isDryBlade
        ? new THREE.Color().setHSL(0.12 + rng() * 0.03, 0.36, 0.44 + rng() * 0.1)
        : new THREE.Color().setHSL(0.23 + (rng() - 0.5) * 0.045, 0.4 + rng() * 0.1, 0.36 + rng() * 0.12),
      maxHeight: 0.6,
    });
  }

  return mergeSpeciesParts(parts, 0.6);
}

export function buildGrassSeedPlume(): BotanicalSpeciesGeometry {
  const plumeParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const maxH = 0.74;

  const culm = createTaperedStem(
    [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.03, 0.38, 0.01), new THREE.Vector3(0.08, maxH, 0.02)],
    0.0035,
    0.0014,
    8,
    4,
  );
  foliageParts.push({ geo: culm, color: new THREE.Color('#6b7a42'), maxHeight: maxH });

  // 2 basal blades
  for (let b = 0; b < 2; b++) {
    const lf = createBotanicalLeaf(0.32, 0.016, 0.08, 0, false);
    lf.rotateX(0.45);
    lf.rotateY(b * 2.4 + 0.5);
    foliageParts.push({ geo: lf, color: new THREE.Color('#4a6b31'), maxHeight: maxH });
  }

  // Feathery golden spikelet panicle at top
  for (let i = 0; i < 14; i++) {
    const frac = i / 13;
    const py = 0.54 + frac * 0.19;
    const px = 0.08 * (py / maxH);
    const spk = createSculptedPetal({
      length: 0.024 * (1 - frac * 0.4),
      width: 0.008,
      cupDepth: 0.002,
      baseColor: new THREE.Color('#b6a874'),
      tipColor: new THREE.Color('#f4e8c4'),
      seed: 1200 + i,
    });
    spk.rotateX(0.35);
    spk.rotateY(i * 2.4);
    spk.translate(px, py, 0.02 * (py / maxH));
    plumeParts.push({ geo: spk, color: new THREE.Color('#ffffff'), maxHeight: maxH });
  }

  return {
    petals: mergeSpeciesParts(plumeParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: null,
    height: maxH,
  };
}
