import * as THREE from 'three';
import { clamp, mulberry32 } from './noise';
import { mergeSpeciesParts, type BotanicalSpeciesGeometry, type MeshPart } from './botanicalModels';

export type FlowerLodSpeciesId =
  | 'rose_full'
  | 'rose_half'
  | 'rose_bud'
  | 'wild_rose'
  | 'daisy'
  | 'aster'
  | 'poppy'
  | 'buttercup'
  | 'cornflower'
  | 'lavender'
  | 'bluebell'
  | 'lupine'
  | 'seed_plume'
  | 'forget_me_not';

function blendUpwardNormals(geo: THREE.BufferGeometry, biasY = 0.24): void {
  const nAttr = geo.attributes.normal;
  const tmpN = new THREE.Vector3();
  for (let i = 0; i < nAttr.count; i++) {
    tmpN.set(nAttr.getX(i), nAttr.getY(i) + biasY, nAttr.getZ(i) + 0.14).normalize();
    nAttr.setXYZ(i, tmpN.x, tmpN.y, tmpN.z);
  }
  nAttr.needsUpdate = true;
}

function addTaperedSegment(
  parts: MeshPart[],
  points: THREE.Vector3[],
  rBottom: number,
  rTop: number,
  color: THREE.Color,
  maxH: number,
): void {
  if (points.length < 2) return;
  const curve = new THREE.CatmullRomCurve3(points);
  const segs = Math.max(2, points.length);
  const geo = new THREE.TubeGeometry(curve, segs, 1, 3, false);
  const pos = geo.attributes.position;
  const vertsPerRing = 4;
  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const c = curve.getPointAt(t);
    const rad = rBottom + (rTop - rBottom) * t;
    for (let r = 0; r < vertsPerRing; r++) {
      const idx = s * vertsPerRing + r;
      if (idx >= pos.count) break;
      pos.setXYZ(
        idx,
        c.x + (pos.getX(idx) - c.x) * rad,
        c.y + (pos.getY(idx) - c.y) * rad,
        c.z + (pos.getZ(idx) - c.z) * rad,
      );
    }
  }
  geo.computeVertexNormals();
  parts.push({ geo, color, maxHeight: maxH });
}

function addLodLeaf(
  parts: MeshPart[],
  origin: THREE.Vector3,
  yaw: number,
  pitch: number,
  len: number,
  wid: number,
  color: THREE.Color,
  maxH: number,
): void {
  const leaf = new THREE.PlaneGeometry(wid, len, 1, 2);
  leaf.translate(0, len * 0.5, 0);
  const pos = leaf.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = clamp(pos.getY(i) / len, 0, 1);
    const taper = Math.sin(Math.pow(t, 0.72) * Math.PI);
    pos.setX(i, pos.getX(i) * taper);
    pos.setZ(i, -t * t * len * 0.16);
  }
  leaf.computeVertexNormals();
  leaf.rotateX(pitch);
  leaf.rotateY(yaw);
  leaf.translate(origin.x, origin.y, origin.z);
  parts.push({ geo: leaf, color, maxHeight: maxH });
}

function makeSimpleCupPetal(
  petW: number,
  petH: number,
  cupDepth: number,
  baseCol: THREE.Color,
  tipCol: THREE.Color,
  subdivW = 1,
  subdivL = 2,
): THREE.BufferGeometry {
  const pet = new THREE.PlaneGeometry(petW, petH, subdivW, subdivL);
  pet.translate(0, petH * 0.5, 0);
  const pp = pet.attributes.position;
  const cols = new Float32Array(pp.count * 3);
  const tmpC = new THREE.Color();
  for (let v = 0; v < pp.count; v++) {
    const rawX = pp.getX(v);
    const u = rawX / (petW * 0.5 + 1e-5);
    const t = clamp(pp.getY(v) / petH, 0, 1);
    const tipRound = Math.sqrt(Math.max(0.2, 1 - Math.pow(Math.max(0, t - 0.58) / 0.42, 2.0) * 0.62));
    const profile = (0.34 + 0.74 * Math.pow(Math.min(1, t / 0.65), 0.55)) * tipRound;
    pp.setX(v, rawX * profile);
    pp.setZ(v, (1 - u * u) * Math.sin(t * Math.PI) * cupDepth - Math.pow(t, 1.75) * cupDepth * 0.65);
    tmpC.lerpColors(baseCol, tipCol, Math.pow(t, 0.75));
    cols[v * 3] = tmpC.r;
    cols[v * 3 + 1] = tmpC.g;
    cols[v * 3 + 2] = tmpC.b;
  }
  pet.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  pet.computeVertexNormals();
  blendUpwardNormals(pet, 0.22);
  return pet;
}

function makeWhorledSpire(
  rad: number,
  height: number,
  whorls: number,
  baseCol: THREE.Color,
  tipCol: THREE.Color,
): THREE.BufferGeometry {
  // Airy separated mini-floret whorls along the stalk so mid/far spires let sunlight
  // and green stems breathe through (matches LOD0 openness without solid purple cones).
  const rng = mulberry32(Math.round(height * 1000) + whorls * 31);
  const parts: THREE.BufferGeometry[] = [];
  const tmpC = new THREE.Color();

  for (let w = 0; w < whorls; w++) {
    const frac = whorls > 1 ? w / (whorls - 1) : 0.5;
    const wy = frac * height * 0.88;
    const wRad = rad * (1.0 - frac * 0.52);
    const tierW = wRad * 1.45;
    const tierH = (height / Math.max(2, whorls)) * 0.72;
    tmpC.lerpColors(baseCol, tipCol, 0.15 + frac * 0.85);

    for (let p = 0; p < 2; p++) {
      const card = new THREE.PlaneGeometry(tierW, tierH, 1, 1);
      const cp = card.attributes.position;
      const cols = new Float32Array(cp.count * 3);
      for (let v = 0; v < cp.count; v++) {
        const yUp = cp.getY(v) > 0;
        if (yUp) cp.setX(v, cp.getX(v) * 0.62);
        const shade = yUp ? 1.0 : 0.72;
        cols[v * 3] = tmpC.r * shade;
        cols[v * 3 + 1] = tmpC.g * shade;
        cols[v * 3 + 2] = tmpC.b * shade;
      }
      card.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      card.computeVertexNormals();
      blendUpwardNormals(card, 0.25);
      card.rotateY((p * Math.PI) / 2 + w * 0.75 + (rng() - 0.5) * 0.25);
      card.translate(0, wy + tierH * 0.5, 0);
      parts.push(card);
    }
  }

  const nonIdx = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const totalV = nonIdx.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(totalV * 3);
  const nor = new Float32Array(totalV * 3);
  const uv = new Float32Array(totalV * 2);
  const col = new Float32Array(totalV * 3);

  let off = 0;
  for (const g of nonIdx) {
    const gp = g.attributes.position;
    pos.set(gp.array as Float32Array, off * 3);
    nor.set(g.attributes.normal.array as Float32Array, off * 3);
    uv.set(g.attributes.uv.array as Float32Array, off * 2);
    col.set(g.attributes.color.array as Float32Array, off * 3);
    off += gp.count;
    g.dispose();
  }
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] !== nonIdx[i]) parts[i].dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

/**
 * Generates matched LOD1 (~16 tris) grass tuft preserving LOD0's full height,
 * XZ cluster spread, arch curve, and 14% warm straw blade mix.
 */
export function buildGrassLod1(): THREE.BufferGeometry {
  const parts: MeshPart[] = [];
  const rng = mulberry32(4419); // Same color/distribution rhythm as LOD0
  const bladeCount = 4;
  for (let b = 0; b < bladeCount; b++) {
    const h = 0.24 + rng() * 0.28;
    const w = 0.015 + rng() * 0.008;
    const blade = new THREE.PlaneGeometry(w, h, 1, 2);
    blade.translate(0, h / 2, 0);
    const pos = blade.attributes.position;
    const lean = 0.045 + rng() * 0.12;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const t = clamp(y / h, 0, 1);
      pos.setX(i, pos.getX(i) * (1 - Math.pow(t, 1.25) * 0.94));
      pos.setY(i, y * (1 - 0.08 * t * t));
      pos.setZ(i, Math.pow(t, 1.9) * lean);
    }
    blade.rotateY((b / bladeCount) * Math.PI * 2 + (rng() - 0.5) * 0.75);
    blade.translate((rng() - 0.5) * 0.11, 0, (rng() - 0.5) * 0.11);
    blade.computeVertexNormals();
    const isDryBlade = rng() < 0.14;
    parts.push({
      geo: blade,
      color: isDryBlade
        ? new THREE.Color().setHSL(0.12 + rng() * 0.03, 0.36, 0.44 + rng() * 0.1)
        : new THREE.Color().setHSL(0.23 + (rng() - 0.5) * 0.045, 0.4, 0.36 + rng() * 0.12),
      maxHeight: 0.6,
    });
  }
  return mergeSpeciesParts(parts, 0.6);
}

/**
 * Generates full-height (~0.22..0.48 m) LOD2 grass tuft with matching maxHeight=0.6
 * and straw mix so grass height & wind motion never collapse across LOD transitions.
 */
export function buildGrassLod2(): THREE.BufferGeometry {
  const parts: MeshPart[] = [];
  const rng = mulberry32(4421);
  for (let b = 0; b < 5; b++) {
    const h = 0.22 + rng() * 0.24;
    const halfW = 0.015 + rng() * 0.008;
    const lean = 0.04 + rng() * 0.095;

    const geo = new THREE.BufferGeometry();
    const verts = new Float32Array([-halfW, 0, 0, halfW, 0, 0, 0, h, lean]);
    geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0.5, 1]), 2));
    geo.computeVertexNormals();
    geo.rotateY((b / 5) * Math.PI * 2 + (rng() - 0.5) * 0.55);
    geo.translate((rng() - 0.5) * 0.09, 0, (rng() - 0.5) * 0.09);

    const isDryBlade = rng() < 0.14;
    parts.push({
      geo,
      color: isDryBlade
        ? new THREE.Color().setHSL(0.12 + rng() * 0.03, 0.36, 0.44 + rng() * 0.1)
        : new THREE.Color().setHSL(0.23 + (rng() - 0.5) * 0.045, 0.4, 0.36 + rng() * 0.12),
      maxHeight: 0.6,
    });
  }
  return mergeSpeciesParts(parts, 0.6);
}

/**
 * Generates faithful per-species LOD1 geometry preserving exact LOD0 blossom centers,
 * multi-stem branching, foliage presence, wind maxHeight, and un-tinted disc centers.
 */
export function buildFlowerLod1(species: FlowerLodSpeciesId): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const white = new THREE.Color('#ffffff');

  let maxH = 0.6;

  if (species === 'rose_full' || species === 'rose_half' || species === 'rose_bud') {
    const stemH = species === 'rose_full' ? 0.62 : species === 'rose_half' ? 0.56 : 0.48;
    const bendX = species === 'rose_full' ? 0.04 : species === 'rose_half' ? -0.03 : 0.025;
    maxH = stemH + 0.1;
    const stemCol = new THREE.Color('#3b5a28');

    addTaperedSegment(
      foliageParts,
      [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(bendX * 0.35, stemH * 0.45, 0.01),
        new THREE.Vector3(bendX, stemH, 0),
      ],
      0.0085,
      0.005,
      stemCol,
      stemH,
    );
    addLodLeaf(foliageParts, new THREE.Vector3(bendX * 0.32, stemH * 0.34, 0), 0.5, 1.05, 0.08, 0.042, new THREE.Color('#395f27'), stemH);
    addLodLeaf(foliageParts, new THREE.Vector3(bendX * 0.65, stemH * 0.6, 0), -2.4, 1.0, 0.072, 0.038, new THREE.Color('#395f27'), stemH);

    const outerBase = new THREE.Color('#6f5055');
    const outerTip = new THREE.Color('#fbf7f2');

    if (species === 'rose_bud') {
      const sepalCol = new THREE.Color('#3b5d27');
      for (let s = 0; s < 3; s++) {
        addLodLeaf(foliageParts, new THREE.Vector3(bendX, stemH + 0.01, 0), (s / 3) * Math.PI * 2, 0.35, 0.03, 0.012, sepalCol, maxH);
      }
      for (let p = 0; p < 4; p++) {
        const pet = makeSimpleCupPetal(0.034, 0.044, 0.014, outerBase, outerTip, 1, 2);
        pet.rotateX(0.18);
        pet.translate(0, 0, 0.006);
        pet.rotateY((p / 4) * Math.PI * 2 + 0.3);
        pet.translate(bendX, stemH + 0.014, 0);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
    } else {
      const rad = species === 'rose_full' ? 0.068 : 0.046;
      const outerTilt = species === 'rose_full' ? 0.72 : 0.44;
      const rng = mulberry32(species === 'rose_full' ? 7103 : 7104);
      for (let p = 0; p < 5; p++) {
        const pet = makeSimpleCupPetal(rad * 1.15, rad * 1.25, rad * 0.28, outerBase, outerTip, 2, 2);
        pet.rotateX(outerTilt + (p % 2) * 0.1 + (rng() - 0.5) * 0.08);
        pet.translate(0, 0, rad * 0.16);
        pet.rotateY((p / 5) * Math.PI * 2 + 0.25);
        pet.translate(bendX, stemH + 0.014, 0);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
      for (let p = 0; p < 3; p++) {
        const inner = makeSimpleCupPetal(rad * 0.78, rad * 0.96, rad * 0.2, new THREE.Color('#5f4045'), outerTip, 1, 2);
        inner.rotateX(species === 'rose_full' ? 0.3 : 0.2);
        inner.translate(0, 0, rad * 0.07);
        inner.rotateY((p / 3) * Math.PI * 2 + 0.62);
        inner.translate(bendX, stemH + 0.018, 0);
        petalParts.push({ geo: inner, color: white, maxHeight: maxH });
      }
      if (species === 'rose_full') {
        const disc = new THREE.SphereGeometry(0.012, 6, 4, 0, Math.PI * 2, 0, Math.PI * 0.56);
        disc.scale(1, 0.5, 1);
        disc.translate(bendX, stemH + 0.025, 0);
        discParts.push({ geo: disc, color: new THREE.Color('#d8a02a'), maxHeight: maxH });
      }
    }
  } else if (species === 'wild_rose') {
    const stemH = 0.58;
    maxH = stemH + 0.06;
    const stemCol = new THREE.Color('#42612b');
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.07, 0.31, 0.01), new THREE.Vector3(0.14, stemH, 0.01)],
      0.0075,
      0.004,
      stemCol,
      stemH,
    );
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0.06, 0.31, 0.01), new THREE.Vector3(-0.03, 0.41, 0.045), new THREE.Vector3(-0.09, 0.49, 0.07)],
      0.005,
      0.003,
      stemCol,
      stemH,
    );
    addLodLeaf(foliageParts, new THREE.Vector3(0.04, 0.2, 0.01), 0.7, 1.0, 0.085, 0.04, new THREE.Color('#395f27'), stemH);
    addLodLeaf(foliageParts, new THREE.Vector3(0.08, 0.38, -0.01), -1.8, 1.0, 0.075, 0.035, new THREE.Color('#395f27'), stemH);

    const heads: ReadonlyArray<readonly [number, number, number, number]> = [
      [0.14, stemH, 0.01, 1.0],
      [-0.09, 0.49, 0.07, 0.84],
    ];
    for (const [hx, hy, hz, sc] of heads) {
      for (let p = 0; p < 5; p++) {
        const pet = makeSimpleCupPetal(0.048 * sc, 0.052 * sc, 0.012 * sc, new THREE.Color('#e2b1a4'), new THREE.Color('#fffaf6'), 1, 2);
        pet.rotateX(1.06 + (p % 2) * 0.12);
        pet.rotateY((p / 5) * Math.PI * 2 + 0.15);
        pet.translate(hx, hy + 0.005, hz);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
      const center = new THREE.SphereGeometry(0.013 * sc, 6, 4, 0, Math.PI * 2, 0, Math.PI * 0.56);
      center.scale(1, 0.48, 1);
      center.translate(hx, hy + 0.011, hz);
      discParts.push({ geo: center, color: new THREE.Color('#ebb12c'), maxHeight: maxH });
    }
  } else if (species === 'daisy' || species === 'aster') {
    const isDaisy = species === 'daisy';
    const stemH = isDaisy ? 0.48 : 0.34;
    const bend = isDaisy ? 0.032 : 0.025;
    maxH = isDaisy ? stemH + 0.05 : stemH + 0.04;
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(bend * 0.4, stemH * 0.45, 0.008), new THREE.Vector3(bend, stemH, 0)],
      isDaisy ? 0.0068 : 0.005,
      isDaisy ? 0.0042 : 0.0032,
      new THREE.Color(isDaisy ? '#3b6425' : '#42682f'),
      stemH,
    );
    addLodLeaf(foliageParts, new THREE.Vector3(bend * 0.2, 0.06, 0), 0.3, 1.0, 0.088, 0.022, new THREE.Color('#345921'), stemH);
    addLodLeaf(foliageParts, new THREE.Vector3(bend * 0.55, stemH * 0.42, 0), 2.5, 1.0, 0.072, 0.02, new THREE.Color('#345921'), stemH);

    const discR = isDaisy ? 0.021 : 0.0185;
    const disc = new THREE.SphereGeometry(discR, 7, 4, 0, Math.PI * 2, 0, Math.PI * 0.56);
    disc.scale(1, 0.48, 1);
    disc.translate(bend, stemH + 0.003, 0);
    discParts.push({ geo: disc, color: new THREE.Color(isDaisy ? '#dda322' : '#eaac2b'), maxHeight: maxH });

    const baseCol = new THREE.Color(isDaisy ? '#d8cfb4' : '#cfbbf6');
    const tipCol = new THREE.Color(isDaisy ? '#f1ede1' : '#ffffff');
    const rayCount = 10;
    const rayL = isDaisy ? 0.066 : 0.055;
    const rayW = isDaisy ? 0.024 : 0.019;
    const rng = mulberry32(isDaisy ? 771 : 1102);
    for (let p = 0; p < rayCount; p++) {
      const pet = makeSimpleCupPetal(rayW, rayL, 0.002, baseCol, tipCol, 1, 2);
      pet.rotateX(Math.PI * 0.5 + 0.05 + (p % 2) * 0.06);
      pet.translate(0, 0, isDaisy ? 0.015 : 0.013);
      pet.rotateY((p / rayCount) * Math.PI * 2 + (rng() - 0.5) * 0.1);
      pet.translate(bend, stemH + 0.003 + (p % 2) * 0.0015, 0);
      petalParts.push({ geo: pet, color: white, maxHeight: maxH });
    }
  } else if (species === 'poppy') {
    const stemH = 0.58;
    const bend = 0.055;
    maxH = stemH + 0.08;
    const stemCol = new THREE.Color('#44642e');
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(bend * 0.3, stemH * 0.45, 0.01), new THREE.Vector3(bend, stemH, 0)],
      0.0072,
      0.004,
      stemCol,
      stemH,
    );
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0.01, 0.16, 0), new THREE.Vector3(-0.06, 0.36, 0.04), new THREE.Vector3(-0.088, 0.385, 0.06)],
      0.0042,
      0.0028,
      stemCol,
      stemH,
    );
    const budHead = new THREE.SphereGeometry(0.013, 5, 4);
    budHead.scale(0.85, 1.35, 0.85);
    budHead.rotateZ(0.85);
    budHead.translate(-0.092, 0.376, 0.062);
    foliageParts.push({ geo: budHead, color: new THREE.Color('#4f6f34'), maxHeight: stemH });

    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.03, 0), 0.5, 1.06, 0.11, 0.032, new THREE.Color('#395826'), stemH);
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.04, 0), 2.6, 1.06, 0.1, 0.03, new THREE.Color('#395826'), stemH);

    const cap = new THREE.CylinderGeometry(0.013, 0.009, 0.02, 6);
    cap.translate(bend, stemH + 0.014, 0);
    discParts.push({ geo: cap, color: new THREE.Color('#2d211d'), maxHeight: maxH });

    const baseCol = new THREE.Color('#1b090b');
    const tipCol = new THREE.Color('#f4edea');
    for (let p = 0; p < 4; p++) {
      const isInner = p % 2 === 1;
      const pet = makeSimpleCupPetal(isInner ? 0.082 : 0.088, isInner ? 0.076 : 0.082, 0.022, baseCol, tipCol, 2, 2);
      pet.rotateX(isInner ? 0.68 : 0.9);
      pet.translate(0, 0, isInner ? 0.004 : 0.007);
      pet.rotateY((p / 4) * Math.PI * 2 + (isInner ? 0.16 : -0.1));
      pet.translate(bend, stemH + (isInner ? 0.003 : 0.001), 0);
      petalParts.push({ geo: pet, color: white, maxHeight: maxH });
    }
  } else if (species === 'buttercup') {
    maxH = 0.44;
    const stemCol = new THREE.Color('#3b6525');
    const branches: ReadonlyArray<readonly [THREE.Vector3[], number]> = [
      [[new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.018, 0.2, 0.01), new THREE.Vector3(0.04, 0.42, 0.015)], 1.0],
      [[new THREE.Vector3(0.014, 0.16, 0.008), new THREE.Vector3(-0.045, 0.28, -0.02), new THREE.Vector3(-0.068, 0.36, -0.035)], 0.86],
      [[new THREE.Vector3(0.022, 0.22, 0.01), new THREE.Vector3(0.075, 0.3, 0.04), new THREE.Vector3(0.095, 0.35, 0.055)], 0.78],
    ];
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.03, 0), 0.2, 1.05, 0.1, 0.065, new THREE.Color('#325b1f'), maxH);
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.04, 0), 2.3, 1.05, 0.095, 0.06, new THREE.Color('#325b1f'), maxH);

    for (const [pts, sc] of branches) {
      addTaperedSegment(foliageParts, pts, 0.0044 * sc, 0.0024, stemCol, maxH);
      const tip = pts[pts.length - 1];
      const center = new THREE.SphereGeometry(0.009 * sc, 5, 4);
      center.translate(tip.x, tip.y + 0.004, tip.z);
      discParts.push({ geo: center, color: new THREE.Color('#d29b24'), maxHeight: maxH });

      for (let p = 0; p < 5; p++) {
        const pet = makeSimpleCupPetal(0.025 * sc, 0.029 * sc, 0.008 * sc, new THREE.Color('#e0a010'), white, 1, 2);
        pet.rotateX(0.92);
        pet.rotateY((p / 5) * Math.PI * 2);
        pet.translate(tip.x, tip.y, tip.z);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
    }
  } else if (species === 'cornflower') {
    const stemH = 0.54;
    maxH = stemH + 0.04;
    const stemCol = new THREE.Color('#56734e');
    addTaperedSegment(foliageParts, [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.02, 0.27, 0.01), new THREE.Vector3(0.04, stemH, 0.015)], 0.0052, 0.003, stemCol, stemH);
    addTaperedSegment(foliageParts, [new THREE.Vector3(0.018, 0.24, 0.008), new THREE.Vector3(-0.045, 0.37, -0.02), new THREE.Vector3(-0.065, 0.45, -0.03)], 0.0036, 0.0024, stemCol, stemH);
    addLodLeaf(foliageParts, new THREE.Vector3(0.01, 0.1, 0), 0.2, 0.75, 0.1, 0.014, stemCol, stemH);
    addLodLeaf(foliageParts, new THREE.Vector3(0.01, 0.2, 0), 2.2, 0.75, 0.095, 0.014, stemCol, stemH);

    const heads: ReadonlyArray<readonly [number, number, number, number]> = [
      [0.04, stemH, 0.015, 1.0],
      [-0.065, 0.45, -0.03, 0.8],
    ];
    for (const [hx, hy, hz, sc] of heads) {
      const inner = new THREE.SphereGeometry(0.013 * sc, 6, 4);
      inner.scale(1, 0.7, 1);
      inner.translate(hx, hy + 0.008, hz);
      discParts.push({ geo: inner, color: new THREE.Color('#2d3e8f'), maxHeight: maxH });

      for (let p = 0; p < 7; p++) {
        const pet = makeSimpleCupPetal(0.024 * sc, 0.036 * sc, 0.004 * sc, new THREE.Color('#4863c9'), white, 1, 2);
        pet.rotateX(1.06 + (p % 2) * 0.14);
        pet.translate(0, 0, 0.009 * sc);
        pet.rotateY((p / 7) * Math.PI * 2);
        pet.translate(hx, hy + 0.006, hz);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
    }
  } else if (species === 'lavender') {
    maxH = 0.56;
    const sageCol = new THREE.Color('#6a8262');
    const stalks: ReadonlyArray<readonly [number, number, number, number]> = [
      [0, 0, 0.02, 0.55],
      [0.032, -0.024, 0.045, 0.51],
      [-0.034, 0.028, -0.04, 0.49],
    ];
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.06, 0), 0.3, 0.7, 0.075, 0.014, sageCol, maxH);
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.07, 0), 2.5, 0.7, 0.075, 0.014, sageCol, maxH);

    for (const [ox, oz, tipX, h] of stalks) {
      addTaperedSegment(
        foliageParts,
        [new THREE.Vector3(ox * 0.4, 0, oz * 0.4), new THREE.Vector3(ox * 0.8, h * 0.45, oz * 0.8), new THREE.Vector3(ox + tipX, h * 0.94, oz)],
        0.0045,
        0.0024,
        sageCol,
        maxH,
      );
      const spireH = h * 0.35;
      const baseY = h * 0.62;
      const cx = ox + tipX * 0.82;
      const spire = makeWhorledSpire(0.015, spireH, 4, new THREE.Color('#6a4fa3'), new THREE.Color('#e0d8f2'));
      spire.rotateZ(-tipX * 0.55);
      spire.translate(cx, baseY, oz);
      petalParts.push({ geo: spire, color: white, maxHeight: maxH });
    }
  } else if (species === 'bluebell') {
    maxH = 0.52;
    const strapCol = new THREE.Color('#2f5924');
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.01, 0), 0.5, 0.65, 0.22, 0.024, strapCol, maxH);
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.01, 0), 2.6, 0.65, 0.22, 0.024, strapCol, maxH);

    const scapeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.015, 0.22, 0.01),
      new THREE.Vector3(0.065, 0.42, 0.02),
      new THREE.Vector3(0.145, 0.47, 0.03),
      new THREE.Vector3(0.185, 0.42, 0.035),
    ]);
    addTaperedSegment(foliageParts, scapeCurve.getPoints(4), 0.0058, 0.0026, new THREE.Color('#3b642c'), maxH);

    for (let b = 0; b < 5; b++) {
      const t = 0.48 + (b / 4) * 0.5;
      const pt = scapeCurve.getPointAt(t);
      const bellScale = 1.0 - (b / 4) * 0.3;
      const bell = new THREE.ConeGeometry(0.014 * bellScale, 0.032 * bellScale, 5, 1, true);
      bell.translate(0, -0.016 * bellScale, 0);
      bell.rotateZ(0.28);
      bell.translate(pt.x + 0.014, pt.y - 0.015, pt.z + (b % 2 === 0 ? 0.01 : -0.01));
      petalParts.push({ geo: bell, color: new THREE.Color('#a4b4f6'), maxHeight: maxH });
    }
  } else if (species === 'lupine') {
    maxH = 0.78;
    const stemCol = new THREE.Color('#3e652b');
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.015, 0.35, 0.008), new THREE.Vector3(0.025, 0.74, 0.012)],
      0.01,
      0.0042,
      stemCol,
      maxH,
    );
    const leafCenterA = new THREE.Vector3(0.075, 0.14, 0.05);
    const leafCenterB = new THREE.Vector3(-0.065, 0.22, -0.04);
    for (let k = 0; k < 4; k++) {
      addLodLeaf(foliageParts, leafCenterA, (k / 4) * Math.PI * 2, 1.18, 0.09, 0.024, new THREE.Color('#396128'), maxH);
      addLodLeaf(foliageParts, leafCenterB, (k / 4) * Math.PI * 2 + 0.4, 1.18, 0.085, 0.022, new THREE.Color('#396128'), maxH);
    }

    const spire = makeWhorledSpire(0.024, 0.39, 5, new THREE.Color('#a68ec9'), new THREE.Color('#ded3f2'));
    spire.translate(0.02, 0.36, 0.011);
    petalParts.push({ geo: spire, color: white, maxHeight: maxH });
  } else if (species === 'seed_plume') {
    maxH = 0.74;
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.03, 0.38, 0.01), new THREE.Vector3(0.08, 0.74, 0.02)],
      0.0034,
      0.0014,
      new THREE.Color('#6b7a42'),
      maxH,
    );
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.01, 0), 0.5, 0.48, 0.3, 0.016, new THREE.Color('#4a6b31'), maxH);
    addLodLeaf(foliageParts, new THREE.Vector3(0, 0.01, 0), 2.9, 0.48, 0.28, 0.016, new THREE.Color('#4a6b31'), maxH);

    const plume = makeWhorledSpire(0.012, 0.21, 3, new THREE.Color('#b6a874'), new THREE.Color('#f4e8c4'));
    plume.rotateZ(-0.14);
    plume.translate(0.064, 0.54, 0.017);
    petalParts.push({ geo: plume, color: white, maxHeight: maxH });
  } else {
    // forget_me_not
    maxH = 0.28;
    const leafCol = new THREE.Color('#3e682a');
    for (let l = 0; l < 3; l++) {
      addLodLeaf(foliageParts, new THREE.Vector3(0, 0.015, 0), (l / 3) * Math.PI * 2, 1.05, 0.082, 0.026, leafCol, maxH);
    }
    const sprigs: ReadonlyArray<readonly [number, number, number]> = [
      [0, 0.24, 0],
      [0.045, 0.22, 0.03],
      [-0.04, 0.21, -0.025],
    ];
    for (const [tx, ty, tz] of sprigs) {
      addTaperedSegment(
        foliageParts,
        [new THREE.Vector3(0, 0, 0), new THREE.Vector3(tx * 0.5, ty * 0.5, tz * 0.5), new THREE.Vector3(tx, ty, tz)],
        0.003,
        0.0018,
        new THREE.Color('#477032'),
        maxH,
      );
      const eye = new THREE.SphereGeometry(0.0045, 4, 3);
      eye.translate(tx, ty + 0.004, tz);
      discParts.push({ geo: eye, color: new THREE.Color('#ffe04d'), maxHeight: maxH });

      for (let p = 0; p < 4; p++) {
        const pet = makeSimpleCupPetal(0.018, 0.018, 0.002, new THREE.Color('#fef7c8'), white, 1, 1);
        pet.rotateX(1.36);
        pet.rotateY((p / 4) * Math.PI * 2);
        pet.translate(tx, ty + 0.002, tz);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: discParts.length > 0 ? mergeSpeciesParts(discParts, maxH) : null,
    height: maxH,
  };
}

/**
 * Far-distance LOD2 blossom preserving stem foliage, exact height/head position,
 * and species morphology (vertical spires stay spires, arches stay arches).
 */
export function buildFlowerLod2(species: FlowerLodSpeciesId): BotanicalSpeciesGeometry {
  const petalParts: MeshPart[] = [];
  const foliageParts: MeshPart[] = [];
  const discParts: MeshPart[] = [];
  const white = new THREE.Color('#ffffff');

  let maxH = 0.6;
  const green = new THREE.Color('#395c25');

  if (species === 'lavender') {
    maxH = 0.56;
    const sage = new THREE.Color('#6a8262');
    for (const [ox, oz, tipX, h] of [[0, 0, 0.02, 0.55], [0.03, -0.02, 0.04, 0.5]] as const) {
      addTaperedSegment(foliageParts, [new THREE.Vector3(ox * 0.4, 0, oz * 0.4), new THREE.Vector3(ox + tipX, h * 0.85, oz)], 0.004, 0.0024, sage, maxH);
      const spire = makeWhorledSpire(0.014, h * 0.36, 2, new THREE.Color('#6a4fa3'), new THREE.Color('#ddd4ee'));
      spire.translate(ox + tipX * 0.85, h * 0.6, oz);
      petalParts.push({ geo: spire, color: white, maxHeight: maxH });
    }
  } else if (species === 'lupine') {
    maxH = 0.78;
    addTaperedSegment(foliageParts, [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.02, 0.58, 0.01)], 0.009, 0.005, green, maxH);
    const spire = makeWhorledSpire(0.022, 0.38, 3, new THREE.Color('#9a84bd'), new THREE.Color('#d6cbe8'));
    spire.translate(0.02, 0.36, 0.01);
    petalParts.push({ geo: spire, color: white, maxHeight: maxH });
  } else if (species === 'bluebell') {
    maxH = 0.52;
    addTaperedSegment(
      foliageParts,
      [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.065, 0.42, 0.02), new THREE.Vector3(0.18, 0.42, 0.035)],
      0.0055,
      0.003,
      green,
      maxH,
    );
    for (const [bx, by, bz] of [[0.09, 0.43, 0.02], [0.145, 0.46, 0.03], [0.18, 0.41, 0.035]] as const) {
      const bell = new THREE.ConeGeometry(0.017, 0.038, 4, 1, true);
      bell.translate(bx, by - 0.02, bz);
      petalParts.push({ geo: bell, color: new THREE.Color('#a4b4f6'), maxHeight: maxH });
    }
  } else if (species === 'wild_rose' || species === 'cornflower' || species === 'buttercup') {
    const heads: ReadonlyArray<readonly [number, number, number, number]> =
      species === 'wild_rose'
        ? [[0.14, 0.58, 0.01, 0.055], [-0.09, 0.49, 0.07, 0.046]]
        : species === 'cornflower'
          ? [[0.04, 0.54, 0.015, 0.044], [-0.065, 0.45, -0.03, 0.036]]
          : [[0.04, 0.42, 0.015, 0.034], [-0.068, 0.36, -0.035, 0.03], [0.095, 0.35, 0.055, 0.027]];
    maxH = species === 'wild_rose' ? 0.64 : species === 'cornflower' ? 0.58 : 0.44;
    const baseC = new THREE.Color(
      species === 'wild_rose' ? '#e2b1a4' : species === 'cornflower' ? '#2d3e8f' : '#d29b24',
    );
    const tipC = new THREE.Color(species === 'wild_rose' ? '#fffaf6' : '#ffffff');
    const petalCount = species === 'cornflower' ? 6 : 5;
    const rayW = species === 'cornflower' ? 0.52 : 0.92;
    const tilt = species === 'cornflower' ? 1.15 : 1.02;
    for (const [hx, hy, hz, rad] of heads) {
      addTaperedSegment(foliageParts, [new THREE.Vector3(0, 0, 0), new THREE.Vector3(hx, hy, hz)], 0.005, 0.003, green, maxH);
      for (let p = 0; p < petalCount; p++) {
        const pet = makeSimpleCupPetal(rad * rayW, rad * 1.12, rad * 0.22, baseC, tipC, 1, 1);
        pet.rotateX(tilt);
        pet.translate(0, 0, rad * 0.14);
        pet.rotateY((p / petalCount) * Math.PI * 2 + (p % 2) * 0.12);
        pet.translate(hx, hy + 0.006, hz);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
      if (species !== 'buttercup') {
        const center = new THREE.CircleGeometry(rad * 0.28, 5);
        center.rotateX(-Math.PI * 0.5 + 0.2);
        center.translate(hx, hy + 0.011, hz);
        discParts.push({
          geo: center,
          color: new THREE.Color(species === 'wild_rose' ? '#ebb12c' : '#2d3e8f'),
          maxHeight: maxH,
        });
      }
    }
  } else {
    // rose_full, rose_half, daisy, aster, poppy -> individual separated petal silhouettes
    const stemH =
      species === 'rose_full'
        ? 0.62
        : species === 'rose_half'
          ? 0.56
          : species === 'poppy'
            ? 0.58
            : species === 'daisy'
              ? 0.48
              : 0.34;
    const bendX =
      species === 'rose_full'
        ? 0.04
        : species === 'rose_half'
          ? -0.03
          : species === 'poppy'
            ? 0.055
            : species === 'daisy'
              ? 0.032
              : 0.025;
    const rad =
      species === 'rose_full'
        ? 0.068
        : species === 'rose_half'
          ? 0.046
          : species === 'poppy'
            ? 0.072
            : species === 'daisy'
              ? 0.074
              : 0.064;
    maxH = stemH + 0.08;

    addTaperedSegment(foliageParts, [new THREE.Vector3(0, 0, 0), new THREE.Vector3(bendX, stemH, 0)], 0.006, 0.0036, green, stemH);

    const throatCol = new THREE.Color(
      species === 'poppy'
        ? '#240b0d'
        : species === 'daisy'
          ? '#d8cfb4'
          : species === 'aster'
            ? '#cfbbf6'
            : '#6a4b50',
    );
    const tipCol = new THREE.Color('#fbf7f2');

    if (species === 'daisy' || species === 'aster') {
      // 6 distinct slender star ray petals + vivid golden central disc
      for (let p = 0; p < 6; p++) {
        const ray = makeSimpleCupPetal(rad * 0.38, rad * 1.04, rad * 0.04, throatCol, tipCol, 1, 1);
        ray.rotateX(Math.PI * 0.5 + 0.06 + (p % 2) * 0.05);
        ray.translate(0, 0, rad * 0.22);
        ray.rotateY((p / 6) * Math.PI * 2 + 0.2);
        ray.translate(bendX, stemH + 0.005, 0);
        petalParts.push({ geo: ray, color: white, maxHeight: maxH });
      }
      const disc = new THREE.CircleGeometry(rad * 0.3, 6);
      disc.rotateX(-Math.PI * 0.5 + 0.22);
      disc.translate(bendX, stemH + 0.011, 0);
      discParts.push({ geo: disc, color: new THREE.Color(species === 'daisy' ? '#dda322' : '#eaac2b'), maxHeight: maxH });
    } else if (species === 'poppy') {
      // 4 distinct broad silk-cupped petals + dark center blotch
      for (let p = 0; p < 4; p++) {
        const pet = makeSimpleCupPetal(rad * 1.12, rad * 1.08, rad * 0.3, throatCol, tipCol, 1, 1);
        pet.rotateX(0.84 + (p % 2) * 0.12);
        pet.translate(0, 0, rad * 0.07);
        pet.rotateY((p / 4) * Math.PI * 2 + 0.2);
        pet.translate(bendX, stemH + 0.004, 0);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
      const cap = new THREE.CircleGeometry(rad * 0.24, 5);
      cap.rotateX(-Math.PI * 0.5);
      cap.translate(bendX, stemH + 0.014, 0);
      discParts.push({ geo: cap, color: new THREE.Color('#2d211d'), maxHeight: maxH });
    } else {
      // Rose_full / rose_half: 5 distinct overlapping outer cupped petals around an inner heart cup
      for (let p = 0; p < 5; p++) {
        const pet = makeSimpleCupPetal(rad * 1.04, rad * 1.16, rad * 0.26, throatCol, tipCol, 1, 1);
        pet.rotateX(species === 'rose_full' ? 0.72 : 0.44);
        pet.translate(0, 0, rad * 0.16);
        pet.rotateY((p / 5) * Math.PI * 2 + 0.25);
        pet.translate(bendX, stemH + 0.012, 0);
        petalParts.push({ geo: pet, color: white, maxHeight: maxH });
      }
      const heart = makeSimpleCupPetal(rad * 0.68, rad * 0.85, rad * 0.22, new THREE.Color('#5a3d42'), tipCol, 1, 1);
      heart.rotateX(0.22);
      heart.translate(bendX, stemH + 0.018, 0);
      petalParts.push({ geo: heart, color: white, maxHeight: maxH });
    }
  }

  return {
    petals: mergeSpeciesParts(petalParts, maxH),
    foliage: mergeSpeciesParts(foliageParts, maxH),
    disc: discParts.length > 0 ? mergeSpeciesParts(discParts, maxH) : null,
    height: maxH,
  };
}
