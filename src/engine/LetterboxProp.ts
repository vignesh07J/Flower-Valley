import * as THREE from 'three';
import { clamp, getTerrainHeight, smoothstep } from './noise';
import { createEnvelopeTexture, createWeatheredMetalMaps, createWoodGrainMaps } from './textures';

/**
 * Merges static BufferGeometries sharing a material into a single draw call.
 * Applies each part's local matrix and normalizes indexed/non-indexed attributes.
 */
function mergeStaticGeometries(parts: ReadonlyArray<{ geo: THREE.BufferGeometry; matrix?: THREE.Matrix4 }>): THREE.BufferGeometry {
  const expanded: THREE.BufferGeometry[] = [];
  for (const part of parts) {
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.matrix) g.applyMatrix4(part.matrix);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    expanded.push(g);
  }
  const totalV = expanded.reduce((s, g) => s + g.attributes.position.count, 0);
  const pos = new Float32Array(totalV * 3);
  const nor = new Float32Array(totalV * 3);
  const uv = new Float32Array(totalV * 2);
  let off = 0;
  for (const g of expanded) {
    const count = g.attributes.position.count;
    pos.set(g.attributes.position.array as Float32Array, off * 3);
    nor.set(g.attributes.normal.array as Float32Array, off * 3);
    uv.set(g.attributes.uv.array as Float32Array, off * 2);
    off += count;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Helper to create a softly chamfered square/rectangular profile for handcrafted joinery.
 */
function createChamferedRectShape(w: number, h: number, chamfer: number): THREE.Shape {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const c = Math.min(chamfer, hw * 0.4, hh * 0.4);
  const s = new THREE.Shape();
  s.moveTo(-hw + c, -hh);
  s.lineTo(hw - c, -hh);
  s.lineTo(hw, -hh + c);
  s.lineTo(hw, hh - c);
  s.lineTo(hw - c, hh);
  s.lineTo(-hw + c, hh);
  s.lineTo(-hw, hh - c);
  s.lineTo(-hw, -hh + c);
  s.closePath();
  return s;
}

/**
 * Scales ExtrudeGeometry UVs so fine walnut grain runs naturally along wood members.
 */
function scaleGeometryUVs(geo: THREE.BufferGeometry, scaleU: number, scaleV: number): void {
  const uv = geo.attributes.uv;
  if (!uv) return;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * scaleU, uv.getY(i) * scaleV);
  }
  uv.needsUpdate = true;
}

/**
 * Handcrafted vintage dark-walnut countryside mailbox with curved scroll corbels,
 * chamfered joinery, brushed aged-bronze arched roof cap with rolled eaves,
 * recessed aged-brass letter slot, 3-knuckle butt hinge, warm cedar-lined interior,
 * and a realistic flush-hinged front flap (stops horizontally instead of a ramp).
 */
export class LetterboxProp {
  public readonly group = new THREE.Group();
  public readonly doorPivot = new THREE.Group();
  public readonly latchPivot = new THREE.Group();
  public readonly flagPivot = new THREE.Group();
  public readonly envelopeGroup = new THREE.Group();
  public readonly interactiveTargets: THREE.Object3D[] = [];

  private envelopeTex: THREE.CanvasTexture;
  private readonly envelopeMat: THREE.MeshStandardMaterial;
  private readonly envelopeGlowLight: THREE.PointLight;
  private readonly baseWorldPos: THREE.Vector3;

  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];
  private readonly texturesToDispose: THREE.Texture[] = [];

  constructor(visitorName = '') {
    const posX = 0;
    const posZ = -4.2;
    const groundY = getTerrainHeight(posX, posZ);
    this.baseWorldPos = new THREE.Vector3(posX, groundY, posZ);
    this.group.position.copy(this.baseWorldPos);
    // Subtle organic angle facing the approaching meadow path (+Z)
    this.group.rotation.y = 0.18;

    const metalMaps = createWeatheredMetalMaps(512);
    const woodMaps = createWoodGrainMaps(512);
    this.envelopeTex = createEnvelopeTexture(visitorName);
    this.texturesToDispose.push(
      metalMaps.map,
      metalMaps.roughnessMap,
      metalMaps.normalMap,
      woodMaps.map,
      woodMaps.roughnessMap,
      woodMaps.normalMap,
      this.envelopeTex,
    );

    // Rich satin American black walnut for body, door panel, shelf & molding
    const walnutMat = new THREE.MeshStandardMaterial({
      map: woodMaps.map,
      roughnessMap: woodMaps.roughnessMap,
      normalMap: woodMaps.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      color: new THREE.Color('#b8906e'),
      roughness: 0.88,
      metalness: 0.02,
      envMapIntensity: 0.42,
      side: THREE.DoubleSide,
    });

    // Darker oiled walnut for chamfered post, base plinth & carved scroll corbels
    const postWalnutMat = new THREE.MeshStandardMaterial({
      map: woodMaps.map,
      roughnessMap: woodMaps.roughnessMap,
      normalMap: woodMaps.normalMap,
      normalScale: new THREE.Vector2(0.5, 0.5),
      color: new THREE.Color('#916d52'),
      roughness: 0.94,
      metalness: 0.02,
      envMapIntensity: 0.34,
    });

    // Soft oil-rubbed brushed antique-bronze roof cap (zero harsh metallic glare stripe)
    const bronzeRoofMat = new THREE.MeshStandardMaterial({
      map: metalMaps.map,
      roughnessMap: metalMaps.roughnessMap,
      normalMap: metalMaps.normalMap,
      normalScale: new THREE.Vector2(0.3, 0.3),
      color: new THREE.Color('#88725a'),
      metalness: 0.34,
      roughness: 0.96,
      envMapIntensity: 0.34,
    });

    // Warm oiled-cedar interior lining with natural wood grain (DoubleSide guarantees opaque vault)
    const interiorMat = new THREE.MeshStandardMaterial({
      map: woodMaps.map,
      roughnessMap: woodMaps.roughnessMap,
      normalMap: woodMaps.normalMap,
      normalScale: new THREE.Vector2(0.3, 0.3),
      color: new THREE.Color('#8a6242'),
      roughness: 0.92,
      metalness: 0.01,
      envMapIntensity: 0.25,
      side: THREE.DoubleSide,
    });

    // Warm satin aged-brass hardware (readable in soft golden-hour shade)
    const brassMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#cfa862'),
      metalness: 0.54,
      roughness: 0.46,
      envMapIntensity: 0.58,
    });

    // Deep matte interior recess for the front mail slot opening
    const slotRecessMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#1d1612'),
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.04,
    });

    // Muted vintage terracotta-crimson signal flag
    const flagMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#9a4036'),
      roughness: 0.62,
      metalness: 0.16,
    });

    const stoneMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#5e6057'),
      roughness: 0.95,
      metalness: 0.02,
      envMapIntensity: 0.18,
    });

    // Matte warm-cream laid cotton envelope
    this.envelopeMat = new THREE.MeshStandardMaterial({
      map: this.envelopeTex,
      color: new THREE.Color('#e4dbca'),
      roughness: 0.93,
      metalness: 0.0,
      envMapIntensity: 0.14,
    });

    this.materialsToDispose.push(
      walnutMat,
      postWalnutMat,
      bronzeRoofMat,
      interiorMat,
      brassMat,
      slotRecessMat,
      flagMat,
      stoneMat,
      this.envelopeMat,
    );

    // 1. Grounded natural fieldstones anchoring the base of the post
    const stoneOffsets: ReadonlyArray<readonly [number, number, number, number]> = [
      [-0.12, 0.018, 0.11, 0.115],
      [0.125, 0.015, 0.085, 0.1],
      [0.015, 0.022, -0.12, 0.12],
      [-0.095, 0.014, -0.1, 0.09],
    ];
    const stoneParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const tmpObj = new THREE.Object3D();
    for (const [sx, sy, sz, sr] of stoneOffsets) {
      const sGeo = new THREE.IcosahedronGeometry(sr, 2);
      const sPos = sGeo.attributes.position;
      for (let i = 0; i < sPos.count; i++) {
        const vx = sPos.getX(i);
        const vy = sPos.getY(i);
        const vz = sPos.getZ(i);
        const pert = 0.84 + 0.16 * Math.sin(vx * 24 + vz * 19) + 0.1 * Math.cos(vy * 28 - vx * 15);
        sPos.setXYZ(i, vx * pert * 1.12, vy * pert * 0.58, vz * pert);
      }
      sGeo.computeVertexNormals();
      tmpObj.position.set(sx, sy, sz);
      tmpObj.rotation.set(sx * 2, sz * 3, 0);
      tmpObj.scale.set(1, 1, 1);
      tmpObj.updateMatrix();
      stoneParts.push({ geo: sGeo, matrix: tmpObj.matrix.clone() });
    }
    const stonesGeo = mergeStaticGeometries(stoneParts);
    for (const p of stoneParts) p.geo.dispose();
    this.geometriesToDispose.push(stonesGeo);
    const stonesMesh = new THREE.Mesh(stonesGeo, stoneMat);
    stonesMesh.castShadow = true;
    stonesMesh.receiveShadow = true;
    this.group.add(stonesMesh);

    const staticBrassParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const staticPostParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const staticInteriorParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const doorBrassParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
    const pushPart = (
      arr: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }>,
      geo: THREE.BufferGeometry,
      px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0,
    ) => {
      tmpObj.position.set(px, py, pz);
      tmpObj.rotation.set(rx, ry, rz);
      tmpObj.scale.set(1, 1, 1);
      tmpObj.updateMatrix();
      arr.push({ geo, matrix: tmpObj.matrix.clone() });
    };

    // 2. Chamfered Handcrafted Walnut Post, Stepped Plinth, Brass Neck Band, Beveled Shelf & Scroll Corbels
    const postGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.086, 0.086, 0.009), {
      depth: 1.09,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    postGeo.rotateX(-Math.PI / 2);
    scaleGeometryUVs(postGeo, 2.2, 1.35);

    const plinthGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.132, 0.132, 0.012), {
      depth: 0.052,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.005,
      bevelSegments: 2,
    });
    plinthGeo.rotateX(-Math.PI / 2);
    scaleGeometryUVs(plinthGeo, 2.0, 2.0);

    const collarGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.108, 0.108, 0.01), {
      depth: 0.036,
      bevelEnabled: true,
      bevelThickness: 0.005,
      bevelSize: 0.004,
      bevelSegments: 2,
    });
    collarGeo.rotateX(-Math.PI / 2);
    scaleGeometryUVs(collarGeo, 2.2, 2.2);

    const neckBandGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.095, 0.095, 0.009), {
      depth: 0.014,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.002,
      bevelSegments: 1,
    });
    neckBandGeo.rotateX(-Math.PI / 2);

    const shelfGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.242, 0.402, 0.016), {
      depth: 0.026,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.004,
      bevelSegments: 2,
    });
    shelfGeo.rotateX(-Math.PI / 2);
    scaleGeometryUVs(shelfGeo, 2.8, 2.8);

    const shelfTrimGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.252, 0.412, 0.017), {
      depth: 0.008,
      bevelEnabled: true,
      bevelThickness: 0.0015,
      bevelSize: 0.0015,
      bevelSegments: 1,
    });
    shelfTrimGeo.rotateX(-Math.PI / 2);

    // Carved concave S-scroll corbel bracket joining post cleanly into mounting shelf
    const corbelShape = new THREE.Shape();
    corbelShape.moveTo(0, 0);
    corbelShape.lineTo(0.118, 0);
    corbelShape.lineTo(0.118, -0.024);
    corbelShape.quadraticCurveTo(0.044, -0.036, 0.024, -0.112);
    corbelShape.quadraticCurveTo(0.016, -0.145, 0, -0.154);
    corbelShape.closePath();

    const corbelGeo = new THREE.ExtrudeGeometry(corbelShape, {
      depth: 0.032,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.0025,
      bevelSegments: 2,
      curveSegments: 14,
    });
    corbelGeo.translate(0, 0, -0.016);
    scaleGeometryUVs(corbelGeo, 3.0, 3.0);

    const miniRivetGeo = new THREE.SphereGeometry(0.0034, 8, 6);
    miniRivetGeo.scale(1, 0.55, 1);

    this.geometriesToDispose.push(shelfGeo);

    pushPart(staticPostParts, postGeo, 0, 0.0, 0);
    pushPart(staticPostParts, plinthGeo, 0, 0.032, 0);
    pushPart(staticPostParts, collarGeo, 0, 0.09, 0);
    pushPart(staticBrassParts, neckBandGeo, 0, 0.916, 0);

    const shelf = new THREE.Mesh(shelfGeo, walnutMat);
    shelf.position.set(0, 1.093, 0.018);
    shelf.castShadow = true;
    shelf.receiveShadow = true;
    this.group.add(shelf);

    pushPart(staticBrassParts, shelfTrimGeo, 0, 1.084, 0.018);

    // Subtle brass rivets along the front shelf trim apron
    for (const rx of [-0.088, 0.088]) {
      pushPart(staticBrassParts, miniRivetGeo, rx, 1.088, 0.226, Math.PI / 2, 0, 0);
    }

    // Front & back curved carved scroll corbels supporting shelf seamlessly
    pushPart(staticPostParts, corbelGeo, 0, 1.09, 0.042, 0, -Math.PI / 2, 0);
    pushPart(staticPostParts, corbelGeo, 0, 1.09, -0.042, 0, Math.PI / 2, 0);

    const postMergedGeo = mergeStaticGeometries(staticPostParts);
    this.geometriesToDispose.push(postMergedGeo);
    const postMerged = new THREE.Mesh(postMergedGeo, postWalnutMat);
    postMerged.castShadow = true;
    postMerged.receiveShadow = true;
    this.group.add(postMerged);
    postGeo.dispose();
    plinthGeo.dispose();
    collarGeo.dispose();
    corbelGeo.dispose();

    // 3. Refined Rounded Walnut Mailbox Body (smooth 36-segment arch + normalized grain UVs)
    const boxW = 0.214;
    const boxWall = 0.014;
    const boxSideH = 0.125;
    const archR = boxW / 2;
    const boxDepth = 0.375;
    const bodyBaseY = 1.122;
    const bodyBackZ = -boxDepth / 2 + 0.02;
    const inR = archR - boxWall;

    const outerShape = new THREE.Shape();
    outerShape.moveTo(-archR, 0);
    outerShape.lineTo(-archR, boxSideH);
    outerShape.absarc(0, boxSideH, archR, Math.PI, 0, true);
    outerShape.lineTo(archR, 0);
    outerShape.closePath();

    // Counter-clockwise innerHole winding ensures inward-facing interior side-wall normals
    const innerHole = new THREE.Path();
    innerHole.moveTo(inR, boxWall);
    innerHole.lineTo(inR, boxSideH);
    innerHole.absarc(0, boxSideH, inR, 0, Math.PI, false);
    innerHole.lineTo(-inR, boxWall);
    innerHole.closePath();
    outerShape.holes.push(innerHole);

    const shellGeo = new THREE.ExtrudeGeometry(outerShape, {
      depth: boxDepth,
      bevelEnabled: true,
      bevelThickness: 0.004,
      bevelSize: 0.003,
      bevelSegments: 3,
      curveSegments: 36,
    });
    shellGeo.translate(0, bodyBaseY, bodyBackZ);
    scaleGeometryUVs(shellGeo, 3.2, 3.2);
    this.geometriesToDispose.push(shellGeo);

    const shellMesh = new THREE.Mesh(shellGeo, walnutMat);
    shellMesh.castShadow = true;
    shellMesh.receiveShadow = true;
    this.group.add(shellMesh);

    // Restrained aged-brass corner reinforcing straps & domed rivets along lower body sides
    const sideStrapGeo = new THREE.BoxGeometry(0.0035, 0.016, boxDepth - 0.01);
    for (const side of [-1, 1]) {
      pushPart(
        staticBrassParts,
        sideStrapGeo,
        side * (archR + 0.004),
        bodyBaseY + 0.024,
        bodyBackZ + boxDepth * 0.5,
      );
      for (const rz of [0.055, 0.19, 0.32]) {
        pushPart(
          staticBrassParts,
          miniRivetGeo,
          side * (archR + 0.006),
          bodyBaseY + 0.024,
          bodyBackZ + rz,
          0,
          0,
          side > 0 ? -Math.PI / 2 : Math.PI / 2,
        );
      }
    }

    // Overhanging Brushed Aged-Bronze Curved Roof Cap (smooth 36-seg curve + rolled brass eaves)
    const roofR = archR + 0.0085;
    const roofThick = 0.007;
    const roofShape = new THREE.Shape();
    roofShape.absarc(0, boxSideH, roofR, Math.PI + 0.12, -0.12, true);
    roofShape.lineTo(
      Math.cos(-0.12) * (roofR - roofThick),
      boxSideH + Math.sin(-0.12) * (roofR - roofThick),
    );
    roofShape.absarc(0, boxSideH, roofR - roofThick, -0.12, Math.PI + 0.12, false);
    roofShape.closePath();

    const roofGeo = new THREE.ExtrudeGeometry(roofShape, {
      depth: boxDepth + 0.028,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.0022,
      bevelSegments: 3,
      curveSegments: 36,
    });
    roofGeo.translate(0, bodyBaseY, bodyBackZ - 0.014);
    scaleGeometryUVs(roofGeo, 2.8, 2.8);
    this.geometriesToDispose.push(roofGeo);

    const roofMesh = new THREE.Mesh(roofGeo, bronzeRoofMat);
    roofMesh.castShadow = true;
    roofMesh.receiveShadow = true;
    this.group.add(roofMesh);

    // Rolled aged-brass eave drip-beads hugging left & right edges of the bronze roof
    const eaveGeo = new THREE.CylinderGeometry(0.0046, 0.0046, boxDepth + 0.03, 10);
    eaveGeo.rotateX(Math.PI / 2);
    for (const ang of [Math.PI + 0.12, -0.12]) {
      pushPart(
        staticBrassParts,
        eaveGeo,
        Math.cos(ang) * (roofR - roofThick * 0.45),
        bodyBaseY + boxSideH + Math.sin(ang) * (roofR - roofThick * 0.45),
        bodyBackZ + boxDepth * 0.5,
      );
    }

    // Delicate aged-brass arch trim framing the front opening
    const trimR = archR + 0.0025;
    const trimInR = inR + 0.0005;
    const trimShape = new THREE.Shape();
    trimShape.moveTo(-trimR, 0);
    trimShape.lineTo(-trimR, boxSideH);
    trimShape.absarc(0, boxSideH, trimR, Math.PI, 0, true);
    trimShape.lineTo(trimR, 0);
    trimShape.closePath();

    const trimHole = new THREE.Path();
    trimHole.moveTo(-trimInR, boxWall * 0.85);
    trimHole.lineTo(-trimInR, boxSideH);
    trimHole.absarc(0, boxSideH, trimInR, Math.PI, 0, true);
    trimHole.lineTo(trimInR, boxWall * 0.85);
    trimHole.closePath();
    trimShape.holes.push(trimHole);

    const trimGeo = new THREE.ExtrudeGeometry(trimShape, {
      depth: 0.006,
      bevelEnabled: true,
      bevelThickness: 0.001,
      bevelSize: 0.0008,
      bevelSegments: 1,
      curveSegments: 36,
    });
    trimGeo.translate(0, bodyBaseY, bodyBackZ + boxDepth + 0.002);
    pushPart(staticBrassParts, trimGeo);

    // Hermetically sealed warm oiled-cedar interior liner (backplate, floor, curved vault & side walls)
    const linerR = inR + 0.0018;
    const backShape = new THREE.Shape();
    backShape.moveTo(-linerR, boxWall);
    backShape.lineTo(-linerR, boxSideH);
    backShape.absarc(0, boxSideH, linerR, Math.PI, 0, true);
    backShape.lineTo(linerR, boxWall);
    backShape.closePath();

    const backGeo = new THREE.ExtrudeGeometry(backShape, {
      depth: 0.012,
      bevelEnabled: false,
      curveSegments: 36,
    });
    backGeo.translate(0, bodyBaseY, bodyBackZ + 0.001);
    scaleGeometryUVs(backGeo, 3.6, 3.6);
    pushPart(staticInteriorParts, backGeo);

    // Explicit solid interior oiled-cedar side walls + curved vault shell (zero see-through gaps)
    const vaultR = inR - 0.0012;
    const vaultThick = 0.003;
    const vaultShape = new THREE.Shape();
    vaultShape.moveTo(-vaultR - vaultThick, boxWall);
    vaultShape.lineTo(-vaultR - vaultThick, boxSideH);
    vaultShape.absarc(0, boxSideH, vaultR + vaultThick, Math.PI, 0, true);
    vaultShape.lineTo(vaultR + vaultThick, boxWall);
    vaultShape.lineTo(vaultR, boxWall);
    vaultShape.lineTo(vaultR, boxSideH);
    vaultShape.absarc(0, boxSideH, vaultR, 0, Math.PI, false);
    vaultShape.lineTo(-vaultR, boxWall);
    vaultShape.closePath();
    const vaultGeo = new THREE.ExtrudeGeometry(vaultShape, {
      depth: boxDepth - 0.006,
      bevelEnabled: false,
      curveSegments: 36,
    });
    vaultGeo.translate(0, bodyBaseY, bodyBackZ + 0.003);
    scaleGeometryUVs(vaultGeo, 3.4, 3.4);
    pushPart(staticInteriorParts, vaultGeo);

    const floorThickness = 0.008;
    const floorCenterY = bodyBaseY + boxWall + floorThickness * 0.5;
    const floorTopY = floorCenterY + floorThickness * 0.5;
    const floorGeo = new THREE.BoxGeometry(inR * 2, floorThickness, boxDepth - 0.012);
    pushPart(staticInteriorParts, floorGeo, 0, floorCenterY, bodyBackZ + boxDepth * 0.5);

    // Subtle interior cedar side battens for richer handcrafted timber depth
    const battenGeo = new THREE.BoxGeometry(0.005, boxSideH - boxWall - 0.01, 0.012);
    for (const side of [-1, 1]) {
      for (const bz of [0.1, 0.28]) {
        pushPart(
          staticInteriorParts,
          battenGeo,
          side * (inR - 0.0036),
          bodyBaseY + boxWall + (boxSideH - boxWall) * 0.5,
          bodyBackZ + bz,
        );
      }
    }

    const interiorMergedGeo = mergeStaticGeometries(staticInteriorParts);
    this.geometriesToDispose.push(interiorMergedGeo);
    const interiorMerged = new THREE.Mesh(interiorMergedGeo, interiorMat);
    interiorMerged.receiveShadow = true;
    this.group.add(interiorMerged);
    backGeo.dispose();
    vaultGeo.dispose();
    floorGeo.dispose();
    battenGeo.dispose();

    // Sleek rounded brass roof ridge molding with tiny spherical end finials
    const ridgeGeo = new THREE.CylinderGeometry(0.0046, 0.0046, boxDepth + 0.026, 12);
    ridgeGeo.rotateX(Math.PI / 2);
    const finialGeo = new THREE.SphereGeometry(0.0066, 12, 10);
    const ridgeY = bodyBaseY + boxSideH + roofR + 0.0028;
    const ridgeMidZ = bodyBackZ + boxDepth * 0.5;
    pushPart(staticBrassParts, ridgeGeo, 0, ridgeY, ridgeMidZ);
    for (const fz of [ridgeMidZ - (boxDepth + 0.026) * 0.5, ridgeMidZ + (boxDepth + 0.026) * 0.5]) {
      pushPart(staticBrassParts, finialGeo, 0, ridgeY, fz);
    }

    const staticBrassGeo = mergeStaticGeometries(staticBrassParts);
    this.geometriesToDispose.push(staticBrassGeo);
    this.group.add(new THREE.Mesh(staticBrassGeo, brassMat));
    neckBandGeo.dispose();
    shelfTrimGeo.dispose();
    sideStrapGeo.dispose();
    eaveGeo.dispose();
    trimGeo.dispose();
    ridgeGeo.dispose();
    finialGeo.dispose();

    // 4. Refined Side Signal Flag (slimmer stem & softly rounded brass pivot washer)
    this.flagPivot.position.set(archR + 0.01, bodyBaseY + boxSideH - 0.01, bodyBackZ + boxDepth - 0.085);
    const armGeo = new THREE.CylinderGeometry(0.0038, 0.0038, 0.155, 8);
    armGeo.translate(0, 0.0775, 0);
    const pennantShape = new THREE.Shape();
    pennantShape.moveTo(0, 0.106);
    pennantShape.lineTo(-0.072, 0.106);
    pennantShape.quadraticCurveTo(-0.078, 0.132, -0.072, 0.156);
    pennantShape.lineTo(0, 0.156);
    pennantShape.closePath();
    const pennantGeo = new THREE.ExtrudeGeometry(pennantShape, {
      depth: 0.004,
      bevelEnabled: true,
      bevelThickness: 0.0008,
      bevelSize: 0.0008,
      bevelSegments: 1,
    });
    pennantGeo.rotateY(-Math.PI / 2);
    pennantGeo.translate(0.002, 0, 0);
    const rivetGeo = new THREE.CylinderGeometry(0.0105, 0.0105, 0.01, 16);
    rivetGeo.rotateZ(Math.PI / 2);

    this.geometriesToDispose.push(armGeo, pennantGeo, rivetGeo);
    const flagArm = new THREE.Mesh(armGeo, flagMat);
    const flagPennant = new THREE.Mesh(pennantGeo, flagMat);
    const flagRivet = new THREE.Mesh(rivetGeo, brassMat);
    flagArm.castShadow = true;
    flagPennant.castShadow = true;
    this.flagPivot.add(flagArm, flagPennant, flagRivet);
    // Start raised upright to signal a waiting letter
    this.flagPivot.rotation.x = -0.14;
    this.group.add(this.flagPivot);

    // 5. Realistic Flush-Hinged Front Flap (matches opening exactly; no oversized ramp!)
    const doorZ = bodyBackZ + boxDepth + 0.007;
    this.doorPivot.position.set(0, bodyBaseY + boxWall, doorZ);

    const doorH = boxSideH - boxWall;
    const doorShape = new THREE.Shape();
    doorShape.moveTo(-inR + 0.002, 0);
    doorShape.lineTo(-inR + 0.002, doorH);
    doorShape.absarc(0, doorH, inR - 0.002, Math.PI, 0, true);
    doorShape.lineTo(inR - 0.002, 0);
    doorShape.closePath();

    const doorGeo = new THREE.ExtrudeGeometry(doorShape, {
      depth: 0.01,
      bevelEnabled: true,
      bevelThickness: 0.0024,
      bevelSize: 0.0022,
      bevelSegments: 3,
      curveSegments: 36,
    });
    scaleGeometryUVs(doorGeo, 4.2, 4.2);
    this.geometriesToDispose.push(doorGeo);
    const doorMesh = new THREE.Mesh(doorGeo, walnutMat);
    doorMesh.castShadow = true;
    doorMesh.receiveShadow = true;
    this.doorPivot.add(doorMesh);

    // 3-knuckle aged-brass butt hinge along bottom lip + subtle mounting strap & screw dots
    const knuckleGeo = new THREE.CylinderGeometry(0.0056, 0.0056, 0.028, 12);
    knuckleGeo.rotateZ(Math.PI / 2);
    const hingeStrapGeo = new THREE.BoxGeometry(0.142, 0.009, 0.003);

    pushPart(doorBrassParts, hingeStrapGeo, 0, 0.0085, 0.0128);
    for (const hx of [-0.052, 0, 0.052]) {
      pushPart(doorBrassParts, knuckleGeo, hx, 0.001, 0.006);
    }
    for (const sx of [-0.064, -0.026, 0.026, 0.064]) {
      pushPart(doorBrassParts, miniRivetGeo, sx, 0.0085, 0.0145, Math.PI / 2, 0, 0);
    }

    // Authentic recessed aged-brass letter slot bezel with dark slit, 4 rivets & draft hood
    const slotY = 0.068;
    const slotW = 0.118;
    const slotH = 0.024;
    const slitW = 0.092;
    const slitH = 0.0105;

    const slotBackGeo = new THREE.BoxGeometry(slitW, slitH, 0.0035);
    const slotRailTopGeo = new THREE.BoxGeometry(slotW, (slotH - slitH) * 0.5, 0.005);
    const slotRailSideGeo = new THREE.BoxGeometry((slotW - slitW) * 0.5, slitH, 0.005);
    const slotHoodGeo = new THREE.BoxGeometry(slitW + 0.008, 0.0045, 0.0085);
    this.geometriesToDispose.push(slotBackGeo);

    const slotBack = new THREE.Mesh(slotBackGeo, slotRecessMat);
    slotBack.position.set(0, slotY, 0.0132);
    this.doorPivot.add(slotBack);

    pushPart(doorBrassParts, slotRailTopGeo, 0, slotY + (slitH + (slotH - slitH) * 0.5) * 0.5, 0.0142);
    pushPart(doorBrassParts, slotRailTopGeo, 0, slotY - (slitH + (slotH - slitH) * 0.5) * 0.5, 0.0142);
    pushPart(doorBrassParts, slotRailSideGeo, -(slitW + (slotW - slitW) * 0.5) * 0.5, slotY, 0.0142);
    pushPart(doorBrassParts, slotRailSideGeo, (slitW + (slotW - slitW) * 0.5) * 0.5, slotY, 0.0142);
    pushPart(doorBrassParts, slotHoodGeo, 0, slotY + slitH * 0.5 + 0.0018, 0.0172, 0.34, 0, 0);

    for (const [rx, ry] of [
      [-slotW * 0.44, slotY + slotH * 0.34],
      [slotW * 0.44, slotY + slotH * 0.34],
      [-slotW * 0.44, slotY - slotH * 0.34],
      [slotW * 0.44, slotY - slotH * 0.34],
    ]) {
      pushPart(doorBrassParts, miniRivetGeo, rx, ry, 0.0168, Math.PI / 2, 0, 0);
    }

    // Sleek recessed brass nameplate above the letter slot
    const plateGeo = new THREE.ExtrudeGeometry(createChamferedRectShape(0.088, 0.022, 0.004), {
      depth: 0.003,
      bevelEnabled: true,
      bevelThickness: 0.0008,
      bevelSize: 0.0008,
      bevelSegments: 1,
    });
    plateGeo.translate(0, 0.124, 0.0124);
    pushPart(doorBrassParts, plateGeo);

    const doorBrassGeo = mergeStaticGeometries(doorBrassParts);
    this.geometriesToDispose.push(doorBrassGeo);
    this.doorPivot.add(new THREE.Mesh(doorBrassGeo, brassMat));
    knuckleGeo.dispose();
    hingeStrapGeo.dispose();
    slotRailTopGeo.dispose();
    slotRailSideGeo.dispose();
    slotHoodGeo.dispose();
    plateGeo.dispose();
    miniRivetGeo.dispose();

    // Turned brass pull knob & delicate latch tongue near top arch (merged into 1 draw call)
    this.latchPivot.position.set(0, doorH + inR - 0.032, 0.0125);
    const escutcheonGeo = new THREE.CylinderGeometry(0.0085, 0.0095, 0.0025, 14);
    escutcheonGeo.rotateX(Math.PI / 2);
    const stemGeo = new THREE.CylinderGeometry(0.0034, 0.0042, 0.0095, 10);
    stemGeo.rotateX(Math.PI / 2);
    const knobGeo = new THREE.SphereGeometry(0.0076, 16, 14);
    knobGeo.translate(0, 0, 0.0075);
    const tongueGeo = new THREE.BoxGeometry(0.009, 0.024, 0.0045);
    tongueGeo.translate(0, 0.01, -0.004);
    const latchGeo = mergeStaticGeometries([
      { geo: escutcheonGeo },
      { geo: stemGeo },
      { geo: knobGeo },
      { geo: tongueGeo },
    ]);
    escutcheonGeo.dispose();
    stemGeo.dispose();
    knobGeo.dispose();
    tongueGeo.dispose();
    this.geometriesToDispose.push(latchGeo);
    this.latchPivot.add(new THREE.Mesh(latchGeo, brassMat));
    this.doorPivot.add(this.latchPivot);

    // Warm oiled-cedar inner liner panel on the door flap
    const doorInnerGeo = new THREE.ShapeGeometry(doorShape, 28);
    scaleGeometryUVs(doorInnerGeo, 4.2, 4.2);
    this.geometriesToDispose.push(doorInnerGeo);
    const doorInner = new THREE.Mesh(doorInnerGeo, interiorMat);
    doorInner.position.set(0, 0, -0.0025);
    doorInner.rotation.y = Math.PI;
    doorInner.receiveShadow = true;
    this.doorPivot.add(doorInner);

    this.group.add(this.doorPivot);

    // 6. Tactile Laid-Cotton Sealed Envelope grounded cleanly on the oiled-cedar interior floor
    const envThick = 0.0065;
    const envBaseY = floorTopY + envThick * 0.5;
    const envGeo = new THREE.BoxGeometry(0.148, envThick, 0.104);
    this.geometriesToDispose.push(envGeo);
    const envMesh = new THREE.Mesh(envGeo, this.envelopeMat);
    envMesh.castShadow = true;
    envMesh.receiveShadow = true;
    this.envelopeGroup.add(envMesh);

    // Sculpted irregular melted burgundy wax seal disc + raised stamped inner ring
    const sealOuterGeo = new THREE.CylinderGeometry(0.0115, 0.0128, 0.003, 20);
    const soPos = sealOuterGeo.attributes.position;
    for (let i = 0; i < soPos.count; i++) {
      const vx = soPos.getX(i);
      const vz = soPos.getZ(i);
      const r = Math.hypot(vx, vz);
      if (r > 0.004) {
        const ang = Math.atan2(vz, vx);
        const wave = 0.94 + 0.08 * Math.sin(ang * 5.0 + 0.4) + 0.05 * Math.cos(ang * 3.0 - 0.8);
        soPos.setX(i, vx * wave);
        soPos.setZ(i, vz * wave);
      }
    }
    sealOuterGeo.computeVertexNormals();
    sealOuterGeo.translate(0, envThick * 0.5 + 0.0015, 0.004);

    const sealRimGeo = new THREE.TorusGeometry(0.0076, 0.0014, 8, 20);
    sealRimGeo.rotateX(Math.PI / 2);
    sealRimGeo.translate(0, envThick * 0.5 + 0.0031, 0.004);

    this.geometriesToDispose.push(sealOuterGeo, sealRimGeo);
    const sealMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#6f1816'),
      roughness: 0.34,
      metalness: 0.08,
      envMapIntensity: 0.48,
    });
    this.materialsToDispose.push(sealMat);
    this.envelopeGroup.add(new THREE.Mesh(sealOuterGeo, sealMat), new THREE.Mesh(sealRimGeo, sealMat));

    this.envelopeBaseY = envBaseY;
    this.envelopeRestZ = bodyBackZ + boxDepth * 0.5 + 0.02;
    this.envelopeGroup.position.set(0, this.envelopeBaseY, this.envelopeRestZ);
    this.envelopeGroup.rotation.set(0, -0.04, 0);
    this.group.add(this.envelopeGroup);

    // Warm soft amber interior light positioned inside the walnut chamber (no harsh glare)
    this.envelopeGlowLight = new THREE.PointLight('#ffdfa8', 0, 0.78, 2);
    this.envelopeGlowLight.position.set(0, bodyBaseY + boxSideH + 0.012, bodyBackZ + boxDepth * 0.56);
    this.group.add(this.envelopeGlowLight);

    // Register clickable meshes for direct raycast interaction
    this.interactiveTargets.push(envMesh, doorMesh, shellMesh, roofMesh);
  }

  private readonly envelopeBaseY: number;
  private readonly envelopeRestZ: number;

  public setVisitorName(name: string): void {
    const oldTex = this.envelopeTex;
    this.envelopeTex = createEnvelopeTexture(name);
    this.envelopeMat.map = this.envelopeTex;
    this.envelopeMat.needsUpdate = true;
    oldTex.dispose();
    const idx = this.texturesToDispose.indexOf(oldTex);
    if (idx !== -1) this.texturesToDispose[idx] = this.envelopeTex;
    else this.texturesToDispose.push(this.envelopeTex);
  }

  public getBasePosition(): THREE.Vector3 {
    return this.baseWorldPos.clone();
  }

  /**
   * Computes world-space framing position and target for camera shots of the letterbox.
   */
  public getViewPose(distanceFromFront: number, heightOffset = 1.28): {
    camPos: THREE.Vector3;
    lookAt: THREE.Vector3;
  } {
    const forward = new THREE.Vector3(0, 0, 1).applyAxisAngle(
      new THREE.Vector3(0, 1, 0),
      this.group.rotation.y,
    );
    const right = new THREE.Vector3(1, 0, 0).applyAxisAngle(
      new THREE.Vector3(0, 1, 0),
      this.group.rotation.y,
    );

    const lookAt = this.baseWorldPos.clone().add(new THREE.Vector3(0, 1.21, 0)).addScaledVector(forward, 0.12);
    const camPos = this.baseWorldPos
      .clone()
      .add(new THREE.Vector3(0, heightOffset, 0))
      .addScaledVector(forward, distanceFromFront)
      .addScaledVector(right, 0.15);

    return { camPos, lookAt };
  }

  /**
   * Updates animated door opening, signal flag lowering, and envelope extraction.
   * @param openProgress 0 (closed) -> 1 (flap open horizontally, envelope visible)
   * @param extractProgress 0 (grounded inside) -> 1 (glided gently out & tucked behind letter)
   */
  public updateAnimation(openProgress: number, extractProgress: number, time: number): void {
    const o = clamp(openProgress, 0, 1);
    const e = clamp(extractProgress, 0, 1);

    // 1. Latch rotates first (0..0.24)
    const latchT = smoothstep(0, 0.24, o);
    this.latchPivot.rotation.z = latchT * 1.35;

    // 2. Door flap swings smoothly down to a natural horizontal stop (86 deg, NOT an oversized ramp)
    const doorT = smoothstep(0.14, 1.0, o);
    const doorEase = 1 - Math.pow(1 - doorT, 2.5);
    this.doorPivot.rotation.x = doorEase * (Math.PI * 0.48);

    // 3. Signal flag tilts gently down as you open the mailbox
    this.flagPivot.rotation.x = -0.14 + doorEase * 1.42;

    // 4. Restrained warm interior light illuminates the wax seal & cream envelope cleanly
    this.envelopeGlowLight.intensity = doorEase * 0.18 * (1 - e * 0.65);

    // 5. Envelope stays cleanly grounded on interior floor while peeking forward, then extracts smoothly
    const peekZ = this.envelopeRestZ + doorEase * 0.085;
    const targetForwardZ = 0.48;
    const extractEase = e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2;

    this.envelopeGroup.position.set(
      0,
      this.envelopeBaseY + extractEase * 0.145 + Math.sin(time * 2.1) * 0.002 * doorEase * (1 - e) * extractEase,
      peekZ + (targetForwardZ - peekZ) * extractEase,
    );
    this.envelopeGroup.rotation.set(
      extractEase * 1.05,
      -0.04 * (1 - extractEase),
      0,
    );
    // Tuck envelope gracefully out of sight once fully extracted so it never pokes behind the open letter
    const hideScale = 1 - smoothstep(0.76, 0.98, e);
    this.envelopeGroup.scale.setScalar((1 + extractEase * 0.38) * hideScale);
    this.envelopeGroup.visible = e < 0.98;
  }

  public reset(time: number): void {
    this.updateAnimation(0, 0, time);
    this.envelopeGroup.visible = true;
    this.envelopeGroup.scale.setScalar(1);
    this.envelopeGlowLight.intensity = 0;
  }

  public dispose(): void {
    for (const g of this.geometriesToDispose) g.dispose();
    for (const m of this.materialsToDispose) m.dispose();
    for (const t of this.texturesToDispose) t.dispose();
  }
}
