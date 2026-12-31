import * as THREE from 'three';
import { clamp, fbm2, mulberry32, smoothstep } from './noise';

export interface BotanicalPBRMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.CanvasTexture;
}

export interface BotanicalTextureSuite {
  petal: BotanicalPBRMaps;
  leaf: BotanicalPBRMaps;
  disc: { map: THREE.CanvasTexture; normalMap: THREE.DataTexture };
  grass: { map: THREE.CanvasTexture; normalMap: THREE.DataTexture };
  dispose: () => void;
}

function createCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to create 2D canvas for botanical textures.');
  return [canvas, ctx];
}

function heightToNormalMap(
  heights: Float32Array,
  w: number,
  h: number,
  strength: number,
): THREE.DataTexture {
  const data = new Uint8Array(w * h * 4);
  const sample = (x: number, y: number) => {
    const cx = clamp(x, 0, w - 1);
    const cy = clamp(y, 0, h - 1);
    return heights[cy * w + cx];
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hD = sample(x, y - 1);
      const hU = sample(x, y + 1);

      let dx = (hL - hR) * strength;
      let dy = (hD - hU) * strength;
      let dz = 1.0;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len;
      dy /= len;
      dz /= len;

      const idx = (y * w + x) * 4;
      data[idx] = Math.round((dx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((dy * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildPetalMaps(): BotanicalPBRMaps {
  const size = 512;
  const [cCanvas, cCtx] = createCanvas(size, size);
  const [rCanvas, rCtx] = createCanvas(size, size);
  const cImg = cCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    // v = 1 at top (tip), v = 0 at bottom (base) in canvas y-down -> invert
    const v = 1 - y / (size - 1);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const du = u - 0.5;

      // Fanning vascular veins radiating from petal throat (0.5, 0)
      const angle = Math.atan2(du, v + 0.14);
      const fanFreq = 26.0 + Math.sin(v * 6.0) * 1.5;
      const primaryVeins = Math.pow(0.5 + 0.5 * Math.cos(angle * fanFreq), 4.0);
      const fineVeins = Math.pow(0.5 + 0.5 * Math.cos(angle * fanFreq * 2.2 + 0.9), 3.0);

      // Subtle silk crinkles & organic cellular noise
      const crinkle = fbm2(u * 14.0 + angle * 2.0, v * 8.0, 4) * 0.5 + 0.5;
      const microCell = fbm2(u * 48.0, v * 48.0, 2) * 0.5 + 0.5;

      // Slight richer tone toward petal base & delicate bright translucent rim
      const throatShade = 0.84 + 0.16 * smoothstep(0.0, 0.35, v);
      const veinTint = 1.0 - primaryVeins * 0.08 - fineVeins * 0.035;
      const lum = clamp(throatShade * veinTint * (0.95 + microCell * 0.07), 0.72, 1.0);

      const idx = (y * size + x) * 4;
      const rgb = Math.round(lum * 255);
      cImg.data[idx] = rgb;
      cImg.data[idx + 1] = Math.round(rgb * 0.995);
      cImg.data[idx + 2] = Math.round(rgb * 0.99);
      cImg.data[idx + 3] = 255;

      // Roughness: velvet-silk variation (0.46 .. 0.74)
      const rough = Math.round((0.48 + crinkle * 0.16 + primaryVeins * 0.08 + microCell * 0.06) * 255);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;

      height[y * size + x] = primaryVeins * 0.42 + fineVeins * 0.16 + crinkle * 0.35 + microCell * 0.1;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.needsUpdate = true;

  const normalMap = heightToNormalMap(height, size, size, 1.9);

  return { map, normalMap, roughnessMap };
}

function buildLeafMaps(): BotanicalPBRMaps {
  const size = 512;
  const [cCanvas, cCtx] = createCanvas(size, size);
  const [rCanvas, rCtx] = createCanvas(size, size);
  const cImg = cCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const height = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = 1 - y / (size - 1);
    for (let x = 0; x < size; x++) {
      const u = x / (size - 1);
      const distCenter = Math.abs(u - 0.5);

      // Central midrib tapering toward tip
      const midribWidth = 0.024 * (1.0 - v * 0.72);
      const midrib = 1.0 - smoothstep(0.0, midribWidth, distCenter);

      // Herringbone lateral veins curving gently forward
      const lateralPhase = (v * 11.0 - distCenter * 7.5 + fbm2(u * 6.0, v * 6.0, 2) * 0.25) * Math.PI * 2;
      const lateralVeins = Math.pow(0.5 + 0.5 * Math.cos(lateralPhase), 7.0) * smoothstep(0.02, 0.08, distCenter);

      const mottle = fbm2(u * 9.0 + 3.1, v * 9.0 - 2.4, 4) * 0.5 + 0.5;
      const cell = fbm2(u * 42.0, v * 42.0, 2) * 0.5 + 0.5;

      // Rich natural leaf albedo (modulated with neutral white-green so vertex colors control species hue)
      const veinLight = Math.max(midrib * 0.22, lateralVeins * 0.12);
      const edgeDark = 1.0 - smoothstep(0.28, 0.5, distCenter) * 0.1;
      const r = clamp((0.8 + mottle * 0.16 + veinLight * 0.9) * edgeDark, 0.65, 1.0);
      const g = clamp((0.86 + mottle * 0.14 + veinLight * 0.95) * edgeDark, 0.72, 1.0);
      const b = clamp((0.76 + mottle * 0.12 + veinLight * 0.7) * edgeDark, 0.6, 1.0);

      const idx = (y * size + x) * 4;
      cImg.data[idx] = Math.round(r * 255);
      cImg.data[idx + 1] = Math.round(g * 255);
      cImg.data[idx + 2] = Math.round(b * 255);
      cImg.data[idx + 3] = 255;

      // Waxy cuticle slightly glossier between veins, rougher on ribs
      const rough = Math.round((0.46 + cell * 0.16 + midrib * 0.18 + lateralVeins * 0.1) * 255);
      rImg.data[idx] = rough;
      rImg.data[idx + 1] = rough;
      rImg.data[idx + 2] = rough;
      rImg.data[idx + 3] = 255;

      height[y * size + x] = midrib * 0.65 + lateralVeins * 0.38 + mottle * 0.18 + cell * 0.08;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const map = new THREE.CanvasTexture(cCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.needsUpdate = true;

  const normalMap = heightToNormalMap(height, size, size, 2.3);

  return { map, normalMap, roughnessMap };
}

function buildDiscMaps(): { map: THREE.CanvasTexture; normalMap: THREE.DataTexture } {
  const size = 256;
  const [canvas, ctx] = createCanvas(size, size);
  const height = new Float32Array(size * size);

  // Neutral golden-white gradient base
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 4, half, half, half);
  grad.addColorStop(0.0, '#d8c27a');
  grad.addColorStop(0.55, '#f2df92');
  grad.addColorStop(0.88, '#e3be4e');
  grad.addColorStop(1.0, '#b58d2c');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Fibonacci phyllotactic floret bumps
  const rng = mulberry32(8191);
  const floretCount = 260;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  for (let i = 0; i < floretCount; i++) {
    const r = Math.sqrt((i + 0.5) / floretCount) * (half * 0.92);
    const theta = i * goldenAngle;
    const fx = half + Math.cos(theta) * r;
    const fy = half + Math.sin(theta) * r;
    const rad = 3.6 + (r / half) * 2.2;

    const shade = r < half * 0.4 ? 'rgba(130, 92, 22, 0.34)' : 'rgba(255, 240, 175, 0.42)';
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(fx, fy, rad * 0.85, 0, Math.PI * 2);
    ctx.fill();

    // Stamp floret dome into height buffer for micro-bump normal map
    const minX = Math.max(0, Math.floor(fx - rad));
    const maxX = Math.min(size - 1, Math.ceil(fx + rad));
    const minY = Math.max(0, Math.floor(fy - rad));
    const maxY = Math.min(size - 1, Math.ceil(fy + rad));
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const d = Math.hypot(px - fx, py - fy) / rad;
        if (d < 1) {
          height[py * size + px] = Math.max(height[py * size + px], (1 - d * d) * (0.85 + rng() * 0.15));
        }
      }
    }
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const normalMap = heightToNormalMap(height, size, size, 3.2);
  return { map, normalMap };
}

function buildGrassMaps(): { map: THREE.CanvasTexture; normalMap: THREE.DataTexture } {
  const w = 128;
  const h = 512;
  const [canvas, ctx] = createCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const height = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const v = 1 - y / (h - 1);
    for (let x = 0; x < w; x++) {
      const u = x / (w - 1);
      // Longitudinal grass ridges
      const ribs = 0.5 + 0.5 * Math.cos((u - 0.5) * Math.PI * 14.0);
      const midKeel = 1.0 - smoothstep(0.0, 0.14, Math.abs(u - 0.5));
      const grain = fbm2(u * 12.0, v * 28.0, 3) * 0.5 + 0.5;

      // Subtle darker moist root sheath -> bright blade -> warm dry sunlit tip
      const rootDark = 0.65 + 0.35 * smoothstep(0.0, 0.22, v);
      const dryTip = smoothstep(0.84, 1.0, v);

      const r = clamp((0.82 + ribs * 0.08 + dryTip * 0.26) * rootDark * (0.9 + grain * 0.14), 0.45, 1.0);
      const g = clamp((0.92 + ribs * 0.06 + dryTip * 0.1) * rootDark * (0.9 + grain * 0.14), 0.52, 1.0);
      const b = clamp((0.78 + ribs * 0.04 - dryTip * 0.12) * rootDark * (0.9 + grain * 0.12), 0.4, 1.0);

      const idx = (y * w + x) * 4;
      img.data[idx] = Math.round(r * 255);
      img.data[idx + 1] = Math.round(g * 255);
      img.data[idx + 2] = Math.round(b * 255);
      img.data[idx + 3] = 255;

      height[y * w + x] = ribs * 0.45 + midKeel * 0.45 + grain * 0.15;
    }
  }

  ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const normalMap = heightToNormalMap(height, w, h, 2.0);
  return { map, normalMap };
}

export function createBotanicalTextureSuite(): BotanicalTextureSuite {
  const petal = buildPetalMaps();
  const leaf = buildLeafMaps();
  const disc = buildDiscMaps();
  const grass = buildGrassMaps();

  return {
    petal,
    leaf,
    disc,
    grass,
    dispose: () => {
      petal.map.dispose();
      petal.normalMap.dispose();
      petal.roughnessMap.dispose();
      leaf.map.dispose();
      leaf.normalMap.dispose();
      leaf.roughnessMap.dispose();
      disc.map.dispose();
      disc.normalMap.dispose();
      grass.map.dispose();
      grass.normalMap.dispose();
    },
  };
}
