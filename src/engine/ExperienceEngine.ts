import * as THREE from 'three';
import {
  BloomEffect,
  EffectComposer,
  EffectPass,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import type { EngineCallbacks, ExperiencePhase, QualityTier } from '../types/experience';
import { clamp, getTerrainHeight, getWalkPathCenterX, lerp, smoothstep } from './noise';
import { SpaceScene } from './SpaceScene';
import { CloudDescentScene } from './CloudDescentScene';
import { ValleyTerrain } from './ValleyTerrain';
import { MeadowFoliage } from './MeadowFoliage';
import { LivingNature } from './LivingNature';
import { LetterboxProp } from './LetterboxProp';
import { AudioEngine, type AudioEnvironment } from './AudioEngine';
import { createOptimizedGltfLoader, type OptimizedLoaderContext } from './polyHavenLoader';
import { AtmosphericVeilEffect } from './AtmosphericVeilEffect';

export class ExperienceEngine {
  private readonly container: HTMLElement;
  private readonly callbacks: EngineCallbacks;

  private contextLost = false;
  private contextLostCount = 0;
  private readonly quality: QualityTier = 'high';

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private highEffectPass: EffectPass | null = null;
  private liteEffectPass: EffectPass | null = null;
  private readonly veilEffect: AtmosphericVeilEffect;
  private readonly bloomEffect: BloomEffect;
  private readonly vignetteEffect: VignetteEffect;
  private readonly toneMappingEffect: ToneMappingEffect;
  private readonly fog: THREE.FogExp2;

  // Low golden-hour orange sunset sun near the mountain ridge horizon (~6.6 deg elevation)
  private readonly sunDir = new THREE.Vector3(-0.46, 0.115, -0.88).normalize();
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly sky: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;

  private readonly loaderCtx: OptimizedLoaderContext;
  private readonly spaceScene: SpaceScene;
  private readonly cloudScene: CloudDescentScene;
  private readonly valleyGroup = new THREE.Group();
  private readonly valleyTerrain: ValleyTerrain;
  private readonly meadowFoliage: MeadowFoliage;
  private readonly livingNature: LivingNature;
  private readonly letterbox: LetterboxProp;
  public readonly audio = new AudioEngine();

  private pmremEnv: THREE.WebGLRenderTarget | null = null;
  private phase: ExperiencePhase = 'loading';
  private phaseElapsed = 0;
  private totalTime = 0;
  private rafId = 0;
  private lastTimestamp = 0;
  private pixelRatio: number;

  // Benchmark Telemetry (dev inspect only, zero-allocation circular buffers)
  private fpsTimer = 0;
  private debugCameraPose: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;
  private startingJourney = false;
  private readonly isInspectMode =
    import.meta.env.DEV &&
    (window.location.search.includes('inspect=') || window.location.search.includes('bench='));
  private readonly initStartMs = performance.now();
  private sceneInitMs = 0;
  private valleyShaderCompileMs = 0;
  private valleyCompiled = false;
  private readonly metricCap = 72;
  private readonly frameTimesRing = new Float64Array(72);
  private readonly cpuTimesRing = new Float64Array(72);
  private metricWriteIdx = 0;
  private metricCount = 0;
  private phaseMaxFrameMs = 0;
  private lastSceneCalls = 0;
  private lastSceneTris = 0;

  // Camera overview, authoritative mailbox master pose & walking anchors
  private readonly valleyOverviewPos: THREE.Vector3;
  private readonly valleyOverviewLook: THREE.Vector3;
  private readonly mailboxMasterPos = new THREE.Vector3();
  private readonly mailboxMasterLook = new THREE.Vector3();
  private hasMailboxMasterPose = false;
  private readonly walkStartPos = new THREE.Vector3();
  private readonly walkEndPos = new THREE.Vector3();
  private walkHeadPos = new THREE.Vector3();
  private lastStepPhase = 0;
  private stepIsLeft = false;

  // Interactive camera free-look state
  private dragYawTarget = 0;
  private dragPitchTarget = 0;
  private dragYaw = 0;
  private dragPitch = 0;
  private hoverNormX = 0;
  private hoverNormY = 0;
  private hoverYaw = 0;
  private hoverPitch = 0;
  private welcomeParallaxX = 0;
  private welcomeParallaxY = 0;
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pointerDownX = 0;
  private pointerDownY = 0;

  // Letterbox & letter animation tracking
  private letterboxOpenProgress = 0;
  private letterExtractProgress = 0;
  private viewingValleyFromMailbox = false;
  private mailboxValleyBlend = 0;
  private readonly letterboxStartCamPos = new THREE.Vector3();
  private readonly letterboxStartLook = new THREE.Vector3();
  private readonly endingStartCamPos = new THREE.Vector3();
  private readonly endingStartLook = new THREE.Vector3();
  private readonly currentLookAt = new THREE.Vector3();
  private readonly scratchVecA = new THREE.Vector3();
  private readonly scratchVecB = new THREE.Vector3();
  private readonly scratchVecC = new THREE.Vector3();
  private readonly scratchVecD = new THREE.Vector3();
  private readonly scratchSunProj = new THREE.Vector3();
  private readonly scratchCamFwd = new THREE.Vector3();
  private readonly scratchColorA = new THREE.Color();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private readonly spaceBgColor = new THREE.Color('#02040a');
  private readonly atmoSkyColor = new THREE.Color('#3468ad');
  private readonly valleyFogColor = new THREE.Color('#b48d7e');
  private readonly cloudFogColor = new THREE.Color('#b8c6db');
  private readonly gpuRenderer: string;
  private readonly gpuVendor: string;

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    // 1. WebGLRenderer (Tone mapping delegated to pmndrs ToneMappingEffect for single-pass HDR)
    this.renderer = new THREE.WebGLRenderer({
      antialias: false, // MSAA handled inside HalfFloat EffectComposer
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    container.appendChild(this.renderer.domElement);

    const gl = this.renderer.getContext();
    const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
    this.gpuRenderer = String(
      dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    this.gpuVendor = String(
      dbgInfo ? gl.getParameter(dbgInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    );

    // 2. Scene & Camera
    this.scene = new THREE.Scene();
    this.scene.background = this.spaceBgColor.clone();
    this.fog = new THREE.FogExp2('#c48f7b', 0);
    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.35, 2200);

    // 3. Physically-Inspired Burnt-Orange Golden-Hour Sunset Sky Dome & PMREM IBL
    this.sky = this.createSunsetSkyDome(1800);
    this.sky.visible = false;
    this.scene.add(this.sky);
    this.bakeSkyEnvironment();

    // 4. Valley Lighting (warm amber-orange sunset key + open twilight periwinkle skylight)
    this.hemiLight = new THREE.HemisphereLight('#92aae0', '#5e4933', 1.18);
    this.sunLight = new THREE.DirectionalLight('#ff9e52', 3.05);
    this.sunLight.position.copy(this.sunDir).multiplyScalar(180);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 360;
    const shadowBound = 24;
    this.sunLight.shadow.camera.left = -shadowBound;
    this.sunLight.shadow.camera.right = shadowBound;
    this.sunLight.shadow.camera.top = shadowBound;
    this.sunLight.shadow.camera.bottom = -shadowBound;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.018;
    this.valleyGroup.add(this.hemiLight, this.sunLight, this.sunLight.target);
    this.sunLight.target.position.set(0, 0, -2);

    // 5. Loading Manager + KTX2/Meshopt Optimized Loader
    const manager = new THREE.LoadingManager();
    manager.onProgress = (_url, loaded, total) => {
      const pct = total > 0 ? Math.round((loaded / total) * 85) : 50;
      this.callbacks.onLoadProgress(pct, 'Preparing planetary atmosphere...');
    };
    manager.onLoad = () => {
      void Promise.all([this.valleyTerrain.readyPromise, this.meadowFoliage.readyPromise]).then(() => {
        this.sceneInitMs = Math.round(performance.now() - this.initStartMs);
        this.precompileAllShaders();
        this.callbacks.onLoadProgress(100, 'Ready');
        const inspectMode = import.meta.env.DEV
          ? new URLSearchParams(window.location.search).get('inspect')
          : null;
        if (inspectMode) {
          this.applyInspectPreset(inspectMode);
          return;
        }
        if (this.phase === 'loading') {
          this.setPhase('welcome');
        }
      });
    };
    manager.onError = (url) => {
      console.warn('Asset load warning:', url);
    };

    this.loaderCtx = createOptimizedGltfLoader(this.renderer, manager);

    // 6. Build Scene Layers
    this.callbacks.onLoadProgress(10, 'Charting distant stars & Earth...');
    this.spaceScene = new SpaceScene(manager, this.pixelRatio, 8500);
    this.scene.add(this.spaceScene.group);

    this.callbacks.onLoadProgress(32, 'Sculpting volumetric clouds...');
    this.cloudScene = new CloudDescentScene(this.sunDir);
    this.cloudScene.group.visible = false;
    this.scene.add(this.cloudScene.group);

    this.callbacks.onLoadProgress(55, 'Forming alpine valley & botanical meadow...');
    this.valleyTerrain = new ValleyTerrain(this.quality, this.sunDir, this.loaderCtx);
    this.meadowFoliage = new MeadowFoliage(this.quality, this.sunDir, this.loaderCtx);
    this.livingNature = new LivingNature(this.quality, this.meadowFoliage.flowerHotspots, this.pixelRatio);
    this.letterbox = new LetterboxProp('');

    this.valleyGroup.add(
      this.valleyTerrain.group,
      this.meadowFoliage.group,
      this.livingNature.group,
      this.letterbox.group,
    );
    this.valleyGroup.visible = false;
    this.scene.add(this.valleyGroup);

    // 7. Scenic Human-Crest Valley Reveal & Walking Anchors (intimate panoramic depth, not aerial)
    const overlookX = 0.68;
    const overlookZ = 11.4;
    this.valleyOverviewPos = new THREE.Vector3(
      overlookX,
      getTerrainHeight(overlookX, overlookZ) + 2.25,
      overlookZ,
    );
    this.valleyOverviewLook = new THREE.Vector3(0, getTerrainHeight(0, -10) + 1.72, -10);

    // Extended meadow walk (~12.1 m vs prior 7.5 m, +61%) preserving ~1.21 m/s natural pace
    const startZ = 10.0;
    const startX = getWalkPathCenterX(startZ);
    this.walkStartPos.set(startX, getTerrainHeight(startX, startZ) + 1.62, startZ);

    const endZ = -2.1;
    const endX = getWalkPathCenterX(endZ);
    this.walkEndPos.set(endX, getTerrainHeight(endX, endZ) + 1.62, endZ);
    this.walkHeadPos.copy(this.walkStartPos);

    // 8. pmndrs Post-Processing Pipeline (Single Merged EffectPass, zero software MSAA penalty)
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 0,
    });
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.veilEffect = new AtmosphericVeilEffect();
    this.bloomEffect = new BloomEffect({
      // Standard Kawase blur avoids HalfFloat mipmapBlur NaN-propagation 1-frame blackouts on D3D11 ANGLE
      mipmapBlur: false,
      luminanceThreshold: 1.55,
      luminanceSmoothing: 0.24,
      intensity: 0.08,
    });
    this.vignetteEffect = new VignetteEffect({ offset: 0.44, darkness: 0.2 });
    this.toneMappingEffect = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });

    this.highEffectPass = new EffectPass(
      this.camera,
      this.veilEffect,
      this.bloomEffect,
      this.vignetteEffect,
      this.toneMappingEffect,
    );
    this.liteEffectPass = new EffectPass(
      this.camera,
      this.veilEffect,
      this.vignetteEffect,
      this.toneMappingEffect,
    );

    this.composer.autoRenderToScreen = false;
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.highEffectPass);
    this.composer.addPass(this.liteEffectPass);
    this.highEffectPass.enabled = true;
    this.highEffectPass.renderToScreen = true;
    this.liteEffectPass.enabled = false;
    this.liteEffectPass.renderToScreen = false;

    // 9. Attach Listeners & Start Render Loop
    this.bindEvents();
    if (import.meta.env.DEV) {
      (window as unknown as Record<string, unknown>).__meadowDebug = {
        jumpToValley: () => this.setPhase('valley_ready'),
        getStats: () => this.buildStatsPayload(),
      };
    }
    this.lastTimestamp = performance.now();
    this.animate(this.lastTimestamp);
  }

  private createSunsetSkyDome(radius: number): THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial> {
    const geo = new THREE.SphereGeometry(radius, 48, 32);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uSunDir: { value: this.sunDir.clone().normalize() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        varying vec3 vWorldDir;

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, -0.15, 1.0);
          float elev = smoothstep(-0.04, 0.72, h);

          // Rich alpine golden-hour gradient: deep apricot-orange horizon -> warm peach -> dusty mauve -> twilight slate-blue zenith
          vec3 horizonCol = vec3(0.95, 0.42, 0.16);
          vec3 midLowCol  = vec3(0.88, 0.52, 0.30);
          vec3 midHighCol = vec3(0.56, 0.44, 0.56);
          vec3 zenithCol  = vec3(0.18, 0.25, 0.46);

          vec3 col = mix(horizonCol, midLowCol, smoothstep(0.0, 0.16, h));
          col = mix(col, midHighCol, smoothstep(0.12, 0.38, h));
          col = mix(col, zenithCol, smoothstep(0.32, 0.85, h));

          // Azimuthal warmth wrapping around the setting sun (kept HDR-balanced, zero whiteout)
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float broadGlow = pow(sunDot, 3.0) * (1.0 - elev * 0.65);
          float tightAura = pow(sunDot, 22.0);
          float sunDisc = smoothstep(0.9978, 0.9992, sunDot);

          col += vec3(0.52, 0.21, 0.05) * broadGlow;
          col += vec3(0.68, 0.34, 0.11) * tightAura;
          col = mix(col, vec3(1.55, 1.12, 0.68), sunDisc);

          // Subtle soft horizon dusk haze band right behind the mountain silhouettes
          float lowerBand = 1.0 - smoothstep(-0.02, 0.09, h);
          col = mix(col, vec3(0.76, 0.38, 0.22), lowerBand * 0.45);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    return new THREE.Mesh(geo, mat);
  }

  private bakeSkyEnvironment(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    const envSky = this.createSunsetSkyDome(100);
    envScene.add(envSky);

    this.pmremEnv = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = this.pmremEnv.texture;
    this.scene.environmentIntensity = 0.44;

    envSky.geometry.dispose();
    envSky.material.dispose();
    pmrem.dispose();
  }

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
    this.contextLostCount++;
    console.warn('WebGL context lost (#%d)', this.contextLostCount);
  };

  private handleContextRestored = (): void => {
    this.contextLost = false;
    this.valleyCompiled = false;
    this.precompileAllShaders();
  };

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    const dom = this.renderer.domElement;
    dom.addEventListener('webglcontextlost', this.handleContextLost, false);
    dom.addEventListener('webglcontextrestored', this.handleContextRestored, false);
    dom.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
  }

  private handleResize = (): void => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height, false);
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.isDragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.hoverNormX = ((e.clientX / Math.max(1, width)) - 0.5) * 2;
    this.hoverNormY = ((e.clientY / Math.max(1, height)) - 0.5) * 2;

    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    if (this.canFreeLook()) {
      const sensitivity = e.pointerType === 'touch' ? 0.0048 : 0.0034;
      this.dragYawTarget -= dx * sensitivity;
      this.dragPitchTarget = clamp(this.dragPitchTarget - dy * sensitivity, -0.78, 0.85);
    }
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    this.isDragging = false;

    const moveDist = Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY);
    if (
      moveDist < 8 &&
      this.phase === 'envelope_ready' &&
      !this.viewingValleyFromMailbox &&
      this.mailboxValleyBlend < 0.12
    ) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      const hits = this.raycaster.intersectObjects(this.letterbox.interactiveTargets, true);
      if (hits.length > 0) {
        this.openLetter();
      }
    }
  };

  private canFreeLook(): boolean {
    return (
      this.phase === 'valley_ready' ||
      this.phase === 'walking' ||
      this.phase === 'letterbox_ready' ||
      this.phase === 'envelope_ready' ||
      (this.phase === 'ending' && this.phaseElapsed >= 1.6)
    );
  }

  private applyInspectPreset(mode: string): void {
    if (mode === 'welcome') {
      this.setPhase('welcome');
      return;
    }
    if (mode === 'space') {
      this.setPhase('space');
      this.phaseElapsed = 3.2;
      return;
    }
    if (mode === 'clouds') {
      this.setPhase('clouds');
      this.phaseElapsed = 2.4;
      return;
    }
    if (mode === 'clouds_high') {
      this.setPhase('clouds');
      this.phaseElapsed = 1.05;
      return;
    }
    if (mode === 'clouds_exit') {
      this.setPhase('clouds');
      this.phaseElapsed = 4.3;
      return;
    }
    if (mode === 'walking') {
      this.setPhase('walking');
      this.phaseElapsed = 2.2;
      return;
    }
    if (mode === 'letterbox') {
      this.captureMailboxMasterPose();
      this.setPhase('letterbox_ready');
      return;
    }

    this.setPhase('valley_ready');
    if (mode === 'eye') {
      const py = getTerrainHeight(0.25, 8.5);
      const ly = getTerrainHeight(0, -2.0);
      this.debugCameraPose = {
        pos: new THREE.Vector3(0.25, py + 1.52, 8.5),
        look: new THREE.Vector3(0, ly + 1.05, -2.0),
      };
    } else if (mode === 'macro1') {
      const py = getTerrainHeight(1.45, 5.95);
      const ly = getTerrainHeight(2.25, 5.15);
      this.debugCameraPose = {
        pos: new THREE.Vector3(1.45, py + 0.44, 5.95),
        look: new THREE.Vector3(2.25, ly + 0.28, 5.15),
      };
    } else if (mode === 'macro2') {
      const py = getTerrainHeight(-2.15, 3.2);
      const ly = getTerrainHeight(-2.7, 2.5);
      this.debugCameraPose = {
        pos: new THREE.Vector3(-2.15, py + 0.48, 3.2),
        look: new THREE.Vector3(-2.7, ly + 0.36, 2.5),
      };
    } else if (mode === 'sunset') {
      const py = getTerrainHeight(4.0, 26.0);
      this.debugCameraPose = {
        pos: new THREE.Vector3(4.0, py + 4.8, 26.0),
        look: new THREE.Vector3(-46.0, getTerrainHeight(-46.0, -180.0) + 32.0, -180.0),
      };
    } else if (mode === 'foothills') {
      const py = getTerrainHeight(-34.0, -32.0);
      this.debugCameraPose = {
        pos: new THREE.Vector3(-34.0, py + 12.0, -32.0),
        look: new THREE.Vector3(18.0, getTerrainHeight(18.0, -105.0) + 8.0, -105.0),
      };
    }
  }

  private precompileAllShaders(): void {
    if (this.valleyCompiled) return;
    const prevSpace = this.spaceScene.group.visible;
    const prevClouds = this.cloudScene.group.visible;
    const prevValley = this.valleyGroup.visible;
    const prevSky = this.sky.visible;
    const prevFog = this.scene.fog;
    const prevPos = this.camera.position.clone();
    const prevQuat = this.camera.quaternion.clone();

    const t0 = performance.now();

    // 1. Warm space pass (fog = null)
    this.spaceScene.group.visible = true;
    this.cloudScene.group.visible = false;
    this.valleyGroup.visible = false;
    this.sky.visible = false;
    this.scene.fog = null;
    this.spaceScene.update(0, 0, 0.25, this.camera);
    this.renderer.compile(this.scene, this.camera);

    // 2. Warm clouds + full valley + shadow map + FogExp2 shader variants BEFORE welcome fades in
    this.spaceScene.group.visible = false;
    this.cloudScene.group.visible = true;
    this.valleyGroup.visible = true;
    this.sky.visible = true;
    this.fog.color.copy(this.valleyFogColor);
    this.fog.density = 0.00046;
    this.scene.fog = this.fog;

    this.cloudScene.updateDescent(0, 0.62, this.camera, this.valleyOverviewPos, this.valleyOverviewLook);
    this.camera.position.copy(this.valleyOverviewPos);
    this.camera.lookAt(this.valleyOverviewLook);
    this.camera.updateMatrixWorld();
    this.valleyTerrain.update(0);
    this.meadowFoliage.update(0, null, this.camera);
    this.livingNature.update(0, this.valleyOverviewPos);
    this.veilEffect.setVeil(0.05, 0);
    this.veilEffect.setCinematicAtmosphere(0.4, 0.62, 0.3, 1.0);

    this.renderer.compile(this.scene, this.camera);
    // Warm post-processing FBOs, EffectPass shaders, shadow map, and GPU instance buffers while loading overlay is active
    this.composer.render(0);

    this.valleyShaderCompileMs = Math.round(performance.now() - t0);
    this.valleyCompiled = true;

    this.veilEffect.setVeil(0, 0);
    this.veilEffect.setCinematicAtmosphere(0.4, 0.62, 0, 0);
    this.scene.fog = prevFog;
    this.spaceScene.group.visible = prevSpace;
    this.cloudScene.group.visible = prevClouds;
    this.valleyGroup.visible = prevValley;
    this.sky.visible = prevSky;
    this.camera.position.copy(prevPos);
    this.camera.quaternion.copy(prevQuat);
    this.camera.updateMatrixWorld();
    this.meadowFoliage.update(0, null, this.camera);

    // Clear startup compile spike from runtime frame telemetry window
    this.metricWriteIdx = 0;
    this.metricCount = 0;
    this.phaseMaxFrameMs = 0;
    this.lastTimestamp = performance.now();
  }

  private setPhase(next: ExperiencePhase): void {
    this.phase = next;
    this.phaseElapsed = 0;
    this.phaseMaxFrameMs = 0;
    this.metricWriteIdx = 0;
    this.metricCount = 0;
    this.callbacks.onPhaseChange(next);
  }

  public async startJourney(visitorName: string): Promise<void> {
    if (this.phase !== 'welcome' || this.startingJourney) return;
    this.startingJourney = true;
    try {
      this.welcomeParallaxX = this.hoverNormX * 0.45;
      this.welcomeParallaxY = -this.hoverNormY * 0.45;
      this.letterbox.setVisitorName(visitorName);
      await this.audio.init();
      if (this.phase === 'welcome') {
        this.setPhase('space');
      }
    } finally {
      this.startingJourney = false;
    }
  }

  public startWalking(): void {
    if (this.phase !== 'valley_ready') return;
    this.debugCameraPose = null;
    this.viewingValleyFromMailbox = false;
    this.mailboxValleyBlend = 0;
    this.dragYawTarget = 0;
    this.dragPitchTarget = 0;
    this.lastStepPhase = 0;
    this.setPhase('walking');
  }

  public setMailboxValleyView(active: boolean): void {
    if (this.phase !== 'letterbox_ready' && this.phase !== 'envelope_ready') return;
    if (this.viewingValleyFromMailbox === active) return;
    this.viewingValleyFromMailbox = active;
    this.dragYawTarget = 0;
    this.dragPitchTarget = 0;
  }

  private captureMailboxMasterPose(): void {
    const endX = this.walkEndPos.x;
    const endZ = this.walkEndPos.z;
    this.mailboxMasterPos.set(endX, getTerrainHeight(endX, endZ) + 1.62, endZ);
    this.mailboxMasterLook.copy(this.letterbox.getBasePosition());
    this.mailboxMasterLook.y += 1.22;
    this.hasMailboxMasterPose = true;
  }

  public checkLetterbox(): void {
    if (this.phase !== 'letterbox_ready') return;
    if (!this.hasMailboxMasterPose) {
      this.captureMailboxMasterPose();
    }
    this.letterboxStartCamPos.copy(this.camera.position);
    this.letterboxStartLook.copy(this.currentLookAt);
    this.viewingValleyFromMailbox = false;
    this.mailboxValleyBlend = 0;
    this.dragYawTarget = 0;
    this.dragPitchTarget = 0;
    this.audio.playLetterboxOpen();
    this.setPhase('letterbox_opening');
  }

  public openLetter(): void {
    if (this.phase !== 'envelope_ready') return;
    if (this.viewingValleyFromMailbox || this.mailboxValleyBlend > 0.12) return;
    this.audio.playPaperUnfold();
    this.setPhase('letter_extracting');
  }

  public closeLetter(): void {
    if (this.phase !== 'letter_open') return;
    this.viewingValleyFromMailbox = false;
    this.mailboxValleyBlend = 0;
    this.letterExtractProgress = 0;
    this.letterbox.updateAnimation(1, 0, this.totalTime);
    this.setPhase('envelope_ready');
  }

  public finishLetter(): void {
    if (this.phase !== 'letter_open') return;
    if (!this.hasMailboxMasterPose) {
      this.captureMailboxMasterPose();
    }
    this.endingStartCamPos.copy(this.camera.position);
    this.endingStartLook.copy(this.currentLookAt);
    this.viewingValleyFromMailbox = false;
    this.mailboxValleyBlend = 0;
    this.dragYaw = 0;
    this.dragYawTarget = 0;
    this.dragPitch = 0;
    this.dragPitchTarget = 0;
    this.hoverYaw = 0;
    this.hoverPitch = 0;
    this.setPhase('ending');
  }

  public returnToValleyFromEnding(): void {
    if (this.phase !== 'ending') return;
    if (!this.hasMailboxMasterPose) {
      this.captureMailboxMasterPose();
    }
    this.viewingValleyFromMailbox = false;
    this.mailboxValleyBlend = 0;
    this.dragYaw = 0;
    this.dragYawTarget = 0;
    this.dragPitch = 0;
    this.dragPitchTarget = 0;
    this.hoverYaw = 0;
    this.hoverPitch = 0;
    this.debugCameraPose = null;
    this.camera.position.copy(this.mailboxMasterPos);
    this.currentLookAt.copy(this.mailboxMasterLook);
    this.camera.lookAt(this.currentLookAt);
    this.setPhase('letterbox_ready');
  }

  public replayJourney(): void {
    if (this.phase === 'loading') return;
    this.startingJourney = false;
    this.debugCameraPose = null;
    this.hasMailboxMasterPose = false;
    this.mailboxMasterPos.set(0, 0, 0);
    this.mailboxMasterLook.set(0, 0, 0);
    this.endingStartCamPos.set(0, 0, 0);
    this.endingStartLook.set(0, 0, 0);
    this.viewingValleyFromMailbox = false;
    this.mailboxValleyBlend = 0;
    this.dragYaw = 0;
    this.dragYawTarget = 0;
    this.dragPitch = 0;
    this.dragPitchTarget = 0;
    this.hoverYaw = 0;
    this.hoverPitch = 0;
    this.welcomeParallaxX = 0;
    this.welcomeParallaxY = 0;
    this.lastStepPhase = 0;
    this.stepIsLeft = false;
    this.letterboxOpenProgress = 0;
    this.letterExtractProgress = 0;
    this.letterbox.reset(this.totalTime);
    this.veilEffect.setVeil(0, 0);
    this.audio.resetForReplay();
    this.meadowFoliage.update(this.totalTime, null, this.camera);
    this.setPhase('welcome');
  }

  public setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  private buildStatsPayload() {
    const n = this.metricCount;
    const sorted = n > 0 ? Array.from(this.frameTimesRing.subarray(0, n)).sort((a, b) => a - b) : [];
    const p95Ms =
      n > 0 ? sorted[Math.min(n - 1, Math.floor(n * 0.95))] : 16.6;
    const p99Ms =
      n > 0 ? sorted[Math.min(n - 1, Math.floor(n * 0.99))] : 16.6;
    const avgMs = n > 0 ? sorted.reduce((acc, v) => acc + v, 0) / n : 16.6;

    let cpuSum = 0;
    for (let i = 0; i < n; i++) cpuSum += this.cpuTimesRing[i];
    const avgCpuMs = n > 0 ? cpuSum / n : 0;

    let activeObjs = 0;
    this.scene.traverseVisible(() => {
      activeObjs++;
    });

    return {
      phase: this.phase,
      quality: this.quality,
      avgFps: Math.round(1000 / Math.max(0.1, avgMs)),
      low1PctFps: p99Ms > 0 ? Math.round(1000 / p99Ms) : 0,
      avgFrameMs: Number(avgMs.toFixed(1)),
      p95FrameMs: Number(p95Ms.toFixed(1)),
      maxFrameMs: Number(this.phaseMaxFrameMs.toFixed(1)),
      avgCpuMs: Number(avgCpuMs.toFixed(1)),
      calls: this.lastSceneCalls,
      tris: this.lastSceneTris,
      geoms: this.renderer.info.memory.geometries,
      texs: this.renderer.info.memory.textures,
      gpu: this.gpuRenderer,
      vendor: this.gpuVendor,
      estTexMB: Math.round(this.renderer.info.memory.textures * 0.8),
      activeObjs,
      initMs: this.sceneInitMs,
      compileMs: this.valleyShaderCompileMs,
      contextLostCount: this.contextLostCount,
      dpr: Number(this.pixelRatio.toFixed(2)),
    };
  }

  private animate = (timestamp: number): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const rawDt = (timestamp - this.lastTimestamp) / 1000;
    this.lastTimestamp = timestamp;
    const dt = Math.min(rawDt, 0.05);

    this.totalTime += dt;
    this.phaseElapsed += dt;

    // Telemetry window flush (quality permanently locked to HIGH; faster flush during dev bench)
    this.fpsTimer += rawDt;
    const flushInterval = this.isInspectMode ? 0.65 : 2.2;
    const flushStats = this.fpsTimer >= flushInterval;
    if (flushStats) {
      this.fpsTimer = 0;
    }

    const damp = 1 - Math.exp(-6.5 * dt);
    this.dragYaw = lerp(this.dragYaw, this.dragYawTarget, damp);
    this.dragPitch = lerp(this.dragPitch, this.dragPitchTarget, damp);

    const allowHoverLook = this.canFreeLook() && !this.isDragging;
    const targetHoverX = allowHoverLook ? -this.hoverNormX * 0.42 : 0;
    const targetHoverY = allowHoverLook ? -this.hoverNormY * 0.22 : 0;
    this.hoverYaw = lerp(this.hoverYaw, targetHoverX, 1 - Math.exp(-4.2 * dt));
    this.hoverPitch = lerp(this.hoverPitch, targetHoverY, 1 - Math.exp(-4.2 * dt));

    const frameStart = performance.now();
    this.updateSceneState(dt);

    if (this.valleyGroup.visible && !this.valleyCompiled) {
      this.valleyCompiled = true;
      const t0 = performance.now();
      this.renderer.compile(this.scene, this.camera);
      this.valleyShaderCompileMs = Math.round(performance.now() - t0);
    }

    if (this.contextLost) return;

    const renderCurrentPass = () => {
      // Bypass multi-pass FBO composer only during loading/welcome; keep composer active
      // seamlessly across the entire space -> clouds -> valley sequence to avoid mid-flight hitches.
      const useDirectFastPath = this.phase === 'loading' || this.phase === 'welcome';
      if (useDirectFastPath) {
        this.renderer.setRenderTarget(null);
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.0;
        this.renderer.render(this.scene, this.camera);
        this.renderer.toneMapping = THREE.NoToneMapping;
      } else {
        this.renderer.toneMapping = THREE.NoToneMapping;
        this.composer.render(dt);
      }
    };

    if (this.isInspectMode) {
      this.renderer.info.autoReset = false;
      this.renderer.info.reset();
      renderCurrentPass();
      this.lastSceneCalls = this.renderer.info.render.calls;
      this.lastSceneTris = this.renderer.info.render.triangles;
      this.renderer.info.autoReset = true;
    } else {
      renderCurrentPass();
    }

    const cpuRenderMs = performance.now() - frameStart;
    if (this.isInspectMode) {
      const frameMs = rawDt > 0 ? rawDt * 1000 : cpuRenderMs;
      this.frameTimesRing[this.metricWriteIdx] = frameMs;
      this.cpuTimesRing[this.metricWriteIdx] = cpuRenderMs;
      this.metricWriteIdx = (this.metricWriteIdx + 1) % this.metricCap;
      if (this.metricCount < this.metricCap) this.metricCount++;
      if (frameMs > this.phaseMaxFrameMs) this.phaseMaxFrameMs = frameMs;

      if (this.metricCount >= 6 && flushStats) {
        this.container.setAttribute('data-stats', JSON.stringify(this.buildStatsPayload()));
      }
    }
  };

  private updateSceneState(dt: number): void {
    let audioEnv: AudioEnvironment = 'space';
    let cloudImmersion = 0;
    let nearestBeeDist = 999;
    let nearestBeePan = 0;
    let dreamFocus = 0;
    let cloudVeil = 0;

    if (this.phase === 'loading' || this.phase === 'welcome') {
      this.spaceScene.group.visible = true;
      this.cloudScene.group.visible = false;
      this.valleyGroup.visible = false;
      this.sky.visible = false;
      this.scene.fog = null;
      this.scene.background = this.spaceBgColor;

      this.spaceScene.update(
        this.totalTime,
        dt,
        0,
        this.camera,
        this.hoverNormX * 0.45,
        -this.hoverNormY * 0.45,
      );
      audioEnv = 'space';
    } else if (this.phase === 'space') {
      const duration = 8.8;
      const progress = clamp(this.phaseElapsed / duration, 0, 1);

      this.spaceScene.group.visible = true;
      this.valleyGroup.visible = false;
      this.sky.visible = false;
      this.scene.fog = null;

      // Smoothly damp out Welcome mouse parallax so Space launch has zero camera snap
      const parallaxDecay = Math.exp(-2.2 * dt);
      this.welcomeParallaxX *= parallaxDecay;
      this.welcomeParallaxY *= parallaxDecay;

      const { atmosphericScatter, cloudEntryOpacity } = this.spaceScene.update(
        this.totalTime,
        dt,
        progress,
        this.camera,
        this.welcomeParallaxX,
        this.welcomeParallaxY,
      );

      this.scratchColorA.copy(this.spaceBgColor).lerp(this.atmoSkyColor, atmosphericScatter * 0.85);
      this.scratchColorA.lerp(this.cloudFogColor, cloudEntryOpacity * 0.72);
      this.scene.background = this.scratchColorA;

      // Exact veil continuity with CloudDescentScene entryVeil (~0.14) for zero flash/brightness jump
      cloudVeil = cloudEntryOpacity * 0.14;
      this.cloudScene.group.visible = false;
      cloudImmersion = cloudEntryOpacity * 0.14;
      audioEnv = progress > 0.78 ? 'clouds' : 'space';

      if (progress >= 1) {
        this.setPhase('clouds');
      }
    } else if (this.phase === 'clouds') {
      const duration = 6.2;
      const progress = clamp(this.phaseElapsed / duration, 0, 1);

      this.spaceScene.group.visible = false;
      this.cloudScene.group.visible = true;
      this.valleyGroup.visible = progress > 0.2;
      this.sky.visible = true;
      this.scene.background = null;

      const { cloudImmersion: imm, valleyRevealFactor } = this.cloudScene.updateDescent(
        this.totalTime,
        progress,
        this.camera,
        this.valleyOverviewPos,
        this.valleyOverviewLook,
      );
      cloudImmersion = imm;

      this.fog.color.copy(this.cloudFogColor).lerp(this.valleyFogColor, valleyRevealFactor);
      this.fog.density = lerp(0.0021, 0.00046, valleyRevealFactor) + imm * 0.00045;
      this.scene.fog = this.fog;

      cloudVeil = imm;
      if (this.valleyGroup.visible) {
        this.valleyTerrain.update(this.totalTime);
        this.meadowFoliage.update(this.totalTime, null, this.camera);
        this.livingNature.update(this.totalTime, this.camera.position);
      }

      audioEnv = progress > 0.74 ? 'valley' : 'clouds';

      if (progress >= 1) {
        this.currentLookAt.copy(this.valleyOverviewLook);
        this.setPhase('valley_reveal');
      }
    } else {
      this.spaceScene.group.visible = false;
      this.cloudScene.group.visible = true;
      this.cloudScene.updateSkyClouds(this.totalTime);
      this.valleyGroup.visible = true;
      this.sky.visible = true;
      this.scene.background = null;

      this.fog.color.copy(this.valleyFogColor);
      this.fog.density = 0.00046;
      this.scene.fog = this.fog;

      this.valleyTerrain.update(this.totalTime);
      const beeAudio = this.livingNature.update(this.totalTime, this.camera.position);
      nearestBeeDist = beeAudio.nearestBeeDist;
      nearestBeePan = beeAudio.nearestBeePan;
      audioEnv =
        this.phase === 'walking'
          ? 'walking'
          : this.phase === 'letter_open' || this.phase === 'letter_extracting'
            ? 'letter'
            : 'valley';

      if (this.phase === 'valley_reveal') {
        const t = smoothstep(0, 2.2, this.phaseElapsed);
        // Smoothly ramp gentle human-scale breathing sway and free-look weight into valley_ready
        this.scratchVecA.copy(this.valleyOverviewPos);
        this.scratchVecA.x += Math.sin(this.totalTime * 0.28) * 0.30 * t;
        this.scratchVecA.y += Math.cos(this.totalTime * 0.35) * 0.08 * t;
        this.camera.position.copy(this.scratchVecA);
        this.applyFreeLookOrientation(this.valleyOverviewPos, this.valleyOverviewLook, t);
        this.meadowFoliage.update(this.totalTime, null, this.camera);

        if (t >= 1) {
          this.setPhase('valley_ready');
        }
      } else if (this.phase === 'valley_ready') {
        if (this.debugCameraPose) {
          this.camera.position.copy(this.debugCameraPose.pos);
          this.camera.lookAt(this.debugCameraPose.look);
          this.meadowFoliage.update(this.totalTime, null, this.camera);
        } else {
          this.scratchVecA.copy(this.valleyOverviewPos);
          this.scratchVecA.x += Math.sin(this.totalTime * 0.28) * 0.30;
          this.scratchVecA.y += Math.cos(this.totalTime * 0.35) * 0.08;
          this.camera.position.copy(this.scratchVecA);

          this.applyFreeLookOrientation(this.valleyOverviewPos, this.valleyOverviewLook, 1.0);
          this.meadowFoliage.update(this.totalTime, null, this.camera);
        }
      } else if (this.phase === 'walking') {
        // Extended unhurried meadow stroll (~1.21 m/s over 12.1 m in 10.0 s)
        const walkDuration = 10.0;
        const rawT = clamp(this.phaseElapsed / walkDuration, 0, 1);

        // Quintic smootherstep for silky acceleration and deceleration
        const walkEase = rawT * rawT * rawT * (rawT * (rawT * 6 - 15) + 10);
        const descendT = smoothstep(0, 0.2, rawT);
        const pathZ = lerp(this.walkStartPos.z, this.walkEndPos.z, walkEase);
        const pathX = getWalkPathCenterX(pathZ);
        const terrainY = getTerrainHeight(pathX, pathZ);

        // Calm, organic walking rhythm with subtle heel-to-toe cadence (zero jarring bounce)
        const speedEnvelope = Math.sin(rawT * Math.PI);
        const strideFreq = 4.6;
        const bobPhase = this.phaseElapsed * strideFreq;
        const headBob = (Math.sin(bobPhase) * 0.011 + Math.sin(bobPhase * 2.0) * 0.0022) * speedEnvelope * descendT;
        const lateralSway = Math.cos(bobPhase * 0.5) * 0.0065 * speedEnvelope * descendT;
        const walkRoll = Math.sin(bobPhase * 0.5) * 0.0035 * speedEnvelope * descendT;

        const stepCycles = Math.floor(bobPhase / Math.PI);
        if (stepCycles > this.lastStepPhase && descendT > 0.55 && rawT < 0.93) {
          this.lastStepPhase = stepCycles;
          this.stepIsLeft = !this.stepIsLeft;
          this.audio.triggerFootstep(this.stepIsLeft);
        }

        const settleBreath = Math.sin(this.totalTime * 1.1) * 0.007 * smoothstep(0.82, 1.0, rawT);
        this.scratchVecA.set(pathX + lateralSway, terrainY + 1.62 + headBob + settleBreath, pathZ);
        this.walkHeadPos.lerpVectors(this.valleyOverviewPos, this.scratchVecA, descendT);
        this.camera.position.copy(this.walkHeadPos);

        const aheadZ = pathZ - 4.5;
        const aheadX = getWalkPathCenterX(aheadZ);
        this.scratchVecB.set(aheadX, getTerrainHeight(aheadX, aheadZ) + 1.48, aheadZ);
        this.scratchVecC.copy(this.letterbox.getBasePosition());
        this.scratchVecC.y += 1.22;
        this.scratchVecB.lerp(this.scratchVecC, smoothstep(0.72, 1.0, rawT));

        this.applyFreeLookOrientation(this.walkHeadPos, this.scratchVecB, 1.0);
        this.camera.rotation.z += walkRoll;
        this.meadowFoliage.update(this.totalTime, this.walkHeadPos, this.camera);

        if (rawT >= 1) {
          this.captureMailboxMasterPose();
          this.setPhase('letterbox_ready');
        }
      } else if (this.phase === 'letterbox_ready') {
        if (!this.hasMailboxMasterPose) {
          this.captureMailboxMasterPose();
        }
        const blendTarget = this.viewingValleyFromMailbox ? 1 : 0;
        this.mailboxValleyBlend = lerp(this.mailboxValleyBlend, blendTarget, 1 - Math.exp(-3.4 * dt));
        const vb = smoothstep(0, 1, this.mailboxValleyBlend);

        this.scratchVecA.copy(this.mailboxMasterPos);
        this.scratchVecC.set(
          this.valleyOverviewPos.x + Math.sin(this.totalTime * 0.28) * 0.30,
          this.valleyOverviewPos.y + Math.cos(this.totalTime * 0.35) * 0.08,
          this.valleyOverviewPos.z,
        );
        this.scratchVecA.lerp(this.scratchVecC, vb);
        this.camera.position.copy(this.scratchVecA);

        this.scratchVecB.copy(this.mailboxMasterLook).lerp(this.valleyOverviewLook, vb);
        this.applyFreeLookOrientation(this.scratchVecA, this.scratchVecB, 1.0);
        this.meadowFoliage.update(this.totalTime, vb < 0.25 ? this.scratchVecA : null, this.camera);
      } else if (this.phase === 'letterbox_opening') {
        const duration = 2.2;
        const t = clamp(this.phaseElapsed / duration, 0, 1);
        const glideEase = t * t * t * (t * (t * 6 - 15) + 10);

        const { camPos, lookAt } = this.letterbox.getViewPose(0.92, 1.32);
        this.camera.position.lerpVectors(this.letterboxStartCamPos, camPos, glideEase);
        this.currentLookAt.lerpVectors(this.letterboxStartLook, lookAt, glideEase);
        this.camera.lookAt(this.currentLookAt);

        this.letterboxOpenProgress = smoothstep(0.16, 0.96, t);
        this.letterbox.updateAnimation(this.letterboxOpenProgress, 0, this.totalTime);
        this.meadowFoliage.update(this.totalTime, this.camera.position, this.camera);

        if (t >= 1) {
          this.setPhase('envelope_ready');
        }
      } else if (this.phase === 'envelope_ready') {
        const blendTarget = this.viewingValleyFromMailbox ? 1 : 0;
        this.mailboxValleyBlend = lerp(this.mailboxValleyBlend, blendTarget, 1 - Math.exp(-3.4 * dt));
        const vb = smoothstep(0, 1, this.mailboxValleyBlend);

        const { camPos, lookAt } = this.letterbox.getViewPose(0.92, 1.32);
        this.scratchVecC.set(
          this.valleyOverviewPos.x + Math.sin(this.totalTime * 0.28) * 0.30,
          this.valleyOverviewPos.y + Math.cos(this.totalTime * 0.35) * 0.08,
          this.valleyOverviewPos.z,
        );
        this.scratchVecA.copy(camPos).lerp(this.scratchVecC, vb);
        this.scratchVecB.copy(lookAt).lerp(this.valleyOverviewLook, vb);
        this.camera.position.copy(this.scratchVecA);
        this.applyFreeLookOrientation(this.scratchVecA, this.scratchVecB, lerp(0.35, 1.0, vb));
        this.letterbox.updateAnimation(1, 0, this.totalTime);
        this.meadowFoliage.update(this.totalTime, vb < 0.25 ? camPos : null, this.camera);
      } else if (this.phase === 'letter_extracting') {
        const duration = 1.55;
        const t = clamp(this.phaseElapsed / duration, 0, 1);
        this.letterExtractProgress = t * t * t * (t * (t * 6 - 15) + 10);

        const { camPos, lookAt } = this.letterbox.getViewPose(0.84, 1.34);
        const camFollow = 1 - Math.exp(-4.8 * dt);
        this.camera.position.lerp(camPos, camFollow);
        this.currentLookAt.lerp(lookAt, camFollow);
        this.camera.lookAt(this.currentLookAt);

        this.letterbox.updateAnimation(1, this.letterExtractProgress, this.totalTime);
        this.meadowFoliage.update(this.totalTime, this.camera.position, this.camera);
        dreamFocus = smoothstep(0.32, 1.0, t);

        if (t >= 1) {
          this.setPhase('letter_open');
        }
      } else if (this.phase === 'letter_open') {
        const { camPos, lookAt } = this.letterbox.getViewPose(0.84, 1.34);
        this.camera.position.copy(camPos);
        this.camera.lookAt(lookAt);
        this.letterbox.updateAnimation(1, 1, this.totalTime);
        this.meadowFoliage.update(this.totalTime, camPos, this.camera);
        dreamFocus = 1.0;
      } else if (this.phase === 'ending') {
        // Smoothly return to the authoritative mailbox-side MASTER VIEWPOINT (no drift, no height change)
        const returnDuration = 1.6;
        const t = clamp(this.phaseElapsed / returnDuration, 0, 1);
        const ease = t * t * t * (t * (t * 6 - 15) + 10);
        const lookScale = smoothstep(1.5, 2.2, this.phaseElapsed);

        this.scratchVecA.lerpVectors(this.endingStartCamPos, this.mailboxMasterPos, ease);
        this.camera.position.copy(this.scratchVecA);

        this.scratchVecB.lerpVectors(this.endingStartLook, this.mailboxMasterLook, ease);
        if (lookScale > 0.001) {
          this.applyFreeLookOrientation(this.scratchVecA, this.scratchVecB, lookScale);
        } else {
          this.currentLookAt.copy(this.scratchVecB);
          this.camera.lookAt(this.currentLookAt);
        }
        this.meadowFoliage.update(this.totalTime, this.scratchVecA, this.camera);
        audioEnv = 'ending';
        dreamFocus = lerp(0.85, 0.0, ease);
      }
    }

    const uDream = this.veilEffect.uniforms.get('uDreamFocus');
    const prevDream = uDream ? (uDream.value as number) : 0;
    const nextDream = lerp(prevDream, dreamFocus, 1 - Math.exp(-6 * dt));
    this.veilEffect.setVeil(cloudVeil, nextDream);

    // Update single-pass golden-hour crepuscular rays & filmic split-tone (zero allocations)
    const inValley = this.valleyGroup.visible && this.phase !== 'clouds';
    if (inValley) {
      this.camera.getWorldDirection(this.scratchCamFwd);
      const sunDot = this.scratchCamFwd.dot(this.sunDir);
      this.scratchSunProj.copy(this.camera.position).addScaledVector(this.sunDir, 1000).project(this.camera);
      const sunU = this.scratchSunProj.x * 0.5 + 0.5;
      const sunV = this.scratchSunProj.y * 0.5 + 0.5;
      const edgeFade = 1.0 - smoothstep(0.62, 1.38, Math.max(Math.abs(this.scratchSunProj.x), Math.abs(this.scratchSunProj.y)));
      const forwardGate = smoothstep(0.18, 0.72, sunDot);
      const letterAtten = 1.0 - nextDream * 0.78;
      const rayStrength = 0.30 * forwardGate * edgeFade * letterAtten;
      this.veilEffect.setCinematicAtmosphere(sunU, sunV, rayStrength, 1.0 - nextDream * 0.55);
    } else {
      this.veilEffect.setCinematicAtmosphere(0.4, 0.62, 0, 0);
    }

    this.audio.update(audioEnv, this.totalTime, cloudImmersion, nearestBeeDist, nearestBeePan);
  }

  private applyFreeLookOrientation(
    origin: THREE.Vector3,
    baseTarget: THREE.Vector3,
    lookScale: number,
  ): void {
    this.scratchVecD.copy(baseTarget).sub(origin);
    const baseDist = Math.max(1, this.scratchVecD.length());
    const baseYaw = Math.atan2(-this.scratchVecD.x, -this.scratchVecD.z);
    const horizDist = Math.hypot(this.scratchVecD.x, this.scratchVecD.z);
    const basePitch = Math.atan2(this.scratchVecD.y, Math.max(0.001, horizDist));

    const totalYaw = baseYaw + (this.dragYaw + this.hoverYaw) * lookScale;
    const totalPitch = clamp(
      basePitch + (this.dragPitch + this.hoverPitch) * lookScale,
      -0.95,
      1.05,
    );

    this.scratchVecD.set(
      -Math.sin(totalYaw) * Math.cos(totalPitch),
      Math.sin(totalPitch),
      -Math.cos(totalYaw) * Math.cos(totalPitch),
    );

    this.currentLookAt.copy(origin).addScaledVector(this.scratchVecD, baseDist);
    this.camera.lookAt(this.currentLookAt);
  }

  public dispose(): void {
    if (import.meta.env.DEV) {
      delete (window as unknown as Record<string, unknown>).__meadowDebug;
    }
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);

    this.audio.dispose();
    this.spaceScene.dispose();
    this.cloudScene.dispose();
    this.valleyTerrain.dispose();
    this.meadowFoliage.dispose();
    this.livingNature.dispose();
    this.letterbox.dispose();
    this.loaderCtx.dispose();
    if (this.pmremEnv) this.pmremEnv.dispose();
    this.sky.geometry.dispose();
    this.sky.material.dispose();

    this.composer.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
