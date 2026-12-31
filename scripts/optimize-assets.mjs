/**
 * Automated 3D Asset Optimization Pipeline
 * Reads untouched raw Poly Haven GLTFs from assets_raw/botanical/ and emits
 * Meshopt-compressed, Basis Universal KTX2-textured LOD0 & LOD1 GLB files
 * into public/models/botanical-opt/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRTextureBasisu } from '@gltf-transform/extensions';
import { dedup, meshopt, prune, quantize, simplify, weld } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { encodeToKTX2 } from 'ktx2-encoder';

const RAW_DIR = 'd:/flower 2/2/assets_raw/botanical';
const STAGE_DIR = 'd:/flower 2/2/.tmp_tex_stage';
const OUT_DIR = 'd:/flower 2/2/public/models/botanical-opt';

const ASSET_SPECS = [
  { id: 'grass_medium_01', lod0Ratio: 0.22, lod1Ratio: 0.08, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'grass_medium_02', lod0Ratio: 0.35, lod1Ratio: 0.12, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'dandelion_01', lod0Ratio: 0.14, lod1Ratio: 0.04, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'celandine_01', lod0Ratio: 0.30, lod1Ratio: 0.10, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'fern_02', lod0Ratio: 0.38, lod1Ratio: 0.12, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'flower_gazania', lod0Ratio: 0.28, lod1Ratio: 0.08, err0: 0.02, err1: 0.06, hasAlpha: false },
  { id: 'flower_ursinia', lod0Ratio: 0.18, lod1Ratio: 0.05, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'pine_sapling_small', lod0Ratio: 0.018, lod1Ratio: 0.005, err0: 0.04, err1: 0.12, hasAlpha: false },
  { id: 'shrub_03', lod0Ratio: 0.35, lod1Ratio: 0.10, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'shrub_sorrel_01', lod0Ratio: 0.50, lod1Ratio: 0.18, err0: 0.02, err1: 0.06, hasAlpha: true },
  { id: 'rock_moss_set_01', lod0Ratio: 0.22, lod1Ratio: 0.08, err0: 0.008, err1: 0.02, hasAlpha: false },
];

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({
    'meshopt.decoder': MeshoptEncoder,
    'meshopt.encoder': MeshoptEncoder,
  });

fs.mkdirSync(OUT_DIR, { recursive: true });

function countTris(doc) {
  let tris = 0;
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      tris += idx ? idx.getCount() / 3 : prim.getAttribute('POSITION').getCount() / 3;
    }
  }
  return Math.round(tris);
}

async function encodeRawRgbaToKtx2(rgbaBuffer, size, { isNormal, isSrgb, isAlphaUastc }) {
  const ktx = await encodeToKTX2(rgbaBuffer, {
    width: size,
    height: size,
    isUASTC: isNormal || isAlphaUastc,
    needSupercompression: isNormal || isAlphaUastc,
    enableRDO: isNormal || isAlphaUastc,
    rdoQualityLevel: 1.4,
    isNormalMap: isNormal,
    isSetKTX2SRGBTransferFunc: isSrgb,
    isPerceptual: isSrgb,
    generateMipmap: true,
    qualityLevel: 185,
    compressionLevel: 2,
    imageDecoder: async (buf) => ({
      width: size,
      height: size,
      data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    }),
  });
  return new Uint8Array(ktx);
}

async function buildLodGlb(spec, lodName, ratio, errorThresh, texSize) {
  const srcGltf = path.join(RAW_DIR, spec.id, `${spec.id}.gltf`);
  const doc = await io.read(srcGltf);
  const rawTris = countTris(doc);

  // Strip Blender COLOR_0 weight masks & extra UV channels so foliage materials render clean albedo
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      if (prim.getAttribute('COLOR_0')) prim.setAttribute('COLOR_0', null);
      if (prim.getAttribute('COLOR_1')) prim.setAttribute('COLOR_1', null);
    }
  }

  // Update material alphaMode when baked RGBA alpha is present
  for (const mat of doc.getRoot().listMaterials()) {
    mat.setDoubleSided(true);
    if (spec.hasAlpha) {
      mat.setAlphaMode('MASK');
      mat.setAlphaCutoff(0.38);
    } else {
      mat.setAlphaMode('OPAQUE');
    }
  }

  await doc.transform(
    dedup(),
    weld({ tolerance: 0.0002 }),
    simplify({
      simplifier: MeshoptSimplifier,
      ratio,
      error: errorThresh,
      lockBorder: false,
    }),
    prune(),
    quantize(),
  );

  // Replace textures with KTX2 Basis Universal compressed textures
  doc.createExtension(KHRTextureBasisu).setRequired(true);
  const stageTexDir = path.join(STAGE_DIR, spec.id, lodName);

  for (const tex of doc.getRoot().listTextures()) {
    const uri = tex.getURI() || '';
    const baseName = path.basename(uri, path.extname(uri));
    const rawFile = path.join(stageTexDir, `${baseName}.rgba`);
    if (!fs.existsSync(rawFile)) {
      console.warn(`Missing staged RGBA for ${spec.id}/${lodName}: ${rawFile}`);
      continue;
    }
    const rawBuf = fs.readFileSync(rawFile);
    const isNormal = baseName.includes('_nor_');
    const isDiff = baseName.includes('_diff_');
    const ktxBytes = await encodeRawRgbaToKtx2(rawBuf, texSize, {
      isNormal,
      isSrgb: isDiff,
      isAlphaUastc: isDiff && spec.hasAlpha,
    });
    tex.setImage(ktxBytes);
    tex.setMimeType('image/ktx2');
    tex.setURI(`${baseName}.ktx2`);
  }

  await doc.transform(
    meshopt({ encoder: MeshoptEncoder, level: 'medium' }),
  );
  doc.createExtension(EXTMeshoptCompression).setRequired(true);

  const outFile = path.join(OUT_DIR, `${spec.id}_${lodName}.glb`);
  await io.write(outFile, doc);
  const outTris = countTris(doc);
  const kb = (fs.statSync(outFile).size / 1024).toFixed(1);
  console.log(
    `${spec.id.padEnd(20)} ${lodName}: ${String(rawTris).padStart(7)} -> ${String(outTris).padStart(6)} tris (${kb} KB GLB)`,
  );
}

const onlyId = process.argv[2];
const targets = onlyId ? ASSET_SPECS.filter((s) => s.id === onlyId) : ASSET_SPECS;
for (const spec of targets) {
  await buildLodGlb(spec, 'lod0', spec.lod0Ratio, spec.err0, 512);
  await buildLodGlb(spec, 'lod1', spec.lod1Ratio, spec.err1, 256);
}
console.log('Asset optimization pipeline complete!');
