import {
  AmbientLight,
  BoxGeometry,
  BufferGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  DirectionalLight,
  DodecahedronGeometry,
  EdgesGeometry,
  GridHelper,
  Group,
  IcosahedronGeometry,
  Line,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector3,
  type Object3D,
} from 'three';
import {CAMERA_CONFIG, GRID_DIVISIONS, GRID_SIZE, GRID_Y, LIGHTING_CONFIG, PIPE_SPECS} from './scene-specs';
import type {PipeSpec, ScenePalette, TaskFlowEngineNodeInput, TaskFlowNodeId} from './types';

export interface BuiltNode {
  readonly spec: TaskFlowEngineNodeInput;
  readonly group: Group;
  readonly materials: MeshStandardMaterial[];
  readonly edgeMats: LineBasicMaterial[];
  readonly extraRings: Object3D[];
  readonly extraMats: LineBasicMaterial[];
  readonly spinners: Object3D[];
  readonly beaconMat: MeshBasicMaterial;
  readonly stemMat: LineBasicMaterial;
  readonly padRingMat: LineBasicMaterial;
  readonly baseY: number;
}

export interface BuiltPipe {
  readonly spec: PipeSpec;
  readonly curve: CatmullRomCurve3;
  readonly tubeMat: MeshBasicMaterial;
  readonly pulses: Array<{
    readonly mesh: Mesh;
    readonly mat: MeshBasicMaterial;
    readonly offset: number;
  }>;
}

export interface BuiltTaskFlowScene {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly builtNodes: Map<TaskFlowNodeId, BuiltNode>;
  readonly builtPipes: BuiltPipe[];
  readonly clickableMeshes: Object3D[];
  readonly rebuildGrid: (nextPalette: ScenePalette) => void;
}

interface RegisterPartOptions {
  y?: number;
  rotX?: number;
  rotY?: number;
  rotZ?: number;
  edgeThreshold?: number;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  spin?: boolean;
}

function makePolygonRing(radius: number, sides: number, color: number, opacity = 0.72) {
  const pts: Vector3[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    pts.push(new Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
  }
  const geom = new BufferGeometry().setFromPoints(pts);
  const mat = new LineBasicMaterial({color, transparent: true, opacity});
  return {ring: new LineLoop(geom, mat), mat};
}

function buildNodeGroup(
  spec: TaskFlowEngineNodeInput,
  palette: ScenePalette,
  scene: Scene,
  clickableMeshes: Object3D[],
): BuiltNode {
  const nodePal = palette.nodes[spec.id];
  const group = new Group();
  group.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);

  const materials: MeshStandardMaterial[] = [];
  const edgeMats: LineBasicMaterial[] = [];
  const extraRings: Object3D[] = [];
  const extraMats: LineBasicMaterial[] = [];
  const spinners: Object3D[] = [];

  const registerPart = (geom: BufferGeometry, parent: Object3D, options?: RegisterPartOptions) => {
    const mat = new MeshStandardMaterial({
      color: nodePal.idleFill,
      roughness: 0.7,
      metalness: 0.14,
      transparent: options?.transparent ?? false,
      opacity: options?.opacity ?? 1,
      depthWrite: options?.depthWrite ?? true,
    });
    const mesh = new Mesh(geom, mat);
    if (options?.y !== undefined) mesh.position.y = options.y;
    if (options?.rotX !== undefined) mesh.rotation.x = options.rotX;
    if (options?.rotY !== undefined) mesh.rotation.y = options.rotY;
    if (options?.rotZ !== undefined) mesh.rotation.z = options.rotZ;
    mesh.userData = {stageIndex: spec.stageIndex};

    const edgeGeom =
      options?.edgeThreshold !== undefined ? new EdgesGeometry(geom, options.edgeThreshold) : new EdgesGeometry(geom);
    const edgeMat = new LineBasicMaterial({color: nodePal.idleEdge});
    mesh.add(new LineSegments(edgeGeom, edgeMat));

    parent.add(mesh);
    materials.push(mat);
    edgeMats.push(edgeMat);
    clickableMeshes.push(mesh);
    if (options?.spin) {
      spinners.push(mesh);
    }
    return mesh;
  };

  const addRing = (radius: number, sides: number, opacity: number, configure?: (ring: LineLoop) => void) => {
    const {ring, mat} = makePolygonRing(radius, sides, nodePal.idleEdge, opacity);
    configure?.(ring);
    group.add(ring);
    extraRings.push(ring);
    extraMats.push(mat);
  };

  let beaconY = 0.85;

  if (spec.id === 'intake') {
    registerPart(new CylinderGeometry(0.68, 1.05, 1.08, 4), group, {rotY: Math.PI / 4});
    addRing(0.86, 20, 0.72, ring => {
      ring.position.y = 0.68;
    });
    beaconY = 0.88;
  } else if (spec.id === 'orchestrate') {
    registerPart(new OctahedronGeometry(0.96, 0), group, {spin: true});
    addRing(1.26, 24, 0.75, ring => ring.rotation.set(0.34, 0, 0.14));
    addRing(1.42, 24, 0.55, ring => ring.rotation.set(-0.28, 0, -0.18));
    beaconY = 1.12;
  } else if (spec.id === 'subExplorer') {
    registerPart(new IcosahedronGeometry(0.82, 0), group, {spin: true});
    addRing(1.08, 24, 0.72);
    beaconY = 0.98;
  } else if (spec.id === 'coderMcp') {
    registerPart(new DodecahedronGeometry(0.86, 0), group, {spin: true});
    addRing(1.12, 6, 0.76);
    beaconY = 1.0;
  } else if (spec.id === 'bgShell') {
    const tiltGroup = new Group();
    tiltGroup.rotation.x = Math.PI * 0.36;
    group.add(tiltGroup);
    registerPart(new TorusGeometry(0.66, 0.23, 14, 28), tiltGroup, {edgeThreshold: 24, spin: true});
    registerPart(new SphereGeometry(0.26, 14, 14), group, {edgeThreshold: 28});
    beaconY = 0.84;
  } else if (spec.id === 'dispatcher') {
    registerPart(new CylinderGeometry(0.98, 0.98, 1.24, 6), group);
    addRing(1.32, 6, 0.78, ring => {
      ring.rotation.x = 0.24;
    });
    addRing(1.52, 6, 0.58, ring => {
      ring.rotation.x = -0.2;
    });
    beaconY = 0.9;
  } else if (spec.id === 'sandboxVerify') {
    registerPart(new BoxGeometry(0.82, 0.82, 0.82), group, {rotY: Math.PI / 4, spin: true});
    registerPart(new BoxGeometry(1.52, 1.42, 1.52), group, {transparent: true, opacity: 0.14, depthWrite: false});
    beaconY = 0.96;
  } else {
    const discGeom = new CylinderGeometry(0.88, 0.88, 0.32, 28);
    for (const oy of [-0.44, 0, 0.44]) {
      registerPart(discGeom, group, {y: oy, edgeThreshold: 25});
    }
    beaconY = 0.84;
  }

  const beaconMat = new MeshBasicMaterial({color: nodePal.idleEdge});
  const beacon = new Mesh(new SphereGeometry(0.11, 14, 14), beaconMat);
  beacon.position.y = beaconY;
  group.add(beacon);

  const stemTopY = spec.pos[1] - 0.35;
  const stemGeom = new BufferGeometry().setFromPoints([
    new Vector3(spec.pos[0], GRID_Y, spec.pos[2]),
    new Vector3(spec.pos[0], Math.max(GRID_Y + 0.15, stemTopY), spec.pos[2]),
  ]);
  const stemMat = new LineBasicMaterial({
    color: nodePal.idleEdge,
    transparent: true,
    opacity: 0.32,
  });
  scene.add(new Line(stemGeom, stemMat));

  const pad = makePolygonRing(0.42, 16, nodePal.idleEdge, 0.38);
  pad.ring.position.set(spec.pos[0], GRID_Y + 0.01, spec.pos[2]);
  scene.add(pad.ring);

  scene.add(group);
  return {
    spec,
    group,
    materials,
    edgeMats,
    extraRings,
    extraMats,
    spinners,
    beaconMat,
    stemMat,
    padRingMat: pad.mat,
    baseY: spec.pos[1],
  };
}

function buildPipes(
  nodePosById: ReadonlyMap<TaskFlowNodeId, readonly [number, number, number]>,
  palette: ScenePalette,
  scene: Scene,
): BuiltPipe[] {
  const builtPipes: BuiltPipe[] = [];
  const pulseGeom = new SphereGeometry(0.125, 12, 12);

  for (const pSpec of PIPE_SPECS) {
    const fromPos = nodePosById.get(pSpec.from);
    const toPos = nodePosById.get(pSpec.to);
    if (!fromPos || !toPos) continue;

    const vFrom = new Vector3(fromPos[0], fromPos[1], fromPos[2]);
    const vTo = new Vector3(toPos[0], toPos[1], toPos[2]);
    const mid = vFrom.clone().lerp(vTo, 0.5);
    if (pSpec.midPointOffset) {
      mid.x += pSpec.midPointOffset[0];
      mid.y += pSpec.midPointOffset[1];
      mid.z += pSpec.midPointOffset[2];
    }
    const curve = new CatmullRomCurve3([vFrom, mid, vTo]);
    const tubeGeom = new TubeGeometry(curve, pSpec.colorNode === 'loop' ? 60 : 32, 0.052, 10, false);
    const initColor = pSpec.colorNode === 'loop' ? palette.loopIdle : palette.nodes[pSpec.colorNode].idleEdge;
    const tubeMat = new MeshBasicMaterial({
      color: initColor,
      transparent: true,
      opacity: 0.28,
    });
    scene.add(new Mesh(tubeGeom, tubeMat));

    const pulses: BuiltPipe['pulses'] = [];
    for (let i = 0; i < pSpec.pulseCount; i++) {
      const pMat = new MeshBasicMaterial({color: initColor});
      const pMesh = new Mesh(pulseGeom, pMat);
      scene.add(pMesh);
      pulses.push({
        mesh: pMesh,
        mat: pMat,
        offset: i / pSpec.pulseCount,
      });
    }

    builtPipes.push({spec: pSpec, curve, tubeMat, pulses});
  }

  return builtPipes;
}

export function buildTaskFlowScene(
  nodes: readonly TaskFlowEngineNodeInput[],
  initialPalette: ScenePalette,
  width: number,
  height: number,
): BuiltTaskFlowScene {
  const scene = new Scene();
  const camera = new PerspectiveCamera(CAMERA_CONFIG.fov, width / height, CAMERA_CONFIG.near, CAMERA_CONFIG.far);

  scene.add(new AmbientLight(LIGHTING_CONFIG.ambient.color, LIGHTING_CONFIG.ambient.intensity));

  const keyLight = new DirectionalLight(LIGHTING_CONFIG.key.color, LIGHTING_CONFIG.key.intensity);
  keyLight.position.set(...LIGHTING_CONFIG.key.pos);
  scene.add(keyLight);

  const rimLight = new DirectionalLight(LIGHTING_CONFIG.rim.color, LIGHTING_CONFIG.rim.intensity);
  rimLight.position.set(...LIGHTING_CONFIG.rim.pos);
  scene.add(rimLight);

  let gridHelper = new GridHelper(GRID_SIZE, GRID_DIVISIONS, initialPalette.gridMain, initialPalette.gridSub);
  gridHelper.position.y = GRID_Y;
  scene.add(gridHelper);

  const rebuildGrid = (nextPalette: ScenePalette) => {
    scene.remove(gridHelper);
    gridHelper.geometry.dispose();
    if (Array.isArray(gridHelper.material)) {
      gridHelper.material.forEach(mat => mat.dispose());
    } else {
      gridHelper.material.dispose();
    }
    gridHelper = new GridHelper(GRID_SIZE, GRID_DIVISIONS, nextPalette.gridMain, nextPalette.gridSub);
    gridHelper.position.y = GRID_Y;
    scene.add(gridHelper);
  };

  const builtNodes = new Map<TaskFlowNodeId, BuiltNode>();
  const nodePosById = new Map<TaskFlowNodeId, readonly [number, number, number]>();
  const clickableMeshes: Object3D[] = [];

  for (const spec of nodes) {
    nodePosById.set(spec.id, spec.pos);
    builtNodes.set(spec.id, buildNodeGroup(spec, initialPalette, scene, clickableMeshes));
  }

  const builtPipes = buildPipes(nodePosById, initialPalette, scene);

  return {scene, camera, builtNodes, builtPipes, clickableMeshes, rebuildGrid};
}
