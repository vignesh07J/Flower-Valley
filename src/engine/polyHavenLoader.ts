import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { applyBotanicalWindShader, type BotanicalSharedUniforms } from './botanicalShaders';

export interface VariantNormBox {
  center: THREE.Vector3;
  minY: number;
  scale: number;
}

export interface LoadedBotanicalVariant {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
  height: number;
  normBox: VariantNormBox;
}

export interface OptimizedLoaderContext {
  gltfLoader: GLTFLoader;
  ktx2Loader: KTX2Loader;
  dispose: () => void;
}

export interface BotanicalLoadOpts {
  shared: BotanicalSharedUniforms;
  targetHeight: number;
  maxSpread: number;
  maxVariants?: number;
  flexibility: number;
  flutter: number;
  subsurface: number;
  tint?: string;
  normalScale?: number;
  roughnessMin?: number;
  alphaTest?: number;
  /** Disables quantized normal/roughness/AO maps on thin cutout foliage to avoid black/silver artifacts */
  matteFoliage?: boolean;
  skipWind?: boolean;
  lodBands?: THREE.Vector4;
}

/**
 * Creates a shared GLTFLoader wired with Basis Universal KTX2 texture transcoding
 * (/basis/) and Meshopt geometry decompression.
 */
export function createOptimizedGltfLoader(
  renderer: THREE.WebGLRenderer,
  loadingManager?: THREE.LoadingManager,
): OptimizedLoaderContext {
  const ktx2Loader = new KTX2Loader(loadingManager);
  ktx2Loader.setTranscoderPath('/basis/');
  ktx2Loader.detectSupport(renderer);

  const gltfLoader = new GLTFLoader(loadingManager);
  gltfLoader.setKTX2Loader(ktx2Loader);
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);

  return {
    gltfLoader,
    ktx2Loader,
    dispose: () => {
      ktx2Loader.dispose();
    },
  };
}

function extractVariantsFromGltf(
  gltf: { scene: THREE.Object3D },
  opts: BotanicalLoadOpts,
  refBoxes?: VariantNormBox[],
): LoadedBotanicalVariant[] {
  const variants: LoadedBotanicalVariant[] = [];
  const cap = opts.maxVariants ?? 4;

  gltf.scene.updateMatrixWorld(true);

  gltf.scene.traverse((obj) => {
    if (variants.length >= cap) return;
    if (!(obj instanceof THREE.Mesh)) return;
    const srcGeo = obj.geometry;
    if (!srcGeo || !srcGeo.attributes.position || srcGeo.attributes.position.count === 0) return;

    const geo = srcGeo.clone();
    geo.applyMatrix4(obj.matrixWorld);
    if (geo.attributes.color) geo.deleteAttribute('color');

    geo.computeBoundingBox();
    const box = geo.boundingBox;
    if (!box) return;
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const rawH = Math.max(0.04, size.y);
    const rawSpread = Math.max(0.04, size.x, size.z);
    let useCenter = center;
    let useMinY = box.min.y;
    let scale = Math.min(opts.targetHeight / rawH, opts.maxSpread / rawSpread);

    const ref = refBoxes?.[variants.length];
    if (ref && Math.abs(rawH * ref.scale - opts.targetHeight) <= opts.targetHeight * 0.48) {
      useCenter = ref.center;
      useMinY = ref.minY;
      scale = ref.scale;
    }

    const finalHeight = rawH * scale;
    geo.translate(-useCenter.x, -useMinY, -useCenter.z);
    geo.scale(scale, scale, scale);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const srcMat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const stdSrc = srcMat instanceof THREE.MeshStandardMaterial ? srcMat : null;

    const isMasked = stdSrc?.alphaTest ? stdSrc.alphaTest > 0.05 : false;
    const mat = opts.matteFoliage
      ? new THREE.MeshStandardMaterial({
          color: new THREE.Color(opts.tint ?? '#5f7c3c'),
          map: stdSrc?.map ?? null,
          normalMap: null,
          roughnessMap: null,
          aoMap: null,
          roughness: 0.96,
          metalness: 0.0,
          envMapIntensity: 0.04,
          alphaTest: opts.alphaTest ?? 0.44,
          transparent: false,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshStandardMaterial({
          color: new THREE.Color(opts.tint ?? '#e2e6dc'),
          map: stdSrc?.map ?? null,
          normalMap: stdSrc?.normalMap ?? null,
          normalScale: new THREE.Vector2(opts.normalScale ?? 0.45, opts.normalScale ?? 0.45),
          roughnessMap: stdSrc?.roughnessMap ?? null,
          aoMap: stdSrc?.aoMap ?? null,
          aoMapIntensity: 0.7,
          roughness: Math.max(opts.roughnessMin ?? 0.84, stdSrc?.roughness ?? 0.86),
          metalness: 0.0,
          envMapIntensity: 0.14,
          alphaTest: opts.alphaTest ?? (isMasked ? 0.38 : 0.0),
          transparent: false,
          side: THREE.DoubleSide,
        });

    if (!opts.skipWind) {
      applyBotanicalWindShader(mat, {
        shared: opts.shared,
        flexibility: opts.flexibility,
        flutter: opts.flutter,
        subsurface: opts.subsurface,
        useSwayAttribute: false,
        modelHeight: finalHeight,
        useInstanceColor: false,
        lodBands: opts.lodBands,
      });
    }

    variants.push({
      geometry: geo,
      material: mat,
      height: finalHeight,
      normBox: { center: useCenter.clone(), minY: useMinY, scale },
    });
  });

  return variants;
}

/**
 * Loads an optimized GLB (with Meshopt geometry & KTX2 Basis Universal textures),
 * normalizes proportions cleanly, caps variant draw calls, and attaches wind shaders.
 */
export async function loadOptimizedBotanicalVariants(
  loader: GLTFLoader,
  url: string,
  opts: BotanicalLoadOpts,
): Promise<LoadedBotanicalVariant[]> {
  try {
    const gltf = await loader.loadAsync(url);
    return extractVariantsFromGltf(gltf, opts);
  } catch (err) {
    console.warn(`Could not load optimized GLB at ${url}:`, err);
    return [];
  }
}

/**
 * Loads paired LOD0 + LOD1 GLBs concurrently and locks LOD1 normalization onto LOD0's
 * exact scale and pivot origin so LOD transitions have zero position or size shift.
 */
export async function loadPairedBotanicalVariants(
  loader: GLTFLoader,
  lod0Url: string,
  lod1Url: string,
  opts: BotanicalLoadOpts & { lod0Bands: THREE.Vector4; lod1Bands: THREE.Vector4 },
): Promise<{ lod0: LoadedBotanicalVariant[]; lod1: LoadedBotanicalVariant[] }> {
  const [gltf0, gltf1] = await Promise.all([
    loader.loadAsync(lod0Url).catch((err) => {
      console.warn(`Could not load optimized GLB at ${lod0Url}:`, err);
      return null;
    }),
    loader.loadAsync(lod1Url).catch((err) => {
      console.warn(`Could not load optimized GLB at ${lod1Url}:`, err);
      return null;
    }),
  ]);

  if (!gltf0) return { lod0: [], lod1: [] };
  const lod0 = extractVariantsFromGltf(gltf0, { ...opts, lodBands: opts.lod0Bands });
  if (!gltf1) return { lod0, lod1: [] };
  const refBoxes = lod0.map((v) => v.normBox);
  const lod1 = extractVariantsFromGltf(gltf1, { ...opts, lodBands: opts.lod1Bands }, refBoxes);
  return { lod0, lod1 };
}
