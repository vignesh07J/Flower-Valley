import * as THREE from 'three';
import { fbm2, getPathFactor, getTerrainHeight, getTerrainNormal, mulberry32, smoothstep } from './noise';
import type { QualityTier } from '../types/experience';
import { createBotanicalTextureSuite, type BotanicalTextureSuite } from './botanicalTextures';
import {
  buildAlpineAsterSpecies,
  buildBluebellSpecies,
  buildButtercupSpecies,
  buildCornflowerSpecies,
  buildDetailedGrassTuft,
  buildForgetMeNotSpecies,
  buildGrassSeedPlume,
  buildLavenderSpecies,
  buildLupineSpecies,
  buildOxeyeDaisySpecies,
  buildPoppySpecies,
  buildRoseSpecies,
  buildWildRoseSpecies,
  type BotanicalSpeciesGeometry,
} from './botanicalModels';
import { buildFlowerLod1, buildFlowerLod2, buildGrassLod1, buildGrassLod2 } from './botanicalLodModels';
import { applyBotanicalWindShader, type BotanicalSharedUniforms } from './botanicalShaders';
import {
  loadPairedBotanicalVariants,
  type LoadedBotanicalVariant,
  type OptimizedLoaderContext,
} from './polyHavenLoader';

interface PlacementRule {
  count: number;
  seed: number;
  minRadius: number;
  maxRadius: number;
  minScale: number;
  maxScale: number;
  maxAltitude: number;
  allowOnPath: boolean;
  habitatFn: (x: number, z: number, moisture: number, slope: number) => number;
  strayChance?: number;
  colorFn: (rng: () => number, out: THREE.Color) => void;
  recordHotspots?: boolean;
}

interface WindProfile {
  flexibility: number;
  flutter: number;
  petalSubsurface: number;
  leafSubsurface: number;
  petalRoughness: number;
  castShadowLod0: boolean;
}

interface ChunkData {
  key: string;
  center: THREE.Vector3;
  sphere: THREE.Sphere;
  // Per-bucket matrices & colors stored flat for instant Float32Array.set() streaming
  buckets: Map<number, { matrices: Float32Array; pColors: Float32Array; lColors: Float32Array; count: number }>;
}

interface LodBandSpec {
  /** Distance range [start, end] where LOD0 fades out and LOD1 fades in */
  lod01: readonly [number, number];
  /** Optional distance range [start, end] where LOD1 fades out and LOD2 fades in */
  lod12?: readonly [number, number];
  /** Outer distance range [start, end] where farthest tier dissolves via Bayer dither */
  fadeOut: readonly [number, number];
}

interface SpeciesBucket {
  id: number;
  lod0MaxDist: number;
  lod1MinDist: number;
  lod1MaxDist: number;
  lod2MinDist: number;
  lod2MaxDist: number;
  /** Meshes per LOD level (all share streamed matrix/color buffers per LOD) */
  lod0Meshes: THREE.InstancedMesh[];
  lod1Meshes: THREE.InstancedMesh[];
  lod2Meshes: THREE.InstancedMesh[];
  /** Scratch counters for current frame */
  lod0Count: number;
  lod1Count: number;
  lod2Count: number;
  lod0ShadowEligible: boolean;
  useInstanceColors: boolean;
  useLeafColors: boolean;
}

const CHUNK_SIZE = 4;
const CHUNK_BROADPHASE_PAD = 1.0;

/**
 * Spatial Chunked & Multi-LOD Botanical Meadow Engine.
 * Organizes all grass, wildflowers, roses, shrubs, and Poly Haven scans into 16m x 16m
 * spatial chunks with camera frustum culling + 3-tier distance LOD streaming,
 * reducing triangle throughput by >100x while keeping close-ups lush and photographic.
 */
export class MeadowFoliage {
  public readonly group = new THREE.Group();
  public readonly flowerHotspots: THREE.Vector3[] = [];
  public readonly readyPromise: Promise<void>;

  private readonly walkerPos = new THREE.Vector3(0, -100, 0);
  private readonly sharedUniforms: BotanicalSharedUniforms;
  private readonly texSuite: BotanicalTextureSuite;

  private readonly chunks = new Map<string, ChunkData>();
  private chunkList: ChunkData[] = [];
  private readonly buckets: SpeciesBucket[] = [];

  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private readonly lastCamPos = new THREE.Vector3(9999, 9999, 9999);
  private readonly lastCamQuat = new THREE.Quaternion();
  private lastQuality: QualityTier = 'high';
  private forceRecull = true;

  private quality: QualityTier;
  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];

  constructor(
    quality: QualityTier,
    sunDir: THREE.Vector3,
    loaderCtx?: OptimizedLoaderContext,
  ) {
    this.quality = quality;
    this.sharedUniforms = {
      uTime: { value: 0 },
      uWalkerPos: { value: this.walkerPos },
      uWalkerActive: { value: 0 },
      uSunDir: { value: sunDir.clone().normalize() },
      uSimpleWind: { value: 0 },
      uCameraPos: { value: new THREE.Vector3() },
    };

    this.texSuite = createBotanicalTextureSuite();

    // ------------------------------------------------------------------------
    // 1. MULTI-TIER GRASS & FEATHERY SEED PLUMES
    // ------------------------------------------------------------------------
    const grassLod0 = buildDetailedGrassTuft();
    const grassLod1 = buildGrassLod1();
    const grassLod2 = buildGrassLod2();
    this.geometriesToDispose.push(grassLod0, grassLod1, grassLod2);

    this.registerSingleMeshSpecies({
      lod0Geo: grassLod0,
      lod1Geo: grassLod1,
      lod2Geo: grassLod2,
      wind: {
        flexibility: 1.32,
        flutter: 0.45,
        subsurface: 0.24,
      },
      bands: {
        lod01: [5.5, 8.5],
        lod12: [18.0, 23.0],
        fadeOut: [48.0, 60.0],
      },
      rule: {
        count: 34000,
        seed: 101,
        minRadius: 0,
        maxRadius: 82,
        // ~50% shorter, finer blades so flowers stand clearly above the meadow grass
        minScale: 0.42,
        maxScale: 0.76,
        maxAltitude: 34,
        allowOnPath: true,
        habitatFn: (_x, _z, moisture) => 0.9 + moisture * 0.1,
        colorFn: (rng, out) => {
          out.setHSL(0.26 + (rng() - 0.5) * 0.055, 0.44 + rng() * 0.14, 0.38 + rng() * 0.18);
        },
      },
    });

    // Feathery grass seed plumes
    this.registerProceduralSpecies({
      lod0: buildGrassSeedPlume(),
      lod1: buildFlowerLod1('seed_plume'),
      lod2: null,
      wind: {
        flexibility: 1.48,
        flutter: 0.82,
        petalSubsurface: 0.3,
        leafSubsurface: 0.2,
        petalRoughness: 0.72,
        castShadowLod0: false,
      },
      bands: {
        lod01: [5.5, 8.0],
        fadeOut: [16.0, 22.0],
      },
      rule: {
        count: 2400,
        seed: 112,
        minRadius: 1.5,
        maxRadius: 64,
        minScale: 0.78,
        maxScale: 1.26,
        maxAltitude: 30,
        allowOnPath: false,
        habitatFn: (x, z) => smoothstep(-0.22, 0.38, fbm2(x * 0.06 + 1.2, z * 0.06 - 4.1, 3)),
        strayChance: 0.14,
        colorFn: (rng, out) => {
          out.setHSL(0.11 + (rng() - 0.5) * 0.03, 0.34, 0.74 + rng() * 0.12);
        },
      },
    });

    // ------------------------------------------------------------------------
    // 2. GARDEN ROSES (3 Blooming Stages + Wild Roses)
    // ------------------------------------------------------------------------
    const rosePalette = (rng: () => number, out: THREE.Color) => {
      const pick = rng();
      if (pick < 0.28) out.setHSL(0.97 + (rng() - 0.5) * 0.032, 0.62 + rng() * 0.16, 0.32 + rng() * 0.13);
      else if (pick < 0.56) out.setHSL(0.935 + (rng() - 0.5) * 0.048, 0.42 + rng() * 0.18, 0.50 + rng() * 0.22);
      else if (pick < 0.8) out.setHSL(0.048 + (rng() - 0.5) * 0.03, 0.58 + rng() * 0.14, 0.58 + rng() * 0.14);
      else out.setRGB(0.90 - rng() * 0.05, 0.86 - rng() * 0.05, 0.78 - rng() * 0.07);
    };

    const roseHabitat = (x: number, z: number, moisture: number, slope: number) =>
      smoothstep(-0.14, 0.42, fbm2(x * 0.095 - 5.4, z * 0.095 + 2.3, 3)) *
      (1 - smoothstep(0.16, 0.35, slope)) *
      (0.78 + (1 - moisture) * 0.22);

    this.registerProceduralSpecies({
      lod0: buildRoseSpecies('full'),
      lod1: buildFlowerLod1('rose_full'),
      lod2: buildFlowerLod2('rose_full'),
      wind: {
        flexibility: 0.46,
        flutter: 0.18,
        petalSubsurface: 0.24,
        leafSubsurface: 0.14,
        petalRoughness: 0.68,
        castShadowLod0: false,
      },
      bands: {
        lod01: [7.5, 10.5],
        lod12: [19.5, 24.5],
        fadeOut: [50.0, 60.0],
      },
      rule: {
        count: 2080,
        seed: 201,
        minRadius: 1.8,
        maxRadius: 46,
        minScale: 0.84,
        maxScale: 1.28,
        maxAltitude: 24,
        allowOnPath: false,
        habitatFn: roseHabitat,
        strayChance: 0.14,
        colorFn: rosePalette,
        recordHotspots: true,
      },
    });

    this.registerProceduralSpecies({
      lod0: buildRoseSpecies('half'),
      lod1: buildFlowerLod1('rose_half'),
      lod2: null,
      wind: {
        flexibility: 0.5,
        flutter: 0.18,
        petalSubsurface: 0.22,
        leafSubsurface: 0.14,
        petalRoughness: 0.66,
        castShadowLod0: false,
      },
      bands: {
        lod01: [7.0, 10.0],
        fadeOut: [18.0, 24.0],
      },
      rule: {
        count: 1065,
        seed: 202,
        minRadius: 1.8,
        maxRadius: 42,
        minScale: 0.8,
        maxScale: 1.2,
        maxAltitude: 24,
        allowOnPath: false,
        habitatFn: roseHabitat,
        strayChance: 0.14,
        colorFn: rosePalette,
      },
    });

    this.registerProceduralSpecies({
      lod0: buildRoseSpecies('bud'),
      lod1: buildFlowerLod1('rose_bud'),
      lod2: null,
      wind: {
        flexibility: 0.45,
        flutter: 0.14,
        petalSubsurface: 0.2,
        leafSubsurface: 0.14,
        petalRoughness: 0.64,
        castShadowLod0: false,
      },
      bands: {
        lod01: [5.5, 8.0],
        fadeOut: [14.0, 20.0],
      },
      rule: {
        count: 785,
        seed: 203,
        minRadius: 1.8,
        maxRadius: 36,
        minScale: 0.82,
        maxScale: 1.18,
        maxAltitude: 24,
        allowOnPath: false,
        habitatFn: roseHabitat,
        strayChance: 0.05,
        colorFn: rosePalette,
      },
    });

    this.registerProceduralSpecies({
      lod0: buildWildRoseSpecies(),
      lod1: buildFlowerLod1('wild_rose'),
      lod2: buildFlowerLod2('wild_rose'),
      wind: {
        flexibility: 0.62,
        flutter: 0.36,
        petalSubsurface: 0.26,
        leafSubsurface: 0.14,
        petalRoughness: 0.65,
        castShadowLod0: false,
      },
      bands: {
        lod01: [7.0, 10.0],
        lod12: [19.0, 24.0],
        fadeOut: [46.0, 56.0],
      },
      rule: {
        count: 1615,
        seed: 215,
        minRadius: 2.5,
        maxRadius: 56,
        minScale: 0.74,
        maxScale: 1.22,
        maxAltitude: 28,
        allowOnPath: false,
        habitatFn: (x, z) => smoothstep(-0.1, 0.46, fbm2(x * 0.075 + 9.2, z * 0.075 - 6.7, 3)),
        strayChance: 0.16,
        colorFn: (rng, out) => {
          if (rng() < 0.64) out.setHSL(0.945 + (rng() - 0.5) * 0.045, 0.42 + rng() * 0.18, 0.64 + rng() * 0.18);
          else out.setRGB(0.92 - rng() * 0.04, 0.88 - rng() * 0.04, 0.86 - rng() * 0.05);
        },
      },
    });

    // ------------------------------------------------------------------------
    // 3. OXEYE DAISIES, POPPIES, LAVENDER, BLUEBELLS, BUTTERCUPS, LUPINES, CORNFLOWER, FORGET-ME-NOT, ASTER
    // ------------------------------------------------------------------------
    this.registerProceduralSpecies({
      lod0: buildOxeyeDaisySpecies(),
      lod1: buildFlowerLod1('daisy'),
      lod2: buildFlowerLod2('daisy'),
      wind: {
        flexibility: 0.94,
        flutter: 0.5,
        petalSubsurface: 0.22,
        leafSubsurface: 0.14,
        petalRoughness: 0.72,
        castShadowLod0: false,
      },
      bands: {
        lod01: [6.5, 9.5],
        lod12: [19.0, 24.0],
        fadeOut: [48.0, 60.0],
      },
      rule: {
        count: 5060,
        seed: 301,
        minRadius: 1.2,
        maxRadius: 72,
        minScale: 0.68,
        maxScale: 1.18,
        maxAltitude: 30,
        allowOnPath: false,
        habitatFn: (x, z) => smoothstep(-0.18, 0.42, fbm2(x * 0.072 + 2.1, z * 0.072 - 1.4, 3)),
        strayChance: 0.18,
        colorFn: (rng, out) => out.setRGB(0.84 + rng() * 0.08, 0.82 + rng() * 0.08, 0.74 + rng() * 0.09),
        recordHotspots: true,
      },
    });

    this.registerProceduralSpecies({
      lod0: buildPoppySpecies(),
      lod1: buildFlowerLod1('poppy'),
      lod2: buildFlowerLod2('poppy'),
      wind: {
        flexibility: 1.22,
        flutter: 0.84,
        petalSubsurface: 0.34,
        leafSubsurface: 0.14,
        petalRoughness: 0.66,
        castShadowLod0: false,
      },
      bands: {
        lod01: [7.0, 10.0],
        lod12: [20.0, 25.0],
        fadeOut: [50.0, 62.0],
      },
      rule: {
        count: 4040,
        seed: 401,
        minRadius: 1.4,
        maxRadius: 72,
        minScale: 0.7,
        maxScale: 1.18,
        maxAltitude: 29,
        allowOnPath: false,
        habitatFn: (x, z, moisture) =>
          smoothstep(-0.14, 0.44, fbm2(x * 0.082 - 7.3, z * 0.082 + 5.1, 3)) * (0.7 + (1 - moisture) * 0.3),
        strayChance: 0.17,
        colorFn: (rng, out) => {
          const hue = 0.012 + (rng() - 0.5) * 0.036;
          out.setHSL(hue < 0 ? hue + 1 : hue % 1, 0.74 + rng() * 0.14, 0.35 + rng() * 0.11);
        },
        recordHotspots: true,
      },
    });

    this.registerProceduralSpecies({
      lod0: buildLavenderSpecies(),
      lod1: buildFlowerLod1('lavender'),
      lod2: buildFlowerLod2('lavender'),
      wind: {
        flexibility: 0.72,
        flutter: 0.3,
        petalSubsurface: 0.24,
        leafSubsurface: 0.14,
        petalRoughness: 0.7,
        castShadowLod0: false,
      },
      bands: {
        lod01: [6.0, 8.5],
        lod12: [18.5, 23.5],
        fadeOut: [46.0, 56.0],
      },
      rule: {
        count: 3620,
        seed: 501,
        minRadius: 2.0,
        maxRadius: 68,
        minScale: 0.78,
        maxScale: 1.3,
        maxAltitude: 32,
        allowOnPath: false,
        habitatFn: (x, z, moisture) =>
          smoothstep(-0.12, 0.44, fbm2(x * 0.068 + 14.0, z * 0.068 + 8.5, 3)) * (0.55 + (1 - moisture) * 0.45),
        strayChance: 0.15,
        colorFn: (rng, out) => out.setHSL(0.735 + (rng() - 0.5) * 0.06, 0.44 + rng() * 0.18, 0.50 + rng() * 0.15),
      },
    });

    this.registerProceduralSpecies({
      lod0: buildBluebellSpecies(),
      lod1: buildFlowerLod1('bluebell'),
      lod2: buildFlowerLod2('bluebell'),
      wind: {
        flexibility: 1.18,
        flutter: 0.62,
        petalSubsurface: 0.3,
        leafSubsurface: 0.14,
        petalRoughness: 0.62,
        castShadowLod0: false,
      },
      bands: {
        lod01: [6.0, 8.5],
        lod12: [17.0, 22.0],
        fadeOut: [42.0, 52.0],
      },
      rule: {
        count: 3020,
        seed: 601,
        minRadius: 1.8,
        maxRadius: 58,
        minScale: 0.76,
        maxScale: 1.22,
        maxAltitude: 27,
        allowOnPath: false,
        habitatFn: (x, z, moisture) =>
          smoothstep(-0.12, 0.45, fbm2(x * 0.078 - 11.2, z * 0.078 + 13.7, 3)) * (0.45 + moisture * 0.55),
        strayChance: 0.16,
        colorFn: (rng, out) => out.setHSL(0.645 + (rng() - 0.5) * 0.045, 0.58 + rng() * 0.14, 0.54 + rng() * 0.12),
      },
    });

    this.registerProceduralSpecies({
      lod0: buildButtercupSpecies(),
      lod1: buildFlowerLod1('buttercup'),
      lod2: buildFlowerLod2('buttercup'),
      wind: {
        flexibility: 1.04,
        flutter: 0.54,
        petalSubsurface: 0.28,
        leafSubsurface: 0.14,
        petalRoughness: 0.54,
        castShadowLod0: false,
      },
      bands: {
        lod01: [6.0, 8.5],
        lod12: [17.0, 22.0],
        fadeOut: [42.0, 52.0],
      },
      rule: {
        count: 3720,
        seed: 701,
        minRadius: 1.2,
        maxRadius: 65,
        minScale: 0.76,
        maxScale: 1.24,
        maxAltitude: 29,
        allowOnPath: false,
        habitatFn: (x, z, moisture) =>
          smoothstep(-0.2, 0.38, fbm2(x * 0.092 - 3.4, z * 0.092 - 9.2, 3)) * (0.55 + moisture * 0.45),
        strayChance: 0.19,
        colorFn: (rng, out) => out.setHSL(0.118 + (rng() - 0.5) * 0.022, 0.78, 0.5 + rng() * 0.08),
      },
    });

    this.registerProceduralSpecies({
      lod0: buildLupineSpecies(),
      lod1: buildFlowerLod1('lupine'),
      lod2: buildFlowerLod2('lupine'),
      wind: {
        flexibility: 0.66,
        flutter: 0.28,
        petalSubsurface: 0.26,
        leafSubsurface: 0.14,
        petalRoughness: 0.64,
        castShadowLod0: false,
      },
      bands: {
        lod01: [7.0, 10.0],
        lod12: [19.5, 24.5],
        fadeOut: [50.0, 62.0],
      },
      rule: {
        count: 2205,
        seed: 801,
        minRadius: 3.5,
        maxRadius: 68,
        minScale: 0.76,
        maxScale: 1.26,
        maxAltitude: 30,
        allowOnPath: false,
        habitatFn: (x, z) => smoothstep(-0.04, 0.48, fbm2(x * 0.062 + 21.3, z * 0.062 - 14.5, 3)),
        strayChance: 0.14,
        colorFn: (rng, out) => {
          const r = rng();
          if (r < 0.45) out.setHSL(0.71 + (rng() - 0.5) * 0.04, 0.54, 0.52 + rng() * 0.1);
          else if (r < 0.75) out.setHSL(0.89 + (rng() - 0.5) * 0.04, 0.48, 0.58 + rng() * 0.1);
          else if (r < 0.9) out.setHSL(0.62 + (rng() - 0.5) * 0.03, 0.58, 0.54);
          else out.setRGB(0.88, 0.86, 0.8);
        },
      },
    });

    this.registerProceduralSpecies({
      lod0: buildCornflowerSpecies(),
      lod1: buildFlowerLod1('cornflower'),
      lod2: buildFlowerLod2('cornflower'),
      wind: {
        flexibility: 1.08,
        flutter: 0.62,
        petalSubsurface: 0.28,
        leafSubsurface: 0.14,
        petalRoughness: 0.66,
        castShadowLod0: false,
      },
      bands: {
        lod01: [6.0, 8.5],
        lod12: [17.0, 22.0],
        fadeOut: [42.0, 52.0],
      },
      rule: {
        count: 2900,
        seed: 901,
        minRadius: 1.8,
        maxRadius: 60,
        minScale: 0.76,
        maxScale: 1.24,
        maxAltitude: 28,
        allowOnPath: false,
        habitatFn: (x, z) => smoothstep(-0.14, 0.44, fbm2(x * 0.088 - 17.5, z * 0.088 + 3.8, 3)),
        strayChance: 0.17,
        colorFn: (rng, out) => out.setHSL(0.618 + (rng() - 0.5) * 0.035, 0.68 + rng() * 0.12, 0.48 + rng() * 0.1),
      },
    });

    this.registerProceduralSpecies({
      lod0: buildForgetMeNotSpecies(),
      lod1: buildFlowerLod1('forget_me_not'),
      lod2: null,
      wind: {
        flexibility: 0.88,
        flutter: 0.38,
        petalSubsurface: 0.24,
        leafSubsurface: 0.14,
        petalRoughness: 0.65,
        castShadowLod0: false,
      },
      bands: {
        lod01: [5.5, 8.0],
        fadeOut: [14.0, 20.0],
      },
      rule: {
        count: 3060,
        seed: 1001,
        minRadius: 0.8,
        maxRadius: 34,
        minScale: 0.82,
        maxScale: 1.24,
        maxAltitude: 22,
        allowOnPath: false,
        habitatFn: (x, z, moisture) =>
          smoothstep(-0.16, 0.4, fbm2(x * 0.11 + 4.4, z * 0.11 + 11.2, 3)) * (0.4 + moisture * 0.6),
        strayChance: 0.2,
        colorFn: (rng, out) => out.setHSL(0.56 + (rng() - 0.5) * 0.03, 0.62 + rng() * 0.12, 0.66 + rng() * 0.1),
      },
    });

    this.registerProceduralSpecies({
      lod0: buildAlpineAsterSpecies(),
      lod1: buildFlowerLod1('aster'),
      lod2: buildFlowerLod2('aster'),
      wind: {
        flexibility: 0.86,
        flutter: 0.48,
        petalSubsurface: 0.26,
        leafSubsurface: 0.14,
        petalRoughness: 0.64,
        castShadowLod0: false,
      },
      bands: {
        lod01: [6.0, 8.5],
        lod12: [17.0, 22.0],
        fadeOut: [42.0, 52.0],
      },
      rule: {
        count: 2260,
        seed: 1101,
        minRadius: 1.8,
        maxRadius: 62,
        minScale: 0.75,
        maxScale: 1.24,
        maxAltitude: 32,
        allowOnPath: false,
        habitatFn: (x, z, moisture) =>
          smoothstep(-0.14, 0.42, fbm2(x * 0.08 - 9.8, z * 0.08 - 16.4, 3)) * (0.5 + (1 - moisture) * 0.5),
        strayChance: 0.17,
        colorFn: (rng, out) => out.setHSL(0.75 + (rng() - 0.5) * 0.045, 0.5 + rng() * 0.14, 0.6 + rng() * 0.1),
      },
    });

    // ------------------------------------------------------------------------
    // 4. OPTIMIZED POLY HAVEN CC0 KTX2+MESHOPT BOTANICAL ASSETS (LOD0 + LOD1)
    // ------------------------------------------------------------------------
    if (loaderCtx) {
      this.readyPromise = this.loadOptimizedPolyHavenSpecies(loaderCtx);
    } else {
      this.readyPromise = Promise.resolve();
    }
  }

  private async loadOptimizedPolyHavenSpecies(loaderCtx: OptimizedLoaderContext): Promise<void> {
    const specs: Array<{
      id: string;
      targetHeight: number;
      maxSpread: number;
      maxVariants: number;
      flexibility: number;
      flutter: number;
      subsurface: number;
      tint: string;
      normalScale?: number;
      roughnessMin?: number;
      matteFoliage?: boolean;
      lod01: readonly [number, number];
      fadeOut: readonly [number, number];
      rule: Omit<PlacementRule, 'colorFn'>;
    }> = [
      {
        id: 'grass_medium_01',
        targetHeight: 0.36,
        maxSpread: 0.4,
        maxVariants: 3,
        flexibility: 1.18,
        flutter: 0.42,
        subsurface: 0.22,
        tint: '#dce8cc',
        matteFoliage: true,
        lod01: [5.0, 7.5],
        fadeOut: [13.5, 19.0],
        rule: {
          count: 1850,
          seed: 2101,
          minRadius: 0,
          maxRadius: 34,
          minScale: 0.72,
          maxScale: 1.24,
          maxAltitude: 24,
          allowOnPath: true,
          habitatFn: (_x, _z, moisture) => 0.8 + moisture * 0.2,
        },
      },
      {
        id: 'grass_medium_02',
        targetHeight: 0.28,
        maxSpread: 0.34,
        maxVariants: 2,
        flexibility: 1.24,
        flutter: 0.38,
        subsurface: 0.22,
        tint: '#d4e2c2',
        matteFoliage: true,
        lod01: [5.0, 7.5],
        fadeOut: [13.5, 19.0],
        rule: {
          count: 1650,
          seed: 2102,
          minRadius: 0,
          maxRadius: 32,
          minScale: 0.68,
          maxScale: 1.2,
          maxAltitude: 24,
          allowOnPath: true,
          habitatFn: () => 0.88,
        },
      },
      {
        id: 'dandelion_01',
        targetHeight: 0.22,
        maxSpread: 0.24,
        maxVariants: 2,
        flexibility: 0.82,
        flutter: 0.35,
        subsurface: 0.16,
        tint: '#cfd6c5',
        lod01: [5.5, 8.0],
        fadeOut: [14.0, 19.0],
        rule: {
          count: 576,
          seed: 2103,
          minRadius: 1.0,
          maxRadius: 34,
          minScale: 0.78,
          maxScale: 1.15,
          maxAltitude: 24,
          allowOnPath: false,
          habitatFn: (x, z) => smoothstep(-0.2, 0.38, fbm2(x * 0.09 + 6.2, z * 0.09 - 3.9, 3)),
          strayChance: 0.1,
        },
      },
      {
        id: 'celandine_01',
        targetHeight: 0.2,
        maxSpread: 0.24,
        maxVariants: 2,
        flexibility: 0.85,
        flutter: 0.32,
        subsurface: 0.16,
        tint: '#d0d7c7',
        lod01: [5.5, 8.0],
        fadeOut: [14.0, 19.0],
        rule: {
          count: 576,
          seed: 2104,
          minRadius: 1.0,
          maxRadius: 34,
          minScale: 0.78,
          maxScale: 1.15,
          maxAltitude: 23,
          allowOnPath: false,
          habitatFn: (x, z, moisture) =>
            smoothstep(-0.18, 0.4, fbm2(x * 0.1 - 8.1, z * 0.1 + 7.4, 3)) * (0.45 + moisture * 0.55),
          strayChance: 0.08,
        },
      },
      {
        id: 'flower_gazania',
        targetHeight: 0.2,
        maxSpread: 0.22,
        maxVariants: 2,
        flexibility: 0.78,
        flutter: 0.32,
        subsurface: 0.16,
        tint: '#d4d5c8',
        lod01: [6.0, 8.5],
        fadeOut: [14.5, 20.0],
        rule: {
          count: 576,
          seed: 2106,
          minRadius: 1.5,
          maxRadius: 36,
          minScale: 0.78,
          maxScale: 1.15,
          maxAltitude: 24,
          allowOnPath: false,
          habitatFn: (x, z, moisture) =>
            smoothstep(-0.15, 0.42, fbm2(x * 0.08 - 4.7, z * 0.08 - 11.2, 3)) * (0.55 + (1 - moisture) * 0.45),
          strayChance: 0.08,
        },
      },
      {
        id: 'flower_ursinia',
        targetHeight: 0.24,
        maxSpread: 0.24,
        maxVariants: 2,
        flexibility: 0.9,
        flutter: 0.38,
        subsurface: 0.18,
        tint: '#d5d4c8',
        lod01: [6.0, 8.5],
        fadeOut: [14.5, 20.0],
        rule: {
          count: 576,
          seed: 2107,
          minRadius: 1.5,
          maxRadius: 36,
          minScale: 0.78,
          maxScale: 1.16,
          maxAltitude: 25,
          allowOnPath: false,
          habitatFn: (x, z, moisture) =>
            smoothstep(-0.14, 0.44, fbm2(x * 0.075 + 16.4, z * 0.075 - 8.2, 3)) * (0.6 + (1 - moisture) * 0.4),
          strayChance: 0.08,
        },
      },
      {
        id: 'shrub_sorrel_01',
        targetHeight: 0.22,
        maxSpread: 0.28,
        maxVariants: 2,
        flexibility: 0.65,
        flutter: 0.24,
        subsurface: 0.16,
        tint: '#d8e5c6',
        matteFoliage: true,
        lod01: [5.5, 8.0],
        fadeOut: [14.0, 19.5],
        rule: {
          count: 520,
          seed: 2109,
          minRadius: 1.5,
          maxRadius: 38,
          minScale: 0.75,
          maxScale: 1.25,
          maxAltitude: 26,
          allowOnPath: false,
          habitatFn: (x, z, moisture) =>
            smoothstep(-0.16, 0.42, fbm2(x * 0.085 + 3.7, z * 0.085 + 9.2, 3)) * (0.5 + moisture * 0.5),
          strayChance: 0.07,
        },
      },
      {
        id: 'shrub_03',
        targetHeight: 0.58,
        maxSpread: 0.75,
        maxVariants: 2,
        flexibility: 0.42,
        flutter: 0.16,
        subsurface: 0.16,
        tint: '#97aa78',
        normalScale: 0.3,
        lod01: [8.0, 11.5],
        fadeOut: [24.0, 32.0],
        rule: {
          count: 240,
          seed: 2110,
          minRadius: 7.5,
          maxRadius: 68,
          minScale: 0.75,
          maxScale: 1.45,
          maxAltitude: 32,
          allowOnPath: false,
          habitatFn: (x, z, _m, slope) =>
            smoothstep(-0.04, 0.46, fbm2(x * 0.055 + 18.2, z * 0.055 - 11.4, 3)) * (0.6 + slope * 0.8),
          strayChance: 0.04,
        },
      },
      {
        id: 'fern_02',
        targetHeight: 0.46,
        maxSpread: 0.56,
        maxVariants: 2,
        flexibility: 0.72,
        flutter: 0.3,
        subsurface: 0.18,
        tint: '#8ba36a',
        normalScale: 0.3,
        lod01: [6.5, 9.5],
        fadeOut: [18.0, 25.0],
        rule: {
          count: 320,
          seed: 2108,
          minRadius: 5.5,
          maxRadius: 58,
          minScale: 0.75,
          maxScale: 1.25,
          maxAltitude: 28,
          allowOnPath: false,
          habitatFn: (x, z, moisture, slope) =>
            smoothstep(-0.08, 0.45, fbm2(x * 0.07 - 15.2, z * 0.07 + 18.1, 3)) *
            (0.35 + moisture * 0.45 + smoothstep(0.05, 0.24, slope) * 0.2),
          strayChance: 0.05,
        },
      },
    ];

    await Promise.all(
      specs.map(async (spec) => {
        const lod0Bands = new THREE.Vector4(-1, -1, spec.lod01[0], spec.lod01[1]);
        const lod1Bands = new THREE.Vector4(
          spec.lod01[0],
          spec.lod01[1],
          spec.fadeOut[0],
          spec.fadeOut[1],
        );
        const { lod0: vars0, lod1: vars1 }: { lod0: LoadedBotanicalVariant[]; lod1: LoadedBotanicalVariant[] } =
          await loadPairedBotanicalVariants(
            loaderCtx.gltfLoader,
            `/models/botanical-opt/${spec.id}_lod0.glb`,
            `/models/botanical-opt/${spec.id}_lod1.glb`,
            {
              shared: this.sharedUniforms,
              targetHeight: spec.targetHeight,
              maxSpread: spec.maxSpread,
              maxVariants: spec.maxVariants,
              flexibility: spec.flexibility,
              flutter: spec.flutter,
              subsurface: spec.subsurface,
              tint: spec.tint,
              normalScale: spec.normalScale,
              roughnessMin: spec.roughnessMin,
              matteFoliage: spec.matteFoliage,
              lod0Bands,
              lod1Bands,
            },
          );

        if (vars0.length === 0) return;

        const perVariantCount = Math.max(24, Math.floor(spec.rule.count / vars0.length));
        vars0.forEach((v0, idx) => {
          const v1 = vars1[idx] ?? vars1[0] ?? v0;
          this.geometriesToDispose.push(v0.geometry, v1.geometry);
          this.materialsToDispose.push(v0.material, v1.material);

          const m0 = new THREE.InstancedMesh(v0.geometry, v0.material, perVariantCount);
          const m1 = new THREE.InstancedMesh(v1.geometry, v1.material, perVariantCount);
          m0.receiveShadow = true;
          m1.receiveShadow = true;
          m0.frustumCulled = false;
          m1.frustumCulled = false;
          m0.count = 0;
          m1.count = 0;
          this.group.add(m0, m1);

          const bucketId = this.buckets.length;
          this.buckets.push({
            id: bucketId,
            lod0MaxDist: spec.lod01[1],
            lod1MinDist: spec.lod01[0],
            lod1MaxDist: spec.fadeOut[1],
            lod2MinDist: 0,
            lod2MaxDist: 0,
            lod0Meshes: [m0],
            lod1Meshes: [m1],
            lod2Meshes: [],
            lod0Count: 0,
            lod1Count: 0,
            lod2Count: 0,
            lod0ShadowEligible: false,
            useInstanceColors: false,
            useLeafColors: false,
          });

          this.populateChunksForBucket(bucketId, {
            ...spec.rule,
            count: perVariantCount,
            seed: spec.rule.seed + idx * 37,
            colorFn: (_rng, out) => out.setRGB(1, 1, 1),
          });
        });
      }),
    );

    this.chunkList = Array.from(this.chunks.values());
    this.forceRecull = true;
  }

  private createGrassLodMaterial(
    wind: { flexibility: number; flutter: number; subsurface: number },
    lodBands: THREE.Vector4,
  ): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      map: this.texSuite.grass.map,
      normalMap: this.texSuite.grass.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 0.14,
      side: THREE.DoubleSide,
    });
    applyBotanicalWindShader(mat, {
      shared: this.sharedUniforms,
      flexibility: wind.flexibility,
      flutter: wind.flutter,
      subsurface: wind.subsurface,
      useSwayAttribute: true,
      useInstanceColor: true,
      lodBands,
    });
    this.materialsToDispose.push(mat);
    return mat;
  }

  private registerSingleMeshSpecies(opts: {
    lod0Geo: THREE.BufferGeometry;
    lod1Geo: THREE.BufferGeometry;
    lod2Geo: THREE.BufferGeometry;
    wind: { flexibility: number; flutter: number; subsurface: number };
    bands: LodBandSpec;
    rule: PlacementRule;
  }): void {
    const { lod01, lod12, fadeOut } = opts.bands;
    const band0 = new THREE.Vector4(-1, -1, lod01[0], lod01[1]);
    const l1End = lod12 ?? fadeOut;
    const band1 = new THREE.Vector4(lod01[0], lod01[1], l1End[0], l1End[1]);
    const band2 = new THREE.Vector4(l1End[0], l1End[1], fadeOut[0], fadeOut[1]);

    const mat0 = this.createGrassLodMaterial(opts.wind, band0);
    const mat1 = this.createGrassLodMaterial(opts.wind, band1);
    const mat2 = this.createGrassLodMaterial(opts.wind, band2);

    const cap = opts.rule.count;
    const m0 = new THREE.InstancedMesh(opts.lod0Geo, mat0, cap);
    const m1 = new THREE.InstancedMesh(opts.lod1Geo, mat1, cap);
    const m2 = new THREE.InstancedMesh(opts.lod2Geo, mat2, cap);
    const white = new THREE.Color(1, 1, 1);
    for (const m of [m0, m1, m2]) {
      m.setColorAt(0, white);
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
    }
    this.group.add(m0, m1, m2);

    const bucketId = this.buckets.length;
    this.buckets.push({
      id: bucketId,
      lod0MaxDist: lod01[1],
      lod1MinDist: lod01[0],
      lod1MaxDist: l1End[1],
      lod2MinDist: l1End[0],
      lod2MaxDist: fadeOut[1],
      lod0Meshes: [m0],
      lod1Meshes: [m1],
      lod2Meshes: [m2],
      lod0Count: 0,
      lod1Count: 0,
      lod2Count: 0,
      lod0ShadowEligible: false,
      useInstanceColors: true,
      useLeafColors: false,
    });

    this.populateChunksForBucket(bucketId, opts.rule);
    this.chunkList = Array.from(this.chunks.values());
  }

  private createSpeciesMaterials(
    wind: WindProfile,
    lodBands: THREE.Vector4,
    hasDisc: boolean,
  ): {
    petalMat: THREE.MeshStandardMaterial;
    leafMat: THREE.MeshStandardMaterial;
    discMat: THREE.MeshStandardMaterial | null;
  } {
    const petalMat = new THREE.MeshStandardMaterial({
      map: this.texSuite.petal.map,
      normalMap: this.texSuite.petal.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      roughnessMap: this.texSuite.petal.roughnessMap,
      roughness: Math.max(0.62, wind.petalRoughness),
      metalness: 0.0,
      envMapIntensity: 0.16,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    applyBotanicalWindShader(petalMat, {
      shared: this.sharedUniforms,
      flexibility: wind.flexibility,
      flutter: wind.flutter,
      subsurface: wind.petalSubsurface,
      useSwayAttribute: true,
      useInstanceColor: true,
      lodBands,
    });

    const leafMat = new THREE.MeshStandardMaterial({
      map: this.texSuite.leaf.map,
      normalMap: this.texSuite.leaf.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: this.texSuite.leaf.roughnessMap,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.12,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    applyBotanicalWindShader(leafMat, {
      shared: this.sharedUniforms,
      flexibility: wind.flexibility,
      flutter: wind.flutter * 0.25,
      subsurface: wind.leafSubsurface,
      useSwayAttribute: true,
      useInstanceColor: true,
      lodBands,
    });

    this.materialsToDispose.push(petalMat, leafMat);

    let discMat: THREE.MeshStandardMaterial | null = null;
    if (hasDisc) {
      discMat = new THREE.MeshStandardMaterial({
        map: this.texSuite.disc.map,
        normalMap: this.texSuite.disc.normalMap,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.8,
        metalness: 0.0,
        vertexColors: true,
      });
      applyBotanicalWindShader(discMat, {
        shared: this.sharedUniforms,
        flexibility: wind.flexibility,
        flutter: wind.flutter * 0.2,
        subsurface: 0.12,
        useSwayAttribute: true,
        useInstanceColor: false,
        lodBands,
      });
      this.materialsToDispose.push(discMat);
    }

    return { petalMat, leafMat, discMat };
  }

  private buildSpeciesLodGroup(
    specGeo: BotanicalSpeciesGeometry,
    mats: {
      petalMat: THREE.MeshStandardMaterial;
      leafMat: THREE.MeshStandardMaterial;
      discMat: THREE.MeshStandardMaterial | null;
    },
    cap: number,
    castShadow: boolean,
  ): THREE.InstancedMesh[] {
    const white = new THREE.Color(1, 1, 1);
    const petals = new THREE.InstancedMesh(specGeo.petals, mats.petalMat, cap);
    const foliage = new THREE.InstancedMesh(specGeo.foliage, mats.leafMat, cap);
    petals.setColorAt(0, white);
    foliage.setColorAt(0, white);
    petals.castShadow = castShadow;
    foliage.castShadow = castShadow;
    petals.receiveShadow = true;
    foliage.receiveShadow = true;
    petals.frustumCulled = false;
    foliage.frustumCulled = false;
    petals.count = 0;
    foliage.count = 0;
    this.group.add(petals, foliage);
    this.geometriesToDispose.push(specGeo.petals, specGeo.foliage);

    const out: THREE.InstancedMesh[] = [petals, foliage];
    if (specGeo.disc && mats.discMat) {
      const discInst = new THREE.InstancedMesh(specGeo.disc, mats.discMat, cap);
      discInst.instanceMatrix = petals.instanceMatrix;
      discInst.receiveShadow = true;
      discInst.frustumCulled = false;
      discInst.count = 0;
      this.group.add(discInst);
      this.geometriesToDispose.push(specGeo.disc);
      out.push(discInst);
    }
    return out;
  }

  private registerProceduralSpecies(opts: {
    lod0: BotanicalSpeciesGeometry;
    lod1: BotanicalSpeciesGeometry | null;
    lod2: BotanicalSpeciesGeometry | null;
    wind: WindProfile;
    bands: LodBandSpec;
    rule: PlacementRule;
  }): void {
    const { lod01, lod12, fadeOut } = opts.bands;
    const cap = opts.rule.count;
    const castLod0 = opts.wind.castShadowLod0 && this.quality === 'high';

    const band0 = opts.lod1
      ? new THREE.Vector4(-1, -1, lod01[0], lod01[1])
      : new THREE.Vector4(-1, -1, fadeOut[0], fadeOut[1]);
    const mats0 = this.createSpeciesMaterials(opts.wind, band0, Boolean(opts.lod0.disc));
    const lod0Meshes = this.buildSpeciesLodGroup(opts.lod0, mats0, cap, castLod0);

    const hasLod2 = Boolean(opts.lod2 && lod12);
    const l1Out = hasLod2 && lod12 ? lod12 : fadeOut;

    let lod1Meshes: THREE.InstancedMesh[] = [];
    if (opts.lod1) {
      const band1 = new THREE.Vector4(lod01[0], lod01[1], l1Out[0], l1Out[1]);
      const mats1 = this.createSpeciesMaterials(opts.wind, band1, Boolean(opts.lod1.disc));
      lod1Meshes = this.buildSpeciesLodGroup(opts.lod1, mats1, cap, false);
    }

    let lod2Meshes: THREE.InstancedMesh[] = [];
    if (opts.lod2 && lod12) {
      const band2 = new THREE.Vector4(lod12[0], lod12[1], fadeOut[0], fadeOut[1]);
      const mats2 = this.createSpeciesMaterials(opts.wind, band2, Boolean(opts.lod2.disc));
      lod2Meshes = this.buildSpeciesLodGroup(opts.lod2, mats2, cap, false);
    }

    const bucketId = this.buckets.length;
    this.buckets.push({
      id: bucketId,
      lod0MaxDist: opts.lod1 ? lod01[1] : fadeOut[1],
      lod1MinDist: opts.lod1 ? lod01[0] : 0,
      lod1MaxDist: opts.lod1 ? l1Out[1] : 0,
      lod2MinDist: hasLod2 && lod12 ? lod12[0] : 0,
      lod2MaxDist: hasLod2 ? fadeOut[1] : 0,
      lod0Meshes,
      lod1Meshes,
      lod2Meshes,
      lod0Count: 0,
      lod1Count: 0,
      lod2Count: 0,
      lod0ShadowEligible: opts.wind.castShadowLod0,
      useInstanceColors: true,
      useLeafColors: true,
    });

    this.populateChunksForBucket(bucketId, opts.rule);
    this.chunkList = Array.from(this.chunks.values());
  }

  private populateChunksForBucket(bucketId: number, rule: PlacementRule): void {
    const rng = mulberry32(rule.seed);
    const dummy = new THREE.Object3D();
    const pColor = new THREE.Color();
    const lColor = new THREE.Color();

    // Group placements temporarily by spatial chunk key
    const tempByChunk = new Map<
      string,
      { cx: number; cz: number; minY: number; maxY: number; mats: number[]; pCols: number[]; lCols: number[] }
    >();

    let placed = 0;
    let guard = 0;
    const maxAttempts = rule.count * 15;

    while (placed < rule.count && guard < maxAttempts) {
      guard++;
      const angle = rng() * Math.PI * 2;
      const u = rng();
      const span = rule.maxRadius - rule.minRadius;
      const distBias = u < 0.7 ? Math.pow(rng(), 0.76) * 0.52 : rng();
      const radius = rule.minRadius + distBias * span;

      const x = Math.cos(angle) * radius;
      // Center radial bias between the walking corridor (z=10..-2.1) and mailbox/far-side meadow (z=-4.2..-14)
      // so front-side and opposite-side flower densities match naturally without adding extra instances.
      const z = Math.sin(angle) * radius - 1.5;

      const pathFactor = getPathFactor(x, z);
      if (!rule.allowOnPath && rng() > pathFactor) continue;
      if (Math.hypot(x, z + 4.2) < 0.45) continue;

      const y = getTerrainHeight(x, z);
      if (y > rule.maxAltitude) continue;

      const [, ny] = getTerrainNormal(x, z, 0.8);
      const slope = 1 - Math.max(0, ny);
      if (slope > 0.42) continue;

      const moisture = fbm2(x * 0.032 + 5.2, z * 0.032 - 3.8, 3) * 0.5 + 0.5;
      const microCluster = fbm2(x * 0.26 + 3.7, z * 0.26 - 5.1, 2) * 0.5 + 0.5;
      const baseAffinity = rule.habitatFn(x, z, moisture, slope);
      // Subtle organic sub-drift clustering reduces uniform procedural scattering without leaving gaps
      const affinity = rule.allowOnPath ? baseAffinity : baseAffinity * (0.88 + microCluster * 0.24);
      const stray = rule.strayChance ?? 0.05;
      if (rng() > affinity && rng() > stray) continue;

      let s = rule.minScale + rng() * (rule.maxScale - rule.minScale);
      if (rule.allowOnPath && pathFactor < 0.6) {
        s *= 0.42 + pathFactor * 0.58;
      } else if (!rule.allowOnPath) {
        // Subtle organic cluster rhythm: fuller blooms near drift hearts, smaller younger strays at edges
        s *= (0.90 + 0.20 * Math.min(1, Math.max(0, baseAffinity))) * (0.94 + microCluster * 0.12);
      }

      dummy.position.set(x, y - 0.022, z);
      dummy.rotation.set((rng() - 0.5) * 0.30, rng() * Math.PI * 2, (rng() - 0.5) * 0.30);
      dummy.scale.set(s * (0.88 + rng() * 0.26), s * (0.82 + rng() * 0.40), s * (0.88 + rng() * 0.26));
      dummy.updateMatrix();

      rule.colorFn(rng, pColor);
      // Slight per-stem foliage warmth/value breakup prevents uniform green stems in close-ups
      lColor.setHSL(0.23 + (rng() - 0.5) * 0.06, 0.33 + rng() * 0.14, 0.66 + rng() * 0.28);

      const cx = Math.floor(x / CHUNK_SIZE);
      const cz = Math.floor(z / CHUNK_SIZE);
      const key = `${cx},${cz}`;
      let entry = tempByChunk.get(key);
      if (!entry) {
        entry = { cx, cz, minY: y, maxY: y, mats: [], pCols: [], lCols: [] };
        tempByChunk.set(key, entry);
      }
      entry.minY = Math.min(entry.minY, y);
      entry.maxY = Math.max(entry.maxY, y);
      for (let m = 0; m < 16; m++) entry.mats.push(dummy.matrix.elements[m]);
      entry.pCols.push(pColor.r, pColor.g, pColor.b);
      entry.lCols.push(lColor.r, lColor.g, lColor.b);

      if (rule.recordHotspots && this.flowerHotspots.length < 56 && Math.hypot(x, z - 4) < 22) {
        this.flowerHotspots.push(new THREE.Vector3(x, y + 0.54, z));
      }

      placed++;
    }

    for (const [key, entry] of tempByChunk) {
      let chunk = this.chunks.get(key);
      if (!chunk) {
        const centerX = (entry.cx + 0.5) * CHUNK_SIZE;
        const centerZ = (entry.cz + 0.5) * CHUNK_SIZE;
        const centerY = (entry.minY + entry.maxY) * 0.5 + 0.4;
        const center = new THREE.Vector3(centerX, centerY, centerZ);
        const radius = Math.hypot(CHUNK_SIZE * 0.5, CHUNK_SIZE * 0.5, (entry.maxY - entry.minY) * 0.5 + 1.5);
        chunk = {
          key,
          center,
          sphere: new THREE.Sphere(center, radius),
          buckets: new Map(),
        };
        this.chunks.set(key, chunk);
      }
      chunk.buckets.set(bucketId, {
        matrices: new Float32Array(entry.mats),
        pColors: new Float32Array(entry.pCols),
        lColors: new Float32Array(entry.lCols),
        count: entry.pCols.length / 3,
      });
    }
  }

  public setQuality(quality: QualityTier): void {
    if (this.quality === quality) return;
    this.quality = quality;
    this.sharedUniforms.uSimpleWind.value = quality === 'low' ? 1 : 0;
    for (const b of this.buckets) {
      if (b.lod0ShadowEligible) {
        for (const m of b.lod0Meshes) {
          m.castShadow = quality === 'high';
        }
      }
    }
    this.forceRecull = true;
  }

  /**
   * Streams visible spatial chunks into LOD0/LOD1/LOD2 InstancedMeshes whenever
   * the camera moves, rotates, or changes quality tier.
   */
  public update(
    time: number,
    walkerPos: THREE.Vector3 | null,
    camera?: THREE.PerspectiveCamera,
  ): void {
    this.sharedUniforms.uTime.value = time;
    if (walkerPos) {
      this.walkerPos.lerp(walkerPos, 0.22);
      this.sharedUniforms.uWalkerActive.value = THREE.MathUtils.lerp(
        this.sharedUniforms.uWalkerActive.value,
        1.0,
        0.14,
      );
    } else {
      this.sharedUniforms.uWalkerActive.value = THREE.MathUtils.lerp(
        this.sharedUniforms.uWalkerActive.value,
        0.0,
        0.08,
      );
    }

    if (!camera || this.chunkList.length === 0) return;

    // Continuous GPU camera position drives frame-exact Bayer crossfades without chunk pops
    if (this.sharedUniforms.uCameraPos) {
      this.sharedUniforms.uCameraPos.value.copy(camera.position);
    }

    // Re-stream CPU chunks when camera moves >0.62m (above idle sway, inside 1.0m broadphase pad) or turns >2.5 deg
    const moved = this.lastCamPos.distanceToSquared(camera.position) > 0.38;
    const rotated = 1 - Math.abs(this.lastCamQuat.dot(camera.quaternion)) > 0.00025;
    if (!this.forceRecull && !moved && !rotated && this.lastQuality === this.quality) {
      return;
    }

    this.lastCamPos.copy(camera.position);
    this.lastCamQuat.copy(camera.quaternion);
    this.lastQuality = this.quality;
    this.forceRecull = false;

    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const distScale = this.quality === 'high' ? 1.0 : this.quality === 'medium' ? 0.82 : 0.56;
    const stride = this.quality === 'high' ? 1 : this.quality === 'medium' ? 2 : 3;

    for (const b of this.buckets) {
      b.lod0Count = 0;
      b.lod1Count = 0;
      b.lod2Count = 0;
    }

    for (let c = 0; c < this.chunkList.length; c++) {
      const chunk = this.chunkList[c];
      if (!this.frustum.intersectsSphere(chunk.sphere)) continue;

      const centerDist = chunk.center.distanceTo(camera.position);
      const minDist = Math.max(0, centerDist - chunk.sphere.radius);
      const maxDist = centerDist + chunk.sphere.radius;

      for (const [bucketId, data] of chunk.buckets) {
        const b = this.buckets[bucketId];
        const in0 =
          b.lod0Meshes.length > 0 && minDist <= b.lod0MaxDist * distScale + CHUNK_BROADPHASE_PAD;
        const in1 =
          b.lod1Meshes.length > 0 &&
          maxDist >= b.lod1MinDist * distScale - CHUNK_BROADPHASE_PAD &&
          minDist <= b.lod1MaxDist * distScale + CHUNK_BROADPHASE_PAD;
        const in2 =
          b.lod2Meshes.length > 0 &&
          maxDist >= b.lod2MinDist * distScale - CHUNK_BROADPHASE_PAD &&
          minDist <= b.lod2MaxDist * distScale + CHUNK_BROADPHASE_PAD;

        if (in0) {
          b.lod0Count += this.appendChunkInstances(b.lod0Meshes, data, b.lod0Count, b, 1);
        }
        if (in1) {
          b.lod1Count += this.appendChunkInstances(b.lod1Meshes, data, b.lod1Count, b, stride);
        }
        if (in2) {
          b.lod2Count += this.appendChunkInstances(b.lod2Meshes, data, b.lod2Count, b, stride);
        }
      }
    }

    for (const b of this.buckets) {
      this.commitBucketCounts(b.lod0Meshes, b.lod0Count);
      this.commitBucketCounts(b.lod1Meshes, b.lod1Count);
      this.commitBucketCounts(b.lod2Meshes, b.lod2Count);
    }
  }

  private appendChunkInstances(
    targetMeshes: THREE.InstancedMesh[],
    data: { matrices: Float32Array; pColors: Float32Array; lColors: Float32Array; count: number },
    baseOffset: number,
    bucket: SpeciesBucket,
    stride: number,
  ): number {
    const cap = targetMeshes[0].instanceMatrix.count;
    if (stride === 1) {
      const take = Math.min(data.count, cap - baseOffset);
      if (take <= 0) return 0;
      (targetMeshes[0].instanceMatrix.array as Float32Array).set(
        data.matrices.subarray(0, take * 16),
        baseOffset * 16,
      );
      if (bucket.useInstanceColors && targetMeshes[0].instanceColor) {
        (targetMeshes[0].instanceColor.array as Float32Array).set(
          data.pColors.subarray(0, take * 3),
          baseOffset * 3,
        );
      }
      if (targetMeshes.length > 1) {
        (targetMeshes[1].instanceMatrix.array as Float32Array).set(
          data.matrices.subarray(0, take * 16),
          baseOffset * 16,
        );
        if (bucket.useLeafColors && targetMeshes[1].instanceColor) {
          (targetMeshes[1].instanceColor.array as Float32Array).set(
            data.lColors.subarray(0, take * 3),
            baseOffset * 3,
          );
        }
      }
      return take;
    }

    let added = 0;
    const mArr = targetMeshes[0].instanceMatrix.array as Float32Array;
    const mArr2 = targetMeshes.length > 1 ? (targetMeshes[1].instanceMatrix.array as Float32Array) : null;
    for (let i = 0; i < data.count && baseOffset + added < cap; i += stride) {
      const dst = baseOffset + added;
      mArr.set(data.matrices.subarray(i * 16, (i + 1) * 16), dst * 16);
      if (bucket.useInstanceColors && targetMeshes[0].instanceColor) {
        (targetMeshes[0].instanceColor.array as Float32Array).set(
          data.pColors.subarray(i * 3, (i + 1) * 3),
          dst * 3,
        );
      }
      if (mArr2) {
        mArr2.set(data.matrices.subarray(i * 16, (i + 1) * 16), dst * 16);
        if (bucket.useLeafColors && targetMeshes[1].instanceColor) {
          (targetMeshes[1].instanceColor.array as Float32Array).set(
            data.lColors.subarray(i * 3, (i + 1) * 3),
            dst * 3,
          );
        }
      }
      added++;
    }
    return added;
  }

  private commitBucketCounts(meshes: THREE.InstancedMesh[], count: number): void {
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      m.count = count;
      if (count > 0) {
        m.instanceMatrix.clearUpdateRanges();
        m.instanceMatrix.addUpdateRange(0, count * 16);
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) {
          m.instanceColor.clearUpdateRanges();
          m.instanceColor.addUpdateRange(0, count * 3);
          m.instanceColor.needsUpdate = true;
        }
      }
    }
  }

  public dispose(): void {
    this.texSuite.dispose();
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
  }
}
