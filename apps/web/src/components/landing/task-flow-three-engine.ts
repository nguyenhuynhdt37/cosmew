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
  Raycaster,
  Scene,
  SphereGeometry,
  TorusGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
  type Texture,
} from 'three';

export type TaskFlowNodeId =
  'intake' | 'orchestrate' | 'subExplorer' | 'coderMcp' | 'bgShell' | 'dispatcher' | 'sandboxVerify' | 'sqliteWal';

export interface TaskFlowEngineNodeInput {
  readonly id: TaskFlowNodeId;
  readonly stageIndex: number;
  readonly pos: readonly [number, number, number];
  readonly labelOffset: number;
}

export interface TaskFlowPlaybackState {
  readonly isInViewport: boolean;
  readonly isTabVisible: boolean;
  readonly prefersReducedMotion: boolean;
}

export interface TaskFlowThreeEngineOptions {
  readonly container: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly nodes: readonly TaskFlowEngineNodeInput[];
  readonly initialStageIndex: number;
  readonly initialZoomPercent: number;
  readonly initialPlaybackState: TaskFlowPlaybackState;
  readonly getLabelElement: (id: TaskFlowNodeId) => HTMLElement | null;
  readonly getSelfHealLabelElement: () => HTMLElement | null;
  readonly onSelectStage: (stageIndex: number) => void;
  readonly onContextLost: () => void;
  readonly onContextRestored: () => void;
}

export interface TaskFlowThreeEngineController {
  setActiveStage: (stageIndex: number) => void;
  setZoomPercent: (zoomPercent: number) => void;
  setPlaybackState: (state: TaskFlowPlaybackState) => void;
  resetOrbit: () => void;
  dispose: () => void;
}

interface PipeSpec {
  readonly id: string;
  readonly from: TaskFlowNodeId;
  readonly to: TaskFlowNodeId;
  readonly activeStages: readonly number[];
  readonly colorNode: TaskFlowNodeId | 'loop';
  readonly midPointOffset?: readonly [number, number, number];
  readonly pulseCount: number;
  readonly speed: number;
}

interface NodeColorSet {
  readonly idleFill: number;
  readonly activeFill: number;
  readonly idleEdge: number;
  readonly activeEdge: number;
}

interface BuiltNode {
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

interface BuiltPipe {
  readonly spec: PipeSpec;
  readonly curve: CatmullRomCurve3;
  readonly tubeMat: MeshBasicMaterial;
  readonly pulses: Array<{
    readonly mesh: Mesh;
    readonly mat: MeshBasicMaterial;
    readonly offset: number;
  }>;
}

const GRID_Y = -1.55;

const PIPE_SPECS: readonly PipeSpec[] = [
  {
    id: 'p-intake-core',
    from: 'intake',
    to: 'orchestrate',
    activeStages: [0, 1],
    colorNode: 'intake',
    pulseCount: 3,
    speed: 0.34,
  },
  {
    id: 'p-core-sub',
    from: 'orchestrate',
    to: 'subExplorer',
    activeStages: [1, 2],
    colorNode: 'subExplorer',
    midPointOffset: [0, 0.42, -0.25],
    pulseCount: 2,
    speed: 0.36,
  },
  {
    id: 'p-core-coder',
    from: 'orchestrate',
    to: 'coderMcp',
    activeStages: [1, 2],
    colorNode: 'coderMcp',
    pulseCount: 2,
    speed: 0.38,
  },
  {
    id: 'p-core-bg',
    from: 'orchestrate',
    to: 'bgShell',
    activeStages: [1, 2],
    colorNode: 'bgShell',
    midPointOffset: [0, -0.32, 0.25],
    pulseCount: 2,
    speed: 0.33,
  },
  {
    id: 'p-sub-disp',
    from: 'subExplorer',
    to: 'dispatcher',
    activeStages: [2, 3],
    colorNode: 'subExplorer',
    midPointOffset: [0, 0.32, -0.2],
    pulseCount: 2,
    speed: 0.37,
  },
  {
    id: 'p-coder-disp',
    from: 'coderMcp',
    to: 'dispatcher',
    activeStages: [2, 3],
    colorNode: 'coderMcp',
    pulseCount: 2,
    speed: 0.4,
  },
  {
    id: 'p-bg-disp',
    from: 'bgShell',
    to: 'dispatcher',
    activeStages: [2, 3],
    colorNode: 'bgShell',
    midPointOffset: [0, -0.24, 0.2],
    pulseCount: 2,
    speed: 0.35,
  },
  {
    id: 'p-disp-sandbox',
    from: 'dispatcher',
    to: 'sandboxVerify',
    activeStages: [3, 4],
    colorNode: 'sandboxVerify',
    pulseCount: 3,
    speed: 0.4,
  },
  {
    id: 'p-self-heal',
    from: 'sandboxVerify',
    to: 'orchestrate',
    activeStages: [4],
    colorNode: 'loop',
    midPointOffset: [1.55, 2.55, -1.15],
    pulseCount: 3,
    speed: 0.28,
  },
  {
    id: 'p-sandbox-sqlite',
    from: 'sandboxVerify',
    to: 'sqliteWal',
    activeStages: [4, 5],
    colorNode: 'sqliteWal',
    pulseCount: 3,
    speed: 0.38,
  },
];

const LIGHT_NODE_PALETTE: Record<TaskFlowNodeId, NodeColorSet> = {
  intake: {idleFill: 0xe0f2fe, activeFill: 0xbae6fd, idleEdge: 0x0284c7, activeEdge: 0x0369a1},
  orchestrate: {idleFill: 0xffedd5, activeFill: 0xfed7aa, idleEdge: 0xc2410c, activeEdge: 0x9a3412},
  subExplorer: {idleFill: 0xede9fe, activeFill: 0xddd6fe, idleEdge: 0x7c3aed, activeEdge: 0x5b21b6},
  coderMcp: {idleFill: 0xfef3c7, activeFill: 0xfde68a, idleEdge: 0xd97706, activeEdge: 0xb45309},
  bgShell: {idleFill: 0xccfbf1, activeFill: 0x99f6e4, idleEdge: 0x0d9488, activeEdge: 0x0f766e},
  dispatcher: {idleFill: 0xffe4e6, activeFill: 0xfecdd3, idleEdge: 0xe11d48, activeEdge: 0xbe123c},
  sandboxVerify: {idleFill: 0xd1fae5, activeFill: 0xa7f3d0, idleEdge: 0x059669, activeEdge: 0x047857},
  sqliteWal: {idleFill: 0xdbeafe, activeFill: 0xbfdbfe, idleEdge: 0x2563eb, activeEdge: 0x1d4ed8},
};

const DARK_NODE_PALETTE: Record<TaskFlowNodeId, NodeColorSet> = {
  intake: {idleFill: 0x112436, activeFill: 0x163854, idleEdge: 0x38bdf8, activeEdge: 0x7dd3fc},
  orchestrate: {idleFill: 0x2b1914, activeFill: 0x42231a, idleEdge: 0xd77757, activeEdge: 0xfba082},
  subExplorer: {idleFill: 0x211a3a, activeFill: 0x33265c, idleEdge: 0xa78bfa, activeEdge: 0xc4b5fd},
  coderMcp: {idleFill: 0x2c2110, activeFill: 0x453214, idleEdge: 0xf59e0b, activeEdge: 0xfcd34d},
  bgShell: {idleFill: 0x102a2a, activeFill: 0x164240, idleEdge: 0x2dd4bf, activeEdge: 0x5eead4},
  dispatcher: {idleFill: 0x2e1520, activeFill: 0x4a1d2f, idleEdge: 0xfb7185, activeEdge: 0xfda4af},
  sandboxVerify: {idleFill: 0x112a20, activeFill: 0x184231, idleEdge: 0x34d399, activeEdge: 0x6ee7b7},
  sqliteWal: {idleFill: 0x13203b, activeFill: 0x1d335e, idleEdge: 0x60a5fa, activeEdge: 0x93c5fd},
};

function getScenePalette(isLight: boolean) {
  if (isLight) {
    return {
      gridMain: 0xd0d0c7,
      gridSub: 0xe7e7e0,
      loopIdle: 0xea580c,
      loopActive: 0xc2410c,
      nodes: LIGHT_NODE_PALETTE,
    };
  }
  return {
    gridMain: 0x282d3a,
    gridSub: 0x171a23,
    loopIdle: 0xfb923c,
    loopActive: 0xfdba74,
    nodes: DARK_NODE_PALETTE,
  };
}

function collectMaterialTextures(material: Material, textures: Set<Texture>) {
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    if (value && typeof value === 'object' && 'isTexture' in value && (value as Texture).isTexture) {
      textures.add(value as Texture);
    }
  }
}

export function mountTaskFlowThreeEngine({
  container,
  canvas,
  nodes,
  initialStageIndex,
  initialZoomPercent,
  initialPlaybackState,
  getLabelElement,
  getSelfHealLabelElement,
  onSelectStage,
  onContextLost,
  onContextRestored,
}: TaskFlowThreeEngineOptions): TaskFlowThreeEngineController {
  const renderer = new WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new Scene();
  const rect = container.getBoundingClientRect();
  let width = Math.max(300, Math.floor(rect.width || 960));
  let height = Math.max(320, Math.floor(rect.height || 520));
  renderer.setSize(width, height, false);

  const camera = new PerspectiveCamera(37, width / height, 0.1, 100);

  const ambientLight = new AmbientLight(0xffffff, 1.4);
  scene.add(ambientLight);

  const keyLight = new DirectionalLight(0xffffff, 1.5);
  keyLight.position.set(6, 12, 9);
  scene.add(keyLight);

  const rimLight = new DirectionalLight(0xd77757, 0.55);
  rimLight.position.set(-8, 4, -7);
  scene.add(rimLight);

  let isLight = document.documentElement.dataset.theme === 'light';
  let palette = getScenePalette(isLight);

  let gridHelper = new GridHelper(22, 22, palette.gridMain, palette.gridSub);
  gridHelper.position.y = GRID_Y;
  scene.add(gridHelper);

  const rebuildGrid = () => {
    scene.remove(gridHelper);
    gridHelper.geometry.dispose();
    if (Array.isArray(gridHelper.material)) {
      gridHelper.material.forEach(mat => mat.dispose());
    } else {
      gridHelper.material.dispose();
    }
    gridHelper = new GridHelper(22, 22, palette.gridMain, palette.gridSub);
    gridHelper.position.y = GRID_Y;
    scene.add(gridHelper);
  };

  const builtNodes = new Map<TaskFlowNodeId, BuiltNode>();
  const nodePosById = new Map<TaskFlowNodeId, readonly [number, number, number]>();
  const clickableMeshes: Object3D[] = [];

  for (const spec of nodes) {
    nodePosById.set(spec.id, spec.pos);
  }

  const makePolygonRing = (radius: number, sides: number, color: number, opacity = 0.72) => {
    const pts: Vector3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      pts.push(new Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
    }
    const geom = new BufferGeometry().setFromPoints(pts);
    const mat = new LineBasicMaterial({color, transparent: true, opacity});
    return {ring: new LineLoop(geom, mat), mat};
  };

  for (const spec of nodes) {
    const nodePal = palette.nodes[spec.id];
    const group = new Group();
    group.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);

    const materials: MeshStandardMaterial[] = [];
    const edgeMats: LineBasicMaterial[] = [];
    const extraRings: Object3D[] = [];
    const extraMats: LineBasicMaterial[] = [];
    const spinners: Object3D[] = [];

    const registerPart = (
      geom: BufferGeometry,
      parent: Object3D,
      options?: {
        y?: number;
        rotX?: number;
        rotY?: number;
        rotZ?: number;
        edgeThreshold?: number;
        transparent?: boolean;
        opacity?: number;
        depthWrite?: boolean;
        spin?: boolean;
      },
    ) => {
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
      const wire = new LineSegments(edgeGeom, edgeMat);
      mesh.add(wire);

      parent.add(mesh);
      materials.push(mat);
      edgeMats.push(edgeMat);
      clickableMeshes.push(mesh);
      if (options?.spin) {
        spinners.push(mesh);
      }
      return mesh;
    };

    let beaconY = 0.85;

    if (spec.id === 'intake') {
      const frustumGeom = new CylinderGeometry(0.68, 1.05, 1.08, 4);
      registerPart(frustumGeom, group, {rotY: Math.PI / 4});
      const halo = makePolygonRing(0.86, 20, nodePal.idleEdge, 0.72);
      halo.ring.position.y = 0.68;
      group.add(halo.ring);
      extraRings.push(halo.ring);
      extraMats.push(halo.mat);
      beaconY = 0.88;
    } else if (spec.id === 'orchestrate') {
      const octGeom = new OctahedronGeometry(0.96, 0);
      registerPart(octGeom, group, {spin: true});
      const gyroA = makePolygonRing(1.26, 24, nodePal.idleEdge, 0.75);
      gyroA.ring.rotation.set(0.34, 0, 0.14);
      group.add(gyroA.ring);
      extraRings.push(gyroA.ring);
      extraMats.push(gyroA.mat);

      const gyroB = makePolygonRing(1.42, 24, nodePal.idleEdge, 0.55);
      gyroB.ring.rotation.set(-0.28, 0, -0.18);
      group.add(gyroB.ring);
      extraRings.push(gyroB.ring);
      extraMats.push(gyroB.mat);
      beaconY = 1.12;
    } else if (spec.id === 'subExplorer') {
      const icoGeom = new IcosahedronGeometry(0.82, 0);
      registerPart(icoGeom, group, {spin: true});
      const scanRing = makePolygonRing(1.08, 24, nodePal.idleEdge, 0.72);
      group.add(scanRing.ring);
      extraRings.push(scanRing.ring);
      extraMats.push(scanRing.mat);
      beaconY = 0.98;
    } else if (spec.id === 'coderMcp') {
      const dodGeom = new DodecahedronGeometry(0.86, 0);
      registerPart(dodGeom, group, {spin: true});
      const hexBelt = makePolygonRing(1.12, 6, nodePal.idleEdge, 0.76);
      group.add(hexBelt.ring);
      extraRings.push(hexBelt.ring);
      extraMats.push(hexBelt.mat);
      beaconY = 1.0;
    } else if (spec.id === 'bgShell') {
      const tiltGroup = new Group();
      tiltGroup.rotation.x = Math.PI * 0.36;
      group.add(tiltGroup);
      const torusGeom = new TorusGeometry(0.66, 0.23, 14, 28);
      registerPart(torusGeom, tiltGroup, {edgeThreshold: 24, spin: true});
      const coreGeom = new SphereGeometry(0.26, 14, 14);
      registerPart(coreGeom, group, {edgeThreshold: 28});
      beaconY = 0.84;
    } else if (spec.id === 'dispatcher') {
      const hexGeom = new CylinderGeometry(0.98, 0.98, 1.24, 6);
      registerPart(hexGeom, group);
      const shieldInner = makePolygonRing(1.32, 6, nodePal.idleEdge, 0.78);
      shieldInner.ring.rotation.x = 0.24;
      group.add(shieldInner.ring);
      extraRings.push(shieldInner.ring);
      extraMats.push(shieldInner.mat);

      const shieldOuter = makePolygonRing(1.52, 6, nodePal.idleEdge, 0.58);
      shieldOuter.ring.rotation.x = -0.2;
      group.add(shieldOuter.ring);
      extraRings.push(shieldOuter.ring);
      extraMats.push(shieldOuter.mat);
      beaconY = 0.9;
    } else if (spec.id === 'sandboxVerify') {
      const coreBox = new BoxGeometry(0.82, 0.82, 0.82);
      registerPart(coreBox, group, {rotY: Math.PI / 4, spin: true});
      const cageBox = new BoxGeometry(1.52, 1.42, 1.52);
      registerPart(cageBox, group, {transparent: true, opacity: 0.14, depthWrite: false});
      beaconY = 0.96;
    } else {
      const discGeom = new CylinderGeometry(0.88, 0.88, 0.32, 28);
      const offsets = [-0.44, 0, 0.44];
      for (const oy of offsets) {
        registerPart(discGeom, group, {y: oy, edgeThreshold: 25});
      }
      beaconY = 0.84;
    }

    const beaconGeom = new SphereGeometry(0.11, 14, 14);
    const beaconMat = new MeshBasicMaterial({color: nodePal.idleEdge});
    const beacon = new Mesh(beaconGeom, beaconMat);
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
    builtNodes.set(spec.id, {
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
    });
  }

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
    const tubeMesh = new Mesh(tubeGeom, tubeMat);
    scene.add(tubeMesh);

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

  // Interactive orbit, zoom & playback state
  let activeStageIndex = initialStageIndex;
  let zoomPercent = initialZoomPercent;
  let playback: TaskFlowPlaybackState = {...initialPlaybackState};
  let contextLost = false;
  let disposed = false;

  let targetAzimuth = 0.05;
  let targetPolar = 0.46;
  let currentAzimuth = targetAzimuth;
  let currentPolar = targetPolar;
  let lookTargetX = 0.05;
  let currentLookX = 0.05;
  let currentRadiusScale = zoomPercent / 100;
  let pointerDragging = false;
  let pointerDownX = 0;
  let pointerDownY = 0;
  let draggedDistance = 0;

  const projVec = new Vector3();
  const selfHealProjVec = new Vector3(2.05, 2.68, -0.55);
  const raycaster = new Raycaster();
  const ndc = new Vector2();

  let rafId = 0;
  let lastTs = performance.now();
  let simTime = 0;

  const shouldAnimate = () =>
    !disposed && !contextLost && playback.isInViewport && playback.isTabVisible && !playback.prefersReducedMotion;

  const stopLoop = () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  };

  const renderFrame = (now: number, snapImmediate = false) => {
    if (disposed || contextLost) return;

    const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    const isReduced = playback.prefersReducedMotion;
    if (!isReduced && playback.isInViewport && playback.isTabVisible) {
      simTime += dt;
    }

    const stageIdx = activeStageIndex;
    const desiredFocusX = (stageIdx - 2.5) * 0.16;
    const targetZoomFactor = zoomPercent / 100;

    if (snapImmediate || isReduced) {
      lookTargetX = desiredFocusX;
      currentLookX = desiredFocusX;
      currentAzimuth = targetAzimuth;
      currentPolar = targetPolar;
      currentRadiusScale = targetZoomFactor;
    } else {
      lookTargetX += (desiredFocusX - lookTargetX) * 0.04;
      currentLookX += (lookTargetX - currentLookX) * 0.08;
      currentAzimuth += (targetAzimuth - currentAzimuth) * 0.1;
      currentPolar += (targetPolar - currentPolar) * 0.1;
      currentRadiusScale += (targetZoomFactor - currentRadiusScale) * 0.14;
    }

    const aspect = width / Math.max(1, height);
    const distScale = aspect < 1.95 ? Math.min(1.75, 1.95 / Math.max(aspect, 0.75)) : 1;
    const camRadius = (12.2 * distScale) / currentRadiusScale;

    camera.position.x = currentLookX + Math.sin(currentAzimuth) * Math.cos(currentPolar) * camRadius;
    camera.position.y = 0.35 + Math.sin(currentPolar) * camRadius;
    camera.position.z = Math.cos(currentAzimuth) * Math.cos(currentPolar) * camRadius;
    camera.lookAt(currentLookX, 0.05, 0);

    for (const built of builtNodes.values()) {
      const nodePal = palette.nodes[built.spec.id];
      const isActive = built.spec.stageIndex === stageIdx;
      const fillColor = isActive ? nodePal.activeFill : nodePal.idleFill;
      const edgeColor = isActive ? nodePal.activeEdge : nodePal.idleEdge;

      for (const mat of built.materials) {
        mat.color.setHex(fillColor);
      }
      for (const eMat of built.edgeMats) {
        eMat.color.setHex(edgeColor);
      }
      for (const xMat of built.extraMats) {
        xMat.color.setHex(edgeColor);
        xMat.opacity = isActive ? 0.92 : 0.48;
      }
      built.beaconMat.color.setHex(edgeColor);
      built.stemMat.color.setHex(edgeColor);
      built.stemMat.opacity = isActive ? 0.65 : 0.3;
      built.padRingMat.color.setHex(edgeColor);
      built.padRingMat.opacity = isActive ? 0.72 : 0.35;

      const targetScale = isActive ? 1.1 : 1.0;
      if (isActive) {
        built.group.position.y = built.baseY + (isReduced ? 0 : Math.sin(simTime * 2.5) * 0.08);
      } else {
        built.group.position.y = built.baseY;
      }

      if (snapImmediate || isReduced) {
        built.group.scale.setScalar(targetScale);
      } else {
        const nextScale = built.group.scale.x + (targetScale - built.group.scale.x) * 0.12;
        built.group.scale.setScalar(nextScale);
      }

      if (!isReduced) {
        const rate = isActive ? 0.75 : 0.25;
        if (built.spec.id === 'bgShell' && built.spinners[0]) {
          built.spinners[0].rotation.z = simTime * (isActive ? 1.4 : 0.45);
        } else {
          for (const spinMesh of built.spinners) {
            spinMesh.rotation.y = (built.spec.id === 'sandboxVerify' ? Math.PI / 4 : 0) + simTime * rate * 0.65;
          }
        }

        built.extraRings.forEach((ring, idx) => {
          const dir = idx % 2 === 0 ? 1 : -1;
          ring.rotation.y = simTime * rate * dir;
        });
      }

      const btn = getLabelElement(built.spec.id);
      if (btn) {
        projVec.set(built.group.position.x, built.group.position.y + built.spec.labelOffset, built.group.position.z);
        projVec.project(camera);
        const px = (projVec.x * 0.5 + 0.5) * width;
        const py = (-projVec.y * 0.5 + 0.5) * height;
        const inBounds = projVec.z < 1 && px > 28 && px < width - 28 && py > 24 && py < height - 16;
        btn.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
        btn.style.opacity = inBounds ? '1' : '0';
        btn.style.pointerEvents = inBounds ? 'auto' : 'none';
      }
    }

    const selfHealLabel = getSelfHealLabelElement();
    if (selfHealLabel) {
      projVec.copy(selfHealProjVec).project(camera);
      const sx = (projVec.x * 0.5 + 0.5) * width;
      const sy = (-projVec.y * 0.5 + 0.5) * height;
      const show = projVec.z < 1 && sx > 36 && sx < width - 36 && sy > 18 && sy < height - 24;
      selfHealLabel.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
      selfHealLabel.style.opacity = show ? (stageIdx === 4 ? '1' : '0.78') : '0';
    }

    for (const pipe of builtPipes) {
      const pipeActive = pipe.spec.activeStages.includes(stageIdx);
      const activeColor =
        pipe.spec.colorNode === 'loop' ? palette.loopActive : palette.nodes[pipe.spec.colorNode].activeEdge;
      const idleColor = pipe.spec.colorNode === 'loop' ? palette.loopIdle : palette.nodes[pipe.spec.colorNode].idleEdge;

      pipe.tubeMat.color.setHex(pipeActive ? activeColor : idleColor);
      pipe.tubeMat.opacity = pipeActive ? 0.92 : 0.28;

      for (const pulse of pipe.pulses) {
        pulse.mesh.visible = pipeActive;
        if (pipeActive) {
          pulse.mat.color.setHex(activeColor);
          const t = isReduced ? pulse.offset : (simTime * pipe.spec.speed + pulse.offset) % 1;
          pipe.curve.getPointAt(t, pulse.mesh.position);
        }
      }
    }

    renderer.render(scene, camera);
  };

  const renderStaticIfVisible = () => {
    if (!disposed && !contextLost && !shouldAnimate() && playback.isInViewport && playback.isTabVisible) {
      renderFrame(performance.now(), true);
    }
  };

  const tick = (now: number) => {
    rafId = 0;
    if (!shouldAnimate()) return;
    renderFrame(now, false);
    if (shouldAnimate()) {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const syncLoop = () => {
    if (shouldAnimate()) {
      if (rafId === 0) {
        lastTs = performance.now();
        rafId = window.requestAnimationFrame(tick);
      }
    } else {
      stopLoop();
    }
  };

  const syncRendererSize = (nextW?: number, nextH?: number) => {
    if (disposed || contextLost) return;
    const rectNow = container.getBoundingClientRect();
    const resolvedW = Math.max(300, Math.floor(nextW ?? (rectNow.width || 960)));
    const resolvedH = Math.max(320, Math.floor(nextH ?? (rectNow.height || 520)));
    if (Math.abs(resolvedW - width) > 2 || Math.abs(resolvedH - height) > 2 || nextW === undefined) {
      width = resolvedW;
      height = resolvedH;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (disposed || contextLost) return;
    pointerDragging = true;
    pointerDownX = event.clientX;
    pointerDownY = event.clientY;
    draggedDistance = 0;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Ignore capture failures on synthetic pointer events.
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!pointerDragging || disposed || contextLost) return;
    const dx = event.clientX - pointerDownX;
    const dy = event.clientY - pointerDownY;
    draggedDistance += Math.abs(dx) + Math.abs(dy);
    pointerDownX = event.clientX;
    pointerDownY = event.clientY;
    targetAzimuth = Math.max(-0.62, Math.min(0.62, targetAzimuth - dx * 0.0045));
    targetPolar = Math.max(0.22, Math.min(0.84, targetPolar + dy * 0.0038));
    renderStaticIfVisible();
  };

  const onPointerUp = (event: PointerEvent) => {
    if (pointerDragging) {
      pointerDragging = false;
      try {
        canvas.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore release errors when pointer capture already ended.
      }
    }
    if (disposed || contextLost) return;
    if (draggedDistance < 7) {
      const box = canvas.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        ndc.x = ((event.clientX - box.left) / box.width) * 2 - 1;
        ndc.y = -((event.clientY - box.top) / box.height) * 2 + 1;
        raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects(clickableMeshes, false);
        const firstHit = hits[0]?.object;
        const stageIdx = firstHit?.userData?.stageIndex;
        if (typeof stageIdx === 'number') {
          onSelectStage(stageIdx);
        }
      }
    }
  };

  const onWebglContextLost = (event: Event) => {
    event.preventDefault();
    contextLost = true;
    pointerDragging = false;
    stopLoop();
    onContextLost();
  };

  const onWebglContextRestored = () => {
    if (disposed) return;
    contextLost = false;
    onContextRestored();
    syncRendererSize();
    renderFrame(performance.now(), true);
    syncLoop();
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('webglcontextlost', onWebglContextLost);
  canvas.addEventListener('webglcontextrestored', onWebglContextRestored);

  const themeObserver = new MutationObserver(() => {
    const nextIsLight = document.documentElement.dataset.theme === 'light';
    if (nextIsLight !== isLight) {
      isLight = nextIsLight;
      palette = getScenePalette(isLight);
      rebuildGrid();
      renderStaticIfVisible();
    }
  });
  themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

  const resizeObserver = new ResizeObserver(entries => {
    const entry = entries[0];
    if (!entry) return;
    const nextW = Math.max(300, Math.floor(entry.contentRect.width));
    const nextH = Math.max(320, Math.floor(entry.contentRect.height));
    if (Math.abs(nextW - width) > 2 || Math.abs(nextH - height) > 2) {
      syncRendererSize(nextW, nextH);
      renderStaticIfVisible();
    }
  });
  resizeObserver.observe(container);

  // Always draw one crisp initial frame before deciding whether the loop runs.
  renderFrame(performance.now(), true);
  syncLoop();

  return {
    setActiveStage(stageIndex: number) {
      if (disposed || activeStageIndex === stageIndex) return;
      activeStageIndex = stageIndex;
      renderStaticIfVisible();
    },
    setZoomPercent(nextZoomPercent: number) {
      if (disposed || zoomPercent === nextZoomPercent) return;
      zoomPercent = nextZoomPercent;
      renderStaticIfVisible();
    },
    setPlaybackState(nextPlaybackState: TaskFlowPlaybackState) {
      if (disposed) return;
      const wasActiveStatic = playback.isInViewport && playback.isTabVisible;
      playback = {...nextPlaybackState};
      const isNowActive = playback.isInViewport && playback.isTabVisible;
      if (!shouldAnimate()) {
        stopLoop();
        if (isNowActive && (!wasActiveStatic || playback.prefersReducedMotion)) {
          renderFrame(performance.now(), true);
        }
        return;
      }
      syncLoop();
    },
    resetOrbit() {
      if (disposed) return;
      targetAzimuth = 0.05;
      targetPolar = 0.46;
      lookTargetX = 0.05;
      renderStaticIfVisible();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopLoop();

      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('webglcontextlost', onWebglContextLost);
      canvas.removeEventListener('webglcontextrestored', onWebglContextRestored);

      themeObserver.disconnect();
      resizeObserver.disconnect();

      const geometries = new Set<BufferGeometry>();
      const materials = new Set<Material>();
      const textures = new Set<Texture>();

      scene.traverse(obj => {
        if ('geometry' in obj && obj.geometry) {
          geometries.add(obj.geometry as BufferGeometry);
        }
        if ('material' in obj && obj.material) {
          const matOrList = obj.material as Material | Material[];
          if (Array.isArray(matOrList)) {
            for (const mat of matOrList) {
              materials.add(mat);
              collectMaterialTextures(mat, textures);
            }
          } else {
            materials.add(matOrList);
            collectMaterialTextures(matOrList, textures);
          }
        }
        if ('dispose' in obj && typeof (obj as {dispose?: unknown}).dispose === 'function') {
          (obj as {dispose: () => void}).dispose();
        }
      });

      for (const tex of textures) tex.dispose();
      for (const mat of materials) mat.dispose();
      for (const geom of geometries) geom.dispose();

      scene.clear();
      builtNodes.clear();
      builtPipes.length = 0;
      clickableMeshes.length = 0;

      renderer.dispose();
    },
  };
}
