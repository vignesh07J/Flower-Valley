import * as THREE from 'three';
import { fbm2, mulberry32, smoothstep } from './noise';

function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for procedural texture.');
  }
  return [canvas, ctx];
}

/**
 * Soft radial exponential glow sprite for stars, sun corona, and sunlit pollen.
 */
export function createSoftGlowTexture(size = 128): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size, size);
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.18, 'rgba(255, 250, 240, 0.82)');
  grad.addColorStop(0.48, 'rgba(255, 242, 220, 0.24)');
  grad.addColorStop(1.0, 'rgba(255, 240, 210, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Volumetric-style organic cloud puff sprite with FBM-modulated cauliflower silhouettes,
 * airy wispy edges, and sculptural self-shadowing (cool shadowed bases -> luminous tops).
 */
export function createCloudPuffTexture(size = 256, seed = 101): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const data = img.data;
  const offset = (seed % 97) * 3.7;

  // Precompute density field so we can derive directional self-shadowing from top-sun gradient
  const densityField = new Float32Array(size * size);
  const wispField = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * 2 - 1;
      const ny = (y / size) * 2 - 1;

      // Multi-lobe organic cumulus silhouette (avoids uniform round circles)
      const lobe1 = Math.hypot(nx * 0.92, ny * 1.18 + 0.08);
      const lobe2 = Math.hypot((nx - 0.36) * 1.25, (ny + 0.14) * 1.38);
      const lobe3 = Math.hypot((nx + 0.34) * 1.28, (ny + 0.08) * 1.42);
      const lobe4 = Math.hypot(nx * 1.35, (ny - 0.18) * 1.25);
      const r = Math.min(lobe1, lobe2, lobe3, lobe4);

      const n1 = fbm2(nx * 2.15 + offset, ny * 2.15 - offset, 5);
      const n2 = fbm2(nx * 5.1 - offset * 0.7, ny * 5.1 + offset * 0.7, 3);
      const wisp = n1 * 0.66 + n2 * 0.34;
      wispField[y * size + x] = wisp;

      const radial = 1 - smoothstep(0.16, 0.94, r + wisp * 0.38);
      const density = Math.pow(Math.max(0, radial), 1.42);
      densityField[y * size + x] = density;
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const density = densityField[i];
      const wisp = wispField[i];

      // Sample density slightly upward toward sun to estimate occlusion/self-shadow
      const sx = Math.max(0, Math.min(size - 1, x - 6));
      const sy = Math.max(0, Math.min(size - 1, y - 14));
      const occ = densityField[sy * size + sx];
      const vertGrad = 1 - y / size; // 1 = top crest, 0 = shaded underside

      // Deep volumetric cumulus value range (0.34 shadowed base -> 1.0 sunlit billow)
      const rim = Math.max(0, 1 - occ * 0.85);
      const lum = Math.min(
        1.0,
        Math.max(0.32, 0.36 + vertGrad * 0.42 + rim * 0.24 + (wisp - 0.5) * 0.16),
      );
      const val = Math.round(lum * 255);
      const idx = i * 4;
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = Math.min(255, Math.round(density * 255));
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Computes a tangent-space normal map from a scalar height buffer.
 */
function heightBufferToNormalTexture(
  height: Float32Array,
  size: number,
  strength: number,
  repeat: number,
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hD = sample(x, y - 1);
      const hU = sample(x, y + 1);

      let dx = (hL - hR) * strength;
      let dy = (hD - hU) * strength;
      let dz = 1.0;
      const len = Math.hypot(dx, dy, dz);
      dx /= len;
      dy /= len;
      dz /= len;

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((dx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((dy * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface TerrainDetailMaps {
  grassDetailTex: THREE.CanvasTexture;
  rockDetailTex: THREE.CanvasTexture;
  terrainNormalTex: THREE.DataTexture;
}

/**
 * Generates seamless tileable micro-detail maps for alpine grass/moss, granite rock,
 * and shared surface normal bumps for the valley terrain shader.
 */
export function createTerrainDetailMaps(size = 256): TerrainDetailMaps {
  // 1. Grass & mossy earth micro-variation
  const [gCanvas, gCtx] = createCanvas(size, size);
  const gImg = gCtx.createImageData(size, size);
  const gHeight = new Float32Array(size * size);

  // 2. Alpine granite & mineral strata detail
  const [rCanvas, rCtx] = createCanvas(size, size);
  const rImg = rCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Tileable coordinates via torus-like domain folding approximation
      const u = (x / size) * 8;
      const v = (y / size) * 8;
      const nGrass = fbm2(u, v, 4) * 0.5 + 0.5;
      const nFine = fbm2(u * 3.1 + 11.2, v * 3.1 - 7.4, 3) * 0.5 + 0.5;

      const idx = (y * size + x) * 4;
      gImg.data[idx] = Math.round(52 + nGrass * 38 + nFine * 18);
      gImg.data[idx + 1] = Math.round(88 + nGrass * 48 + nFine * 22);
      gImg.data[idx + 2] = Math.round(36 + nGrass * 22);
      gImg.data[idx + 3] = 255;

      const rockVal = fbm2(u * 1.4 + 4.3, v * 2.2 - 3.1, 5) * 0.5 + 0.5;
      const strata = Math.sin(v * 3.4 + rockVal * 4.5) * 0.5 + 0.5;
      const stone = Math.round(92 + rockVal * 62 + strata * 26);
      rImg.data[idx] = stone;
      rImg.data[idx + 1] = Math.round(stone * 0.98);
      rImg.data[idx + 2] = Math.round(stone * 0.95);
      rImg.data[idx + 3] = 255;

      gHeight[y * size + x] = rockVal * 0.7 + nFine * 0.3;
    }
  }

  gCtx.putImageData(gImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const grassDetailTex = new THREE.CanvasTexture(gCanvas);
  grassDetailTex.wrapS = THREE.RepeatWrapping;
  grassDetailTex.wrapT = THREE.RepeatWrapping;
  grassDetailTex.colorSpace = THREE.SRGBColorSpace;
  grassDetailTex.needsUpdate = true;

  const rockDetailTex = new THREE.CanvasTexture(rCanvas);
  rockDetailTex.wrapS = THREE.RepeatWrapping;
  rockDetailTex.wrapT = THREE.RepeatWrapping;
  rockDetailTex.colorSpace = THREE.SRGBColorSpace;
  rockDetailTex.needsUpdate = true;

  const terrainNormalTex = heightBufferToNormalTexture(gHeight, size, 2.2, 1);

  return { grassDetailTex, rockDetailTex, terrainNormalTex };
}

export interface WeatheredMetalMaps {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
}

/**
 * Generates brushed oil-rubbed antique bronze textures with subtle patina,
 * fine directional grain, and satin-matte micro-pitting for the vintage mailbox roof cap.
 */
export function createWeatheredMetalMaps(size = 512): WeatheredMetalMaps {
  const [cCanvas, cCtx] = createCanvas(size, size);
  const [rCanvas, rCtx] = createCanvas(size, size);
  const cImg = cCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rng = mulberry32(9821);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * 5.5;
      const ny = (y / size) * 5.5;
      const patina = fbm2(nx, ny, 5) * 0.5 + 0.5;
      const brushed = fbm2(nx * 0.75, ny * 26.0, 3) * 0.5 + 0.5;
      const microPit = rng() > 0.988 ? -0.16 : 0;

      // Neutral warm brushed antique bronze (multiplied cleanly by bronzeRoofMat color)
      const edgeWear = smoothstep(0.56, 0.88, patina);
      const baseR = 132 + patina * 28 + brushed * 16 + edgeWear * 22 + microPit * 36;
      const baseG = 118 + patina * 24 + brushed * 14 + edgeWear * 18 + microPit * 32;
      const baseB = 100 + patina * 20 + brushed * 12 + edgeWear * 12 + microPit * 28;

      const idx = (y * size + x) * 4;
      cImg.data[idx] = Math.min(255, Math.max(0, Math.round(baseR)));
      cImg.data[idx + 1] = Math.min(255, Math.max(0, Math.round(baseG)));
      cImg.data[idx + 2] = Math.min(255, Math.max(0, Math.round(baseB)));
      cImg.data[idx + 3] = 255;

      // Satin-matte roughness eliminates harsh copper-foil highlight stripes
      const rough = Math.round(168 + patina * 46 + (1 - brushed) * 24);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;

      height[y * size + x] = patina * 0.42 + brushed * 0.42 + microPit * 0.25;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(cCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = heightBufferToNormalTexture(height, size, 1.35, 1);

  return { map, roughnessMap, normalMap };
}

/**
 * Generates fine figured American black walnut wood grain maps (no green moss smear)
 * with subtle cathedral rings, delicate open pores, medullary rays, and satin roughness variation.
 */
export function createWoodGrainMaps(size = 512): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
} {
  const [canvas, ctx] = createCanvas(size, size);
  const [rCanvas, rCtx] = createCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;

      // Gentle cathedral warp stretched along vertical grain axis
      const warp = fbm2(u * 2.4 + 1.3, v * 1.15 - 0.7, 4) * 0.9;
      const ringCoord = (u * 7.5 + warp) * Math.PI;
      const cathedral = Math.sin(ringCoord + Math.sin(v * Math.PI * 1.8) * 1.1) * 0.5 + 0.5;
      const ringSoft = Math.pow(cathedral, 0.72);

      // Fine open wood pores & silky longitudinal fibers
      const fibers = fbm2(u * 42.0, v * 5.2, 3) * 0.5 + 0.5;
      const pores = smoothstep(0.66, 0.94, fbm2(u * 68.0 + 9.2, v * 10.5, 2) * 0.5 + 0.5);
      const heartBand = fbm2(u * 1.9 - 2.4, v * 0.85 + 3.1, 3) * 0.5 + 0.5;

      // Luminous warm mid-tone walnut base (reads richly in shaded golden-hour front views)
      const grainTone = ringSoft * 0.55 + fibers * 0.3 + heartBand * 0.15;
      const r = 132 + grainTone * 62 - pores * 28;
      const g = 96 + grainTone * 48 - pores * 22;
      const b = 70 + grainTone * 34 - pores * 16;

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(255, Math.max(0, Math.round(r)));
      img.data[idx + 1] = Math.min(255, Math.max(0, Math.round(g)));
      img.data[idx + 2] = Math.min(255, Math.max(0, Math.round(b)));
      img.data[idx + 3] = 255;

      // Satin oil finish: denser wood grain catches soft light, tiny pores stay matte
      const rough = Math.round(158 + (1 - ringSoft) * 28 + pores * 42);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;

      height[y * size + x] = ringSoft * 0.45 + fibers * 0.35 - pores * 0.35;
    }
  }

  ctx.putImageData(img, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = heightBufferToNormalTexture(height, size, 1.4, 1);
  return { map, roughnessMap, normalMap };
}

/**
 * Generates a high-resolution cream laid-cotton envelope texture addressed to the visitor.
 */
export function createEnvelopeTexture(visitorName: string): THREE.CanvasTexture {
  const width = 1024;
  const height = 700;
  const [canvas, ctx] = createCanvas(width, height);

  // Cream cotton paper base
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#f8f2e4');
  grad.addColorStop(0.5, '#f5ecd9');
  grad.addColorStop(1, '#ebe0c6');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle horizontal laid-cotton paper lines
  ctx.fillStyle = 'rgba(138, 114, 82, 0.024)';
  for (let y = 0; y < height; y += 6) {
    ctx.fillRect(0, y, width, 1.2);
  }

  // Fine cotton rag fibers
  const rng = mulberry32(31415);
  ctx.fillStyle = 'rgba(130, 108, 78, 0.05)';
  for (let i = 0; i < 5200; i++) {
    ctx.fillRect(rng() * width, rng() * height, 1.8, 1.4);
  }

  // Soft shaded flap crease & subtle triangular bevel highlight
  ctx.strokeStyle = 'rgba(128, 102, 70, 0.16)';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(26, 30);
  ctx.lineTo(width / 2, height * 0.565);
  ctx.lineTo(width - 26, 30);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(145, 118, 84, 0.34)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(26, 26);
  ctx.lineTo(width / 2, height * 0.56);
  ctx.lineTo(width - 26, 26);
  ctx.stroke();

  // Delicate double-rule embossed border
  ctx.strokeStyle = 'rgba(165, 138, 98, 0.24)';
  ctx.lineWidth = 2;
  ctx.strokeRect(22, 22, width - 44, height - 44);
  ctx.strokeStyle = 'rgba(165, 138, 98, 0.14)';
  ctx.lineWidth = 1;
  ctx.strokeRect(32, 32, width - 64, height - 64);

  // Handwritten-style ink recipient line
  const cleanName = visitorName.trim() || 'You';
  ctx.fillStyle = '#3b2e26';
  ctx.font = 'italic 54px "Cormorant Garamond", Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`For ${cleanName}`, width / 2, height * 0.72);

  // Small botanical flourish line
  ctx.strokeStyle = 'rgba(90, 74, 58, 0.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(width / 2 - 120, height * 0.79);
  ctx.lineTo(width / 2 + 120, height * 0.79);
  ctx.stroke();

  // Soft wax-seal contact shadow + deep crimson-burgundy embossed wax crest
  const sealX = width / 2;
  const sealY = height * 0.54;
  ctx.fillStyle = 'rgba(62, 38, 26, 0.18)';
  ctx.beginPath();
  ctx.arc(sealX + 3, sealY + 5, 45, 0, Math.PI * 2);
  ctx.fill();

  const sealGrad = ctx.createRadialGradient(sealX - 9, sealY - 9, 5, sealX, sealY, 44);
  sealGrad.addColorStop(0, '#ae3f38');
  sealGrad.addColorStop(0.62, '#80231f');
  sealGrad.addColorStop(1, '#541412');
  ctx.fillStyle = sealGrad;
  ctx.beginPath();
  ctx.arc(sealX, sealY, 42, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(245, 224, 180, 0.58)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(sealX, sealY, 28, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = 'rgba(245, 224, 180, 0.34)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(sealX, sealY, 20, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
