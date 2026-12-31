import * as THREE from 'three';
import { clamp, lerp, mulberry32, smoothstep } from './noise';
import { createSoftGlowTexture } from './textures';

export const EARTH_RADIUS = 100;

const STAR_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute vec3 aColor;
  attribute float aPhase;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vColor = aColor;
    float twinkle = 0.72 + 0.28 * sin(uTime * (1.2 + fract(aPhase) * 2.4) + aPhase * 6.2831);
    vAlpha = twinkle * uOpacity;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uPixelRatio * (520.0 / max(120.0, -mvPosition.z));
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const STAR_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d = length(uv) * 2.0;
    if (d > 1.0) discard;
    float core = exp(-d * d * 7.5);
    float halo = exp(-d * d * 2.1) * 0.45;
    float intensity = clamp(core + halo, 0.0, 1.0);
    gl_FragColor = vec4(vColor * (0.9 + core * 0.6), intensity * vAlpha);
  }
`;

const EARTH_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const EARTH_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uDayMap;
  uniform sampler2D uNightMap;
  uniform sampler2D uNormalMap;
  uniform sampler2D uSpecularMap;
  uniform sampler2D uCloudMap;
  uniform vec3 uSunDir;
  uniform float uCloudOffset;
  uniform float uDetailBoost;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  // Lightweight procedural detail hash for close orbital approach
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // Subtle relief perturbation from Earth normal map (stronger crispness on close approach)
    vec3 nTex = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
    vec3 upRef = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 T = normalize(cross(upRef, N));
    vec3 B = cross(N, T);
    vec3 perturbedN = normalize(N + (T * nTex.x + B * nTex.y) * (0.28 + 0.16 * uDetailBoost));

    float ndl = dot(perturbedN, L);
    float smoothDay = smoothstep(-0.14, 0.22, ndl);
    float diffuse = max(0.0, ndl);

    vec3 dayColor = texture2D(uDayMap, vUv).rgb;
    vec3 nightLights = texture2D(uNightMap, vUv).rgb;
    float oceanMask = texture2D(uSpecularMap, vUv).r;

    // Add fine coastal & terrain micro-texture during low-orbit descent
    if (uDetailBoost > 0.01) {
      float n1 = vnoise(vUv * 420.0);
      float n2 = vnoise(vUv * 1280.0);
      float micro = (n1 * 0.58 + n2 * 0.42) - 0.5;
      dayColor *= 1.0 + micro * 0.18 * uDetailBoost * (1.0 - oceanMask * 0.8);
    }

    // Cloud shadow cast onto Earth surface
    vec2 cloudShadowUv = vec2(fract(vUv.x + uCloudOffset - 0.0022), clamp(vUv.y - 0.0012, 0.0, 1.0));
    float cloudShadow = texture2D(uCloudMap, cloudShadowUv).a;
    float shadowFactor = mix(1.0, 0.58, cloudShadow);

    // Tight natural ocean sun specular glint (prevents washed-out glare)
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(perturbedN, H), 0.0), 96.0) * oceanMask * smoothDay * 0.42;
    vec3 sunTint = vec3(1.01, 0.98, 0.94);

    // Warm golden-amber scattering along twilight terminator
    float terminator = exp(-pow(ndl * 6.5, 2.0)) * 0.18;
    vec3 twilight = vec3(0.92, 0.42, 0.20) * terminator;

    // Balanced exposure to keep deserts and cloud edges rich without clipping
    vec3 litDay = dayColor * (diffuse * 0.92 * shadowFactor + 0.015) * sunTint + sunTint * spec * shadowFactor;
    vec3 darkSide = dayColor * 0.012 + nightLights * vec3(1.15, 0.85, 0.52) * (1.0 - smoothDay) * 1.35;

    // Restrained atmospheric Rayleigh veil near planetary limb
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.6);
    vec3 atmosScatter = mix(vec3(0.16, 0.48, 0.96), vec3(0.48, 0.72, 1.0), fresnel);
    vec3 color = mix(darkSide, litDay, smoothDay) + twilight;
    color = mix(color, atmosScatter * (0.22 + 0.75 * max(dot(N, L) + 0.2, 0.0)), fresnel * 0.48);

    gl_FragColor = vec4(color, 1.0);
  }
`;

const ATMOS_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const ATMOS_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uIntensity;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // BackSide sphere rim glow
    float rim = clamp(0.68 - dot(N, V), 0.0, 1.0);
    float halo = pow(rim, 3.2);
    float sunAlign = smoothstep(-0.35, 0.75, dot(-N, L));
    float forwardMie = pow(max(dot(-V, L), 0.0), 6.0) * 0.45;

    vec3 rayleighColor = vec3(0.32, 0.68, 1.0);
    vec3 sunsetGlow = vec3(1.0, 0.56, 0.28);
    float terminatorBand = exp(-pow((dot(-N, L) + 0.05) * 4.5, 2.0));
    vec3 finalCol = mix(rayleighColor, sunsetGlow, terminatorBand * 0.42);

    float alpha = halo * (0.18 + sunAlign * 0.92 + forwardMie) * uIntensity;
    gl_FragColor = vec4(finalCol * (1.15 + forwardMie), clamp(alpha, 0.0, 0.95));
  }
`;

export class SpaceScene {
  public readonly group = new THREE.Group();
  private readonly sunDir = new THREE.Vector3(0.68, 0.34, 0.65).normalize();

  private readonly starMaterial: THREE.ShaderMaterial;
  private readonly earthMesh: THREE.Mesh;
  private readonly earthMaterial: THREE.ShaderMaterial;
  private readonly cloudMesh: THREE.Mesh;
  private readonly atmosMaterial: THREE.ShaderMaterial;
  private readonly nebulaGroup = new THREE.Group();
  private readonly sunSprite: THREE.Sprite;
  private readonly approachTargetDir = new THREE.Vector3(0.32, 0.38, 0.87).normalize();
  private readonly scratchStartPos = new THREE.Vector3();
  private readonly scratchSurfaceTarget = new THREE.Vector3();
  private readonly scratchMidPos = new THREE.Vector3(64, 58, 178);
  private readonly scratchCamPos = new THREE.Vector3();
  private readonly scratchHorizonOffset = new THREE.Vector3(-8, 14, -12);
  private readonly scratchHorizonLook = new THREE.Vector3();
  private readonly scratchLookBase = new THREE.Vector3(-12, 4, 0);
  private readonly scratchLookTarget = new THREE.Vector3();

  private readonly texturesToDispose: THREE.Texture[] = [];
  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];

  constructor(
    loadingManager: THREE.LoadingManager,
    pixelRatio: number,
    starCount = 8500,
  ) {
    const texLoader = new THREE.TextureLoader(loadingManager);

    const dayMap = texLoader.load('/textures/earth/earth_atmos_2048.jpg');
    dayMap.colorSpace = THREE.SRGBColorSpace;
    dayMap.anisotropy = 8;
    dayMap.minFilter = THREE.LinearMipmapLinearFilter;
    dayMap.magFilter = THREE.LinearFilter;

    const nightMap = texLoader.load('/textures/earth/earth_lights_2048.png');
    nightMap.colorSpace = THREE.SRGBColorSpace;
    nightMap.anisotropy = 8;

    const normalMap = texLoader.load('/textures/earth/earth_normal_2048.jpg');
    normalMap.anisotropy = 8;

    const specularMap = texLoader.load('/textures/earth/earth_specular_2048.jpg');
    specularMap.anisotropy = 8;

    const cloudMap = texLoader.load('/textures/earth/earth_clouds_1024.png');
    cloudMap.wrapS = THREE.RepeatWrapping;
    cloudMap.wrapT = THREE.ClampToEdgeWrapping;
    cloudMap.anisotropy = 8;
    cloudMap.minFilter = THREE.LinearMipmapLinearFilter;
    cloudMap.magFilter = THREE.LinearFilter;

    const glowTex = createSoftGlowTexture(128);
    this.texturesToDispose.push(dayMap, nightMap, normalMap, specularMap, cloudMap, glowTex);

    // 1. Deep Space Starfield
    const starGeo = this.createStarfieldGeometry(starCount);
    this.geometriesToDispose.push(starGeo);
    this.starMaterial = new THREE.ShaderMaterial({
      vertexShader: STAR_VERTEX_SHADER,
      fragmentShader: STAR_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uOpacity: { value: 1 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.materialsToDispose.push(this.starMaterial);
    const stars = new THREE.Points(starGeo, this.starMaterial);
    this.group.add(stars);

    // 2. Subtle Milky Way & Cosmic Dust Nebulae
    this.buildNebulae(glowTex);
    this.group.add(this.nebulaGroup);

    // 3. Photorealistic Earth Sphere
    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 128, 96);
    this.geometriesToDispose.push(earthGeo);
    this.earthMaterial = new THREE.ShaderMaterial({
      vertexShader: EARTH_VERTEX_SHADER,
      fragmentShader: EARTH_FRAGMENT_SHADER,
      uniforms: {
        uDayMap: { value: dayMap },
        uNightMap: { value: nightMap },
        uNormalMap: { value: normalMap },
        uSpecularMap: { value: specularMap },
        uCloudMap: { value: cloudMap },
        uSunDir: { value: this.sunDir },
        uCloudOffset: { value: 0 },
        uDetailBoost: { value: 0 },
      },
    });
    this.materialsToDispose.push(this.earthMaterial);
    this.earthMesh = new THREE.Mesh(earthGeo, this.earthMaterial);
    // Rotate Earth slightly so lush Europe/Alpine/Asia sunlit continents face the approach trajectory
    this.earthMesh.rotation.y = -1.65;
    this.earthMesh.rotation.z = 0.14;
    this.group.add(this.earthMesh);

    // 4. Orbital Cloud Layer
    const cloudGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.0085, 96, 72);
    this.geometriesToDispose.push(cloudGeo);
    const cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uCloudMap: { value: cloudMap },
        uSunDir: { value: this.sunDir },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          vNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uCloudMap;
        uniform vec3 uSunDir;
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          // earth_clouds_1024.png is an indexed PNG whose RGB holds binary 0/255
          // compression blocks; smooth 256-level cloud density is stored in alpha.
          float c = texture2D(uCloudMap, vUv).a;
          float cloudDensity = smoothstep(0.04, 0.92, c);
          if (cloudDensity < 0.004) discard;

          vec3 N = normalize(vNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          float ndlRaw = dot(N, L);
          float ndl = smoothstep(-0.18, 0.38, ndlRaw);
          float terminator = exp(-pow(ndlRaw * 5.8, 2.0)) * 0.28;
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

          vec3 shadowCol = vec3(0.06, 0.11, 0.20);
          vec3 litCol = vec3(0.96, 0.95, 0.93);
          vec3 twilightCol = vec3(1.0, 0.62, 0.36);
          vec3 limbBlue = vec3(0.38, 0.70, 1.0);

          vec3 col = mix(shadowCol, litCol, ndl);
          col = mix(col, twilightCol, terminator * smoothstep(-0.25, 0.25, ndlRaw));
          col = mix(col, limbBlue * (0.28 + 0.65 * ndl), fresnel * 0.42);

          float alpha = cloudDensity * (0.24 + 0.68 * ndl);
          gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.92));
        }
      `,
      transparent: true,
      depthWrite: false,
    });
    this.materialsToDispose.push(cloudMat);
    this.cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    this.cloudMesh.rotation.copy(this.earthMesh.rotation);
    this.group.add(this.cloudMesh);

    // 5. Outer Atmospheric Limb Glow Shell
    const atmosGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.045, 96, 72);
    this.geometriesToDispose.push(atmosGeo);
    this.atmosMaterial = new THREE.ShaderMaterial({
      vertexShader: ATMOS_VERTEX_SHADER,
      fragmentShader: ATMOS_FRAGMENT_SHADER,
      uniforms: {
        uSunDir: { value: this.sunDir },
        uIntensity: { value: 1.0 },
      },
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.materialsToDispose.push(this.atmosMaterial);
    const atmosMesh = new THREE.Mesh(atmosGeo, this.atmosMaterial);
    this.group.add(atmosMesh);

    // 6. Distant Sun Glow
    const sunMat = new THREE.SpriteMaterial({
      map: glowTex,
      color: new THREE.Color('#fff1d6'),
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.materialsToDispose.push(sunMat);
    this.sunSprite = new THREE.Sprite(sunMat);
    this.sunSprite.position.copy(this.sunDir).multiplyScalar(640);
    this.sunSprite.scale.set(175, 175, 1);
    this.group.add(this.sunSprite);
  }

  private createStarfieldGeometry(count: number): THREE.BufferGeometry {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);

    const rng = mulberry32(80241);
    const palette = [
      new THREE.Color('#b6d4ff'), // O/B blue-white
      new THREE.Color('#eef4ff'), // A white
      new THREE.Color('#fff7e8'), // F/G warm white
      new THREE.Color('#ffd9a8'), // K gold
      new THREE.Color('#ffbe88'), // M soft amber
    ];

    for (let i = 0; i < count; i++) {
      // Slightly concentrate faint stars along an inclined Milky Way galactic plane
      const inBand = rng() < 0.42;
      const theta = rng() * Math.PI * 2;
      const u = inBand ? (rng() + rng() - 1) * 0.28 : rng() * 2 - 1;
      const phi = Math.acos(clamp(u, -1, 1));
      const r = 720 + rng() * 480;

      const x = r * Math.sin(phi) * Math.cos(theta);
      const y = r * Math.cos(phi);
      const z = r * Math.sin(phi) * Math.sin(theta);

      // Tilt galactic band diagonally across frame
      const tilt = 0.55;
      const ty = y * Math.cos(tilt) - z * Math.sin(tilt);
      const tz = y * Math.sin(tilt) + z * Math.cos(tilt);

      positions[i * 3] = x;
      positions[i * 3 + 1] = ty;
      positions[i * 3 + 2] = tz;

      const c = palette[Math.floor(rng() * palette.length)];
      const brightness = 0.55 + Math.pow(rng(), 2.2) * 0.65;
      colors[i * 3] = c.r * brightness;
      colors[i * 3 + 1] = c.g * brightness;
      colors[i * 3 + 2] = c.b * brightness;

      sizes[i] = 1.6 + Math.pow(rng(), 4.5) * 8.5;
      phases[i] = rng();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    return geo;
  }

  private buildNebulae(glowTex: THREE.CanvasTexture): void {
    const rng = mulberry32(19402);
    const nebulaColors = ['#2f4f8f', '#4e3f82', '#34667c', '#6e476b'];

    for (let i = 0; i < 64; i++) {
      const mat = new THREE.SpriteMaterial({
        map: glowTex,
        color: new THREE.Color(nebulaColors[i % nebulaColors.length]),
        transparent: true,
        opacity: 0.032 + rng() * 0.035,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      this.materialsToDispose.push(mat);

      const sprite = new THREE.Sprite(mat);
      const angle = (i / 64) * Math.PI * 2 + (rng() - 0.5) * 0.35;
      const dist = 680 + rng() * 160;
      const x = Math.cos(angle) * dist;
      const y = (rng() - 0.5) * 140;
      const z = Math.sin(angle) * dist;

      // Match galactic plane tilt
      const tilt = 0.55;
      const ty = y * Math.cos(tilt) - z * Math.sin(tilt);
      const tz = y * Math.sin(tilt) + z * Math.cos(tilt);

      sprite.position.set(x, ty, tz);
      const scale = 220 + rng() * 240;
      sprite.scale.set(scale * 1.4, scale * 0.85, 1);
      this.nebulaGroup.add(sprite);
    }
  }

  /**
   * Updates Earth rotation, twinkling stars, and computes camera position/orientation
   * across Welcome (t = 0) through orbital approach & atmospheric entry (t = 0..1).
   */
  public update(
    time: number,
    dt: number,
    spaceProgress: number,
    camera: THREE.PerspectiveCamera,
    idleParallaxX = 0,
    idleParallaxY = 0,
  ): { atmosphericScatter: number; cloudEntryOpacity: number } {
    this.starMaterial.uniforms.uTime.value = time;

    // Gentle planetary spin (slows down smoothly as camera closes in on the landing site)
    const spinDamping = 1 - smoothstep(0.65, 0.96, spaceProgress);
    this.earthMesh.rotation.y += dt * 0.011 * spinDamping;
    this.cloudMesh.rotation.y += dt * 0.0155 * spinDamping;
    this.earthMaterial.uniforms.uCloudOffset.value += dt * 0.00072 * spinDamping;

    // Smooth camera trajectory from deep space -> sunlit Earth atmosphere (zero per-frame allocations)
    // Gentle S-curve departure blended with orbital acceleration so launch feels effortless
    const sp = clamp(spaceProgress, 0, 1);
    const accelT = lerp(smoothstep(0, 1, sp), Math.pow(sp, 1.65), 0.52);

    this.scratchStartPos.set(
      52 + idleParallaxX * 9,
      36 + idleParallaxY * 6,
      340,
    );

    this.scratchSurfaceTarget
      .copy(this.approachTargetDir)
      .multiplyScalar(EARTH_RADIUS + 2.4);

    // Quadratic Bezier interpolation for a sweeping cinematic flight path
    const invT = 1 - accelT;
    this.scratchCamPos
      .set(0, 0, 0)
      .addScaledVector(this.scratchStartPos, invT * invT)
      .addScaledVector(this.scratchMidPos, 2 * invT * accelT)
      .addScaledVector(this.scratchSurfaceTarget, accelT * accelT);

    camera.position.copy(this.scratchCamPos);

    // Look smoothly from Earth center (far view) toward the sunlit mountain horizon as we enter atmosphere
    this.scratchHorizonLook
      .copy(this.approachTargetDir)
      .multiplyScalar(EARTH_RADIUS * 0.92)
      .add(this.scratchHorizonOffset);
    this.scratchLookTarget.lerpVectors(
      this.scratchLookBase,
      this.scratchHorizonLook,
      smoothstep(0.45, 0.95, spaceProgress),
    );
    camera.lookAt(this.scratchLookTarget);

    // Subtle organic bank roll while curving through upper atmosphere
    camera.rotation.z += Math.sin(spaceProgress * Math.PI) * 0.065;

    // Close-up micro detail & atmospheric transition masks
    this.earthMaterial.uniforms.uDetailBoost.value = smoothstep(0.55, 0.95, spaceProgress);
    const atmosphericScatter = smoothstep(0.76, 0.99, spaceProgress);
    const cloudEntryOpacity = smoothstep(0.84, 1.0, spaceProgress);

    this.starMaterial.uniforms.uOpacity.value = 1 - atmosphericScatter * 0.92;
    this.nebulaGroup.visible = atmosphericScatter < 0.95;
    this.atmosMaterial.uniforms.uIntensity.value = lerp(0.92, 1.22, atmosphericScatter);

    return { atmosphericScatter, cloudEntryOpacity };
  }

  public setPixelRatio(pixelRatio: number): void {
    this.starMaterial.uniforms.uPixelRatio.value = pixelRatio;
  }

  public dispose(): void {
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
  }
}
