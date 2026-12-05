import {useEffect, useRef, useState} from 'react';
import type * as THREE from 'three';
import type {Locale} from '@/lib/site-config';

export interface TaskFlowThreeCanvasProps {
  locale: Locale;
  activeStageIndex: number;
  onSelectStage: (stageIndex: number) => void;
  resetTrigger: number;
  orbitHint: string;
}

type NodeId =
  'intake' | 'orchestrate' | 'subExplorer' | 'coderMcp' | 'bgShell' | 'dispatcher' | 'sandboxVerify' | 'sqliteWal';

interface NodeSpec {
  readonly id: NodeId;
  readonly stageIndex: number;
  readonly pos: readonly [number, number, number];
  readonly labelOffset: number;
  readonly glyph: string;
  readonly dotClass: string;
  readonly activePillClass: string;
  readonly svgColor: string;
  readonly label: Record<Locale, string>;
}

interface PipeSpec {
  readonly id: string;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly activeStages: readonly number[];
  readonly colorNode: NodeId | 'loop';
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

const GRID_Y = -1.55;
const MIN_ZOOM = 75;
const MAX_ZOOM = 140;
const ZOOM_STEP = 15;

const NODE_SPECS: readonly NodeSpec[] = [
  {
    id: 'intake',
    stageIndex: 0,
    pos: [-6.15, -0.15, 0.55],
    labelOffset: 1.05,
    glyph: '▲',
    dotClass: 'bg-[#0ea5e9]',
    activePillClass:
      'border-sky-600/75 bg-sky-50/95 text-sky-800 dark:border-sky-400/80 dark:bg-[#112436]/95 dark:text-sky-200',
    svgColor: '#0ea5e9',
    label: {en: '01 · Prompt', vi: '01 · Prompt'},
  },
  {
    id: 'orchestrate',
    stageIndex: 1,
    pos: [-3.55, 0.25, -0.55],
    labelOffset: 1.28,
    glyph: '◆',
    dotClass: 'bg-[#d77757]',
    activePillClass:
      'border-[#c2410c]/75 bg-orange-50/95 text-[#9a3412] dark:border-[#d77757]/85 dark:bg-[#2b1914]/95 dark:text-[#fba082]',
    svgColor: '#d77757',
    label: {en: '02 · Core Loop', vi: '02 · Core Loop'},
  },
  {
    id: 'subExplorer',
    stageIndex: 2,
    pos: [-0.65, 0.55, -2.55],
    labelOffset: 1.12,
    glyph: '⬡',
    dotClass: 'bg-[#8b5cf6]',
    activePillClass:
      'border-violet-600/75 bg-violet-50/95 text-violet-800 dark:border-violet-400/80 dark:bg-[#211a3a]/95 dark:text-violet-200',
    svgColor: '#8b5cf6',
    label: {en: 'Subagent (/plan)', vi: 'Subagent (/plan)'},
  },
  {
    id: 'coderMcp',
    stageIndex: 2,
    pos: [-0.55, 0.0, 0.05],
    labelOffset: 1.12,
    glyph: '⬢',
    dotClass: 'bg-[#f59e0b]',
    activePillClass:
      'border-amber-600/75 bg-amber-50/95 text-amber-900 dark:border-amber-400/80 dark:bg-[#2c2110]/95 dark:text-amber-200',
    svgColor: '#f59e0b',
    label: {en: 'Coder + MCP', vi: 'Coder + MCP'},
  },
  {
    id: 'bgShell',
    stageIndex: 2,
    pos: [-0.45, -0.55, 2.55],
    labelOffset: 0.98,
    glyph: '◎',
    dotClass: 'bg-[#14b8a6]',
    activePillClass:
      'border-teal-600/75 bg-teal-50/95 text-teal-900 dark:border-teal-400/80 dark:bg-[#102a2a]/95 dark:text-teal-200',
    svgColor: '#14b8a6',
    label: {en: 'Bg /tasks (Ctrl+B)', vi: 'Nền /tasks (Ctrl+B)'},
  },
  {
    id: 'dispatcher',
    stageIndex: 3,
    pos: [2.25, 0.05, 0.15],
    labelOffset: 1.28,
    glyph: '❖',
    dotClass: 'bg-[#f43f5e]',
    activePillClass:
      'border-rose-600/75 bg-rose-50/95 text-rose-800 dark:border-rose-400/80 dark:bg-[#2e1520]/95 dark:text-rose-200',
    svgColor: '#f43f5e',
    label: {en: '04 · ToolDispatcher', vi: '04 · ToolDispatcher'},
  },
  {
    id: 'sandboxVerify',
    stageIndex: 4,
    pos: [4.55, -0.35, 1.75],
    labelOffset: 1.15,
    glyph: '▣',
    dotClass: 'bg-[#10b981]',
    activePillClass:
      'border-emerald-600/75 bg-emerald-50/95 text-emerald-800 dark:border-emerald-400/80 dark:bg-[#112a20]/95 dark:text-emerald-200',
    svgColor: '#10b981',
    label: {en: '05 · Sandbox QA', vi: '05 · Sandbox QA'},
  },
  {
    id: 'sqliteWal',
    stageIndex: 5,
    pos: [6.25, 0.35, -1.35],
    labelOffset: 1.18,
    glyph: '⛁',
    dotClass: 'bg-[#3b82f6]',
    activePillClass:
      'border-blue-600/75 bg-blue-50/95 text-blue-800 dark:border-blue-400/80 dark:bg-[#13203b]/95 dark:text-blue-200',
    svgColor: '#3b82f6',
    label: {en: '06 · SQLite WAL', vi: '06 · SQLite WAL'},
  },
];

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

const LIGHT_NODE_PALETTE: Record<NodeId, NodeColorSet> = {
  intake: {idleFill: 0xe0f2fe, activeFill: 0xbae6fd, idleEdge: 0x0284c7, activeEdge: 0x0369a1},
  orchestrate: {idleFill: 0xffedd5, activeFill: 0xfed7aa, idleEdge: 0xc2410c, activeEdge: 0x9a3412},
  subExplorer: {idleFill: 0xede9fe, activeFill: 0xddd6fe, idleEdge: 0x7c3aed, activeEdge: 0x5b21b6},
  coderMcp: {idleFill: 0xfef3c7, activeFill: 0xfde68a, idleEdge: 0xd97706, activeEdge: 0xb45309},
  bgShell: {idleFill: 0xccfbf1, activeFill: 0x99f6e4, idleEdge: 0x0d9488, activeEdge: 0x0f766e},
  dispatcher: {idleFill: 0xffe4e6, activeFill: 0xfecdd3, idleEdge: 0xe11d48, activeEdge: 0xbe123c},
  sandboxVerify: {idleFill: 0xd1fae5, activeFill: 0xa7f3d0, idleEdge: 0x059669, activeEdge: 0x047857},
  sqliteWal: {idleFill: 0xdbeafe, activeFill: 0xbfdbfe, idleEdge: 0x2563eb, activeEdge: 0x1d4ed8},
};

const DARK_NODE_PALETTE: Record<NodeId, NodeColorSet> = {
  intake: {idleFill: 0x112436, activeFill: 0x163854, idleEdge: 0x38bdf8, activeEdge: 0x7dd3fc},
  orchestrate: {idleFill: 0x2b1914, activeFill: 0x42231a, idleEdge: 0xd77757, activeEdge: 0xfba082},
  subExplorer: {idleFill: 0x211a3a, activeFill: 0x33265c, idleEdge: 0xa78bfa, activeEdge: 0xc4b5fd},
  coderMcp: {idleFill: 0x2c2110, activeFill: 0x453214, idleEdge: 0xf59e0b, activeEdge: 0xfcd34d},
  bgShell: {idleFill: 0x102a2a, activeFill: 0x164240, idleEdge: 0x2dd4bf, activeEdge: 0x5eead4},
  dispatcher: {idleFill: 0x2e1520, activeFill: 0x4a1d2f, idleEdge: 0xfb7185, activeEdge: 0xfda4af},
  sandboxVerify: {idleFill: 0x112a20, activeFill: 0x184231, idleEdge: 0x34d399, activeEdge: 0x6ee7b7},
  sqliteWal: {idleFill: 0x13203b, activeFill: 0x1d335e, idleEdge: 0x60a5fa, activeEdge: 0x93c5fd},
};

function getNodePos(id: NodeId): readonly [number, number, number] {
  return NODE_SPECS.find(n => n.id === id)!.pos;
}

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

export function TaskFlowThreeCanvas({
  locale,
  activeStageIndex,
  onSelectStage,
  resetTrigger,
  orbitHint,
}: TaskFlowThreeCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const selfHealLabelRef = useRef<HTMLDivElement | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const [zoomPercent, setZoomPercent] = useState(100);

  const zoomRef = useRef(zoomPercent);
  zoomRef.current = zoomPercent;

  const activeStageRef = useRef(activeStageIndex);
  activeStageRef.current = activeStageIndex;

  const onSelectStageRef = useRef(onSelectStage);
  onSelectStageRef.current = onSelectStage;

  const resetOrbitRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (resetTrigger > 0) {
      resetOrbitRef.current?.();
      setZoomPercent(100);
    }
  }, [resetTrigger]);

  const adjustZoom = (delta: number) => {
    setZoomPercent(prev => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev + delta)));
  };

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let cancelled = false;
    let cleanupRuntime: (() => void) | undefined;

    void (async () => {
      try {
        const THREE = await import('three');
        if (cancelled) return;

        const renderer = new THREE.WebGLRenderer({
          canvas,
          antialias: true,
          alpha: true,
          powerPreference: 'high-performance',
        });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

        const scene = new THREE.Scene();
        const rect = container.getBoundingClientRect();
        let width = Math.max(300, Math.floor(rect.width || 960));
        let height = Math.max(320, Math.floor(rect.height || 520));
        renderer.setSize(width, height, false);

        const camera = new THREE.PerspectiveCamera(37, width / height, 0.1, 100);

        const ambientLight = new THREE.AmbientLight(0xffffff, 1.4);
        scene.add(ambientLight);

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
        keyLight.position.set(6, 12, 9);
        scene.add(keyLight);

        const rimLight = new THREE.DirectionalLight(0xd77757, 0.55);
        rimLight.position.set(-8, 4, -7);
        scene.add(rimLight);

        let isLight = document.documentElement.dataset.theme === 'light';
        let palette = getScenePalette(isLight);

        // Architectural CAD floor grid
        let gridHelper = new THREE.GridHelper(22, 22, palette.gridMain, palette.gridSub);
        gridHelper.position.y = GRID_Y;
        scene.add(gridHelper);

        const rebuildGrid = () => {
          scene.remove(gridHelper);
          gridHelper.geometry.dispose();
          if (Array.isArray(gridHelper.material)) {
            gridHelper.material.forEach(m => m.dispose());
          } else {
            gridHelper.material.dispose();
          }
          gridHelper = new THREE.GridHelper(22, 22, palette.gridMain, palette.gridSub);
          gridHelper.position.y = GRID_Y;
          scene.add(gridHelper);
        };

        interface BuiltNode {
          spec: NodeSpec;
          group: THREE.Group;
          materials: THREE.MeshStandardMaterial[];
          edgeMats: THREE.LineBasicMaterial[];
          extraRings: THREE.Object3D[];
          extraMats: THREE.LineBasicMaterial[];
          spinners: THREE.Object3D[];
          beaconMat: THREE.MeshBasicMaterial;
          stemMat: THREE.LineBasicMaterial;
          padRingMat: THREE.LineBasicMaterial;
          baseY: number;
        }

        const builtNodes = new Map<NodeId, BuiltNode>();
        const clickableMeshes: THREE.Object3D[] = [];

        const makePolygonRing = (radius: number, sides: number, color: number, opacity = 0.72) => {
          const pts: THREE.Vector3[] = [];
          for (let i = 0; i < sides; i++) {
            const a = (i / sides) * Math.PI * 2;
            pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius));
          }
          const geom = new THREE.BufferGeometry().setFromPoints(pts);
          const mat = new THREE.LineBasicMaterial({color, transparent: true, opacity});
          return {ring: new THREE.LineLoop(geom, mat), mat};
        };

        for (const spec of NODE_SPECS) {
          const nodePal = palette.nodes[spec.id];
          const group = new THREE.Group();
          group.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);

          const materials: THREE.MeshStandardMaterial[] = [];
          const edgeMats: THREE.LineBasicMaterial[] = [];
          const extraRings: THREE.Object3D[] = [];
          const extraMats: THREE.LineBasicMaterial[] = [];
          const spinners: THREE.Object3D[] = [];

          const registerPart = (
            geom: THREE.BufferGeometry,
            parent: THREE.Object3D,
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
            const mat = new THREE.MeshStandardMaterial({
              color: nodePal.idleFill,
              roughness: 0.7,
              metalness: 0.14,
              transparent: options?.transparent ?? false,
              opacity: options?.opacity ?? 1,
              depthWrite: options?.depthWrite ?? true,
            });
            const mesh = new THREE.Mesh(geom, mat);
            if (options?.y !== undefined) mesh.position.y = options.y;
            if (options?.rotX !== undefined) mesh.rotation.x = options.rotX;
            if (options?.rotY !== undefined) mesh.rotation.y = options.rotY;
            if (options?.rotZ !== undefined) mesh.rotation.z = options.rotZ;
            mesh.userData = {stageIndex: spec.stageIndex};

            const edgeGeom =
              options?.edgeThreshold !== undefined
                ? new THREE.EdgesGeometry(geom, options.edgeThreshold)
                : new THREE.EdgesGeometry(geom);
            const edgeMat = new THREE.LineBasicMaterial({color: nodePal.idleEdge});
            const wire = new THREE.LineSegments(edgeGeom, edgeMat);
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
            // Quadrid frustum (tapered architectural terminal pedestal)
            const frustumGeom = new THREE.CylinderGeometry(0.68, 1.05, 1.08, 4);
            registerPart(frustumGeom, group, {rotY: Math.PI / 4});
            const halo = makePolygonRing(0.86, 20, nodePal.idleEdge, 0.72);
            halo.ring.position.y = 0.68;
            group.add(halo.ring);
            extraRings.push(halo.ring);
            extraMats.push(halo.mat);
            beaconY = 0.88;
          } else if (spec.id === 'orchestrate') {
            // Core AI diamond octahedron with dual gyro rings
            const octGeom = new THREE.OctahedronGeometry(0.96, 0);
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
            // 20-faced icosahedron with horizontal scan ring
            const icoGeom = new THREE.IcosahedronGeometry(0.82, 0);
            registerPart(icoGeom, group, {spin: true});
            const scanRing = makePolygonRing(1.08, 24, nodePal.idleEdge, 0.72);
            group.add(scanRing.ring);
            extraRings.push(scanRing.ring);
            extraMats.push(scanRing.mat);
            beaconY = 0.98;
          } else if (spec.id === 'coderMcp') {
            // 12-faced dodecahedron with hexagonal belt
            const dodGeom = new THREE.DodecahedronGeometry(0.86, 0);
            registerPart(dodGeom, group, {spin: true});
            const hexBelt = makePolygonRing(1.12, 6, nodePal.idleEdge, 0.76);
            group.add(hexBelt.ring);
            extraRings.push(hexBelt.ring);
            extraMats.push(hexBelt.mat);
            beaconY = 1.0;
          } else if (spec.id === 'bgShell') {
            // Angled background turbine torus + central sphere core
            const tiltGroup = new THREE.Group();
            tiltGroup.rotation.x = Math.PI * 0.36;
            group.add(tiltGroup);
            const torusGeom = new THREE.TorusGeometry(0.66, 0.23, 14, 28);
            registerPart(torusGeom, tiltGroup, {edgeThreshold: 24, spin: true});
            const coreGeom = new THREE.SphereGeometry(0.26, 14, 14);
            registerPart(coreGeom, group, {edgeThreshold: 28});
            beaconY = 0.84;
          } else if (spec.id === 'dispatcher') {
            // Large hexagonal shield tower + counter-rotating guard rings
            const hexGeom = new THREE.CylinderGeometry(0.98, 0.98, 1.24, 6);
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
            // Dual-layer isolation cage + rotated inner cube core
            const coreBox = new THREE.BoxGeometry(0.82, 0.82, 0.82);
            registerPart(coreBox, group, {rotY: Math.PI / 4, spin: true});
            const cageBox = new THREE.BoxGeometry(1.52, 1.42, 1.52);
            registerPart(cageBox, group, {transparent: true, opacity: 0.14, depthWrite: false});
            beaconY = 0.96;
          } else {
            // Stacked 3-disc SQLite WAL database tower
            const discGeom = new THREE.CylinderGeometry(0.88, 0.88, 0.32, 28);
            const offsets = [-0.44, 0, 0.44];
            for (const oy of offsets) {
              registerPart(discGeom, group, {y: oy, edgeThreshold: 25});
            }
            beaconY = 0.84;
          }

          // Top status beacon
          const beaconGeom = new THREE.SphereGeometry(0.11, 14, 14);
          const beaconMat = new THREE.MeshBasicMaterial({color: nodePal.idleEdge});
          const beacon = new THREE.Mesh(beaconGeom, beaconMat);
          beacon.position.y = beaconY;
          group.add(beacon);

          // Static CAD floor pedestal stem + ring on the floor grid
          const stemTopY = spec.pos[1] - 0.35;
          const stemGeom = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(spec.pos[0], GRID_Y, spec.pos[2]),
            new THREE.Vector3(spec.pos[0], Math.max(GRID_Y + 0.15, stemTopY), spec.pos[2]),
          ]);
          const stemMat = new THREE.LineBasicMaterial({
            color: nodePal.idleEdge,
            transparent: true,
            opacity: 0.32,
          });
          scene.add(new THREE.Line(stemGeom, stemMat));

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

        interface BuiltPipe {
          spec: PipeSpec;
          curve: THREE.CatmullRomCurve3;
          tubeMat: THREE.MeshBasicMaterial;
          pulses: Array<{
            mesh: THREE.Mesh;
            mat: THREE.MeshBasicMaterial;
            offset: number;
          }>;
        }

        const builtPipes: BuiltPipe[] = [];
        const pulseGeom = new THREE.SphereGeometry(0.125, 12, 12);

        for (const pSpec of PIPE_SPECS) {
          const fromPos = getNodePos(pSpec.from);
          const toPos = getNodePos(pSpec.to);
          const vFrom = new THREE.Vector3(fromPos[0], fromPos[1], fromPos[2]);
          const vTo = new THREE.Vector3(toPos[0], toPos[1], toPos[2]);
          const mid = vFrom.clone().lerp(vTo, 0.5);
          if (pSpec.midPointOffset) {
            mid.x += pSpec.midPointOffset[0];
            mid.y += pSpec.midPointOffset[1];
            mid.z += pSpec.midPointOffset[2];
          }
          const curve = new THREE.CatmullRomCurve3([vFrom, mid, vTo]);
          const tubeGeom = new THREE.TubeGeometry(curve, pSpec.colorNode === 'loop' ? 60 : 32, 0.052, 10, false);
          const initColor = pSpec.colorNode === 'loop' ? palette.loopIdle : palette.nodes[pSpec.colorNode].idleEdge;
          const tubeMat = new THREE.MeshBasicMaterial({
            color: initColor,
            transparent: true,
            opacity: 0.28,
          });
          const tubeMesh = new THREE.Mesh(tubeGeom, tubeMat);
          scene.add(tubeMesh);

          const pulses: BuiltPipe['pulses'] = [];
          for (let i = 0; i < pSpec.pulseCount; i++) {
            const pMat = new THREE.MeshBasicMaterial({color: initColor});
            const pMesh = new THREE.Mesh(pulseGeom, pMat);
            scene.add(pMesh);
            pulses.push({
              mesh: pMesh,
              mat: pMat,
              offset: i / pSpec.pulseCount,
            });
          }

          builtPipes.push({spec: pSpec, curve, tubeMat, pulses});
        }

        // Camera orbit & zoom state
        let targetAzimuth = 0.05;
        let targetPolar = 0.46;
        let currentAzimuth = targetAzimuth;
        let currentPolar = targetPolar;
        let lookTargetX = 0.05;
        let currentLookX = 0.05;
        let currentRadiusScale = 1;
        let pointerDragging = false;
        let pointerDownX = 0;
        let pointerDownY = 0;
        let draggedDistance = 0;

        resetOrbitRef.current = () => {
          targetAzimuth = 0.05;
          targetPolar = 0.46;
          lookTargetX = 0.05;
        };

        const raycaster = new THREE.Raycaster();
        const ndc = new THREE.Vector2();

        const onPointerDown = (event: PointerEvent) => {
          pointerDragging = true;
          pointerDownX = event.clientX;
          pointerDownY = event.clientY;
          draggedDistance = 0;
          canvas.setPointerCapture(event.pointerId);
        };

        const onPointerMove = (event: PointerEvent) => {
          if (!pointerDragging) return;
          const dx = event.clientX - pointerDownX;
          const dy = event.clientY - pointerDownY;
          draggedDistance += Math.abs(dx) + Math.abs(dy);
          pointerDownX = event.clientX;
          pointerDownY = event.clientY;
          targetAzimuth = Math.max(-0.62, Math.min(0.62, targetAzimuth - dx * 0.0045));
          targetPolar = Math.max(0.22, Math.min(0.84, targetPolar + dy * 0.0038));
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
          if (draggedDistance < 7) {
            const box = canvas.getBoundingClientRect();
            ndc.x = ((event.clientX - box.left) / box.width) * 2 - 1;
            ndc.y = -((event.clientY - box.top) / box.height) * 2 + 1;
            raycaster.setFromCamera(ndc, camera);
            const hits = raycaster.intersectObjects(clickableMeshes, false);
            const firstHit = hits[0]?.object;
            const stageIdx = firstHit?.userData?.stageIndex;
            if (typeof stageIdx === 'number') {
              onSelectStageRef.current(stageIdx);
            }
          }
        };

        canvas.addEventListener('pointerdown', onPointerDown);
        canvas.addEventListener('pointermove', onPointerMove);
        canvas.addEventListener('pointerup', onPointerUp);
        canvas.addEventListener('pointercancel', onPointerUp);

        const themeObserver = new MutationObserver(() => {
          const nextIsLight = document.documentElement.dataset.theme === 'light';
          if (nextIsLight !== isLight) {
            isLight = nextIsLight;
            palette = getScenePalette(isLight);
            rebuildGrid();
          }
        });
        themeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

        const resizeObserver = new ResizeObserver(entries => {
          const entry = entries[0];
          if (!entry) return;
          const nextW = Math.max(300, Math.floor(entry.contentRect.width));
          const nextH = Math.max(320, Math.floor(entry.contentRect.height));
          if (Math.abs(nextW - width) > 2 || Math.abs(nextH - height) > 2) {
            width = nextW;
            height = nextH;
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
            renderer.setSize(width, height, false);
          }
        });
        resizeObserver.observe(container);

        const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const projVec = new THREE.Vector3();
        const selfHealProjVec = new THREE.Vector3(2.05, 2.68, -0.55);

        let rafId = 0;
        let lastTs = performance.now();
        let simTime = 0;

        const renderFrame = (now: number) => {
          const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
          lastTs = now;
          if (!document.hidden && !reducedMotion) {
            simTime += dt;
          }

          const stageIdx = activeStageRef.current;

          const desiredFocusX = (stageIdx - 2.5) * 0.16;
          lookTargetX += (desiredFocusX - lookTargetX) * 0.04;
          currentLookX += (lookTargetX - currentLookX) * 0.08;

          currentAzimuth += (targetAzimuth - currentAzimuth) * 0.1;
          currentPolar += (targetPolar - currentPolar) * 0.1;

          const targetZoomFactor = zoomRef.current / 100;
          currentRadiusScale += (targetZoomFactor - currentRadiusScale) * 0.14;

          const aspect = width / Math.max(1, height);
          const distScale = aspect < 1.95 ? Math.min(1.75, 1.95 / Math.max(aspect, 0.75)) : 1;
          const camRadius = (12.2 * distScale) / currentRadiusScale;

          camera.position.x = currentLookX + Math.sin(currentAzimuth) * Math.cos(currentPolar) * camRadius;
          camera.position.y = 0.35 + Math.sin(currentPolar) * camRadius;
          camera.position.z = Math.cos(currentAzimuth) * Math.cos(currentPolar) * camRadius;
          camera.lookAt(currentLookX, 0.05, 0);

          // Update 3D nodes & project HTML label coordinates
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

            if (isActive) {
              built.group.position.y = built.baseY + (reducedMotion ? 0 : Math.sin(simTime * 2.5) * 0.08);
              const nextScale = built.group.scale.x + (1.1 - built.group.scale.x) * 0.12;
              built.group.scale.setScalar(nextScale);
            } else {
              built.group.position.y = built.baseY;
              const nextScale = built.group.scale.x + (1.0 - built.group.scale.x) * 0.12;
              built.group.scale.setScalar(nextScale);
            }

            if (!reducedMotion) {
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

            const btn = labelRefs.current[built.spec.id];
            if (btn) {
              projVec.set(
                built.group.position.x,
                built.group.position.y + built.spec.labelOffset,
                built.group.position.z,
              );
              projVec.project(camera);
              const px = (projVec.x * 0.5 + 0.5) * width;
              const py = (-projVec.y * 0.5 + 0.5) * height;
              const inBounds = projVec.z < 1 && px > 28 && px < width - 28 && py > 24 && py < height - 16;
              btn.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
              btn.style.opacity = inBounds ? '1' : '0';
              btn.style.pointerEvents = inBounds ? 'auto' : 'none';
            }
          }

          // Project Self-Heal Loop badge over the return arc
          if (selfHealLabelRef.current) {
            projVec.copy(selfHealProjVec).project(camera);
            const sx = (projVec.x * 0.5 + 0.5) * width;
            const sy = (-projVec.y * 0.5 + 0.5) * height;
            const show = projVec.z < 1 && sx > 36 && sx < width - 36 && sy > 18 && sy < height - 24;
            selfHealLabelRef.current.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
            selfHealLabelRef.current.style.opacity = show ? (stageIdx === 4 ? '1' : '0.78') : '0';
          }

          // Color & animate directed pipes and pulses
          for (const pipe of builtPipes) {
            const pipeActive = pipe.spec.activeStages.includes(stageIdx);
            const activeColor =
              pipe.spec.colorNode === 'loop' ? palette.loopActive : palette.nodes[pipe.spec.colorNode].activeEdge;
            const idleColor =
              pipe.spec.colorNode === 'loop' ? palette.loopIdle : palette.nodes[pipe.spec.colorNode].idleEdge;

            pipe.tubeMat.color.setHex(pipeActive ? activeColor : idleColor);
            pipe.tubeMat.opacity = pipeActive ? 0.92 : 0.28;

            for (const pulse of pipe.pulses) {
              pulse.mesh.visible = pipeActive;
              if (pipeActive) {
                pulse.mat.color.setHex(activeColor);
                const t = reducedMotion ? pulse.offset : (simTime * pipe.spec.speed + pulse.offset) % 1;
                pipe.curve.getPointAt(t, pulse.mesh.position);
              }
            }
          }

          renderer.render(scene, camera);
          rafId = window.requestAnimationFrame(renderFrame);
        };

        rafId = window.requestAnimationFrame(renderFrame);

        cleanupRuntime = () => {
          window.cancelAnimationFrame(rafId);
          canvas.removeEventListener('pointerdown', onPointerDown);
          canvas.removeEventListener('pointermove', onPointerMove);
          canvas.removeEventListener('pointerup', onPointerUp);
          canvas.removeEventListener('pointercancel', onPointerUp);
          themeObserver.disconnect();
          resizeObserver.disconnect();
          scene.traverse(obj => {
            if (
              'geometry' in obj &&
              obj.geometry &&
              typeof (obj.geometry as THREE.BufferGeometry).dispose === 'function'
            ) {
              (obj.geometry as THREE.BufferGeometry).dispose();
            }
            if ('material' in obj && obj.material) {
              const mat = obj.material as THREE.Material | THREE.Material[];
              if (Array.isArray(mat)) mat.forEach(m => m.dispose());
              else if (typeof mat.dispose === 'function') mat.dispose();
            }
          });
          renderer.dispose();
        };
      } catch {
        if (!cancelled) setWebglFailed(true);
      }
    })();

    return () => {
      cancelled = true;
      cleanupRuntime?.();
    };
  }, []);

  if (webglFailed) {
    return (
      <div className="flex h-[360px] flex-col items-center justify-center gap-3 p-6 text-center font-mono text-xs text-muted-foreground">
        <svg viewBox="0 0 760 150" className="w-full max-w-3xl text-foreground" aria-hidden="true">
          <path
            d="M70 75 L205 75 M205 75 L345 30 M205 75 L345 75 M205 75 L345 120 M345 30 L485 75 M345 75 L485 75 M345 120 L485 75 M485 75 L605 75 M605 75 L700 75"
            stroke="currentColor"
            strokeOpacity="0.28"
            strokeWidth="2.5"
            fill="none"
          />
          {NODE_SPECS.map((node, idx) => {
            const coords = [
              [70, 75],
              [205, 75],
              [345, 30],
              [345, 75],
              [345, 120],
              [485, 75],
              [605, 75],
              [700, 75],
            ] as const;
            const [cx, cy] = coords[idx]!;
            const active = node.stageIndex === activeStageIndex;
            const r = active ? 15 : 11;
            const stroke = node.svgColor;
            const fill = active ? node.svgColor : 'var(--card)';

            if (node.id === 'intake') {
              return (
                <polygon
                  key={node.id}
                  points={`${cx},${cy - r} ${cx + r},${cy + r} ${cx - r},${cy + r}`}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              );
            }
            if (node.id === 'orchestrate' || node.id === 'dispatcher') {
              return (
                <polygon
                  key={node.id}
                  points={`${cx},${cy - r} ${cx + r},${cy} ${cx},${cy + r} ${cx - r},${cy}`}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              );
            }
            if (node.id === 'sandboxVerify') {
              return (
                <rect
                  key={node.id}
                  x={cx - r}
                  y={cy - r}
                  width={r * 2}
                  height={r * 2}
                  rx="2"
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              );
            }
            if (node.id === 'sqliteWal') {
              return (
                <ellipse
                  key={node.id}
                  cx={cx}
                  cy={cy}
                  rx={r + 2}
                  ry={r - 2}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth="2.5"
                />
              );
            }
            return <circle key={node.id} cx={cx} cy={cy} r={r} fill={fill} stroke={stroke} strokeWidth="2.5" />;
          })}
        </svg>
        <p>{orbitHint}</p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="relative h-[460px] w-full overflow-hidden sm:h-[560px]">
      <canvas
        ref={canvasRef}
        className="block size-full cursor-grab touch-none select-none active:cursor-grabbing"
        aria-label={orbitHint}
      />

      {/* Top-left orbit hint badge */}
      <div className="pointer-events-none absolute top-3.5 left-4 z-10 rounded-full border border-border bg-background/90 px-3 py-1 font-mono text-[10.5px] text-muted-foreground backdrop-blur-sm">
        {orbitHint}
      </div>

      {/* Top-right Zoom controls (- / 100% / +) */}
      <div
        className="absolute top-3.5 right-4 z-10 flex items-center gap-1 rounded-full border border-border bg-background/90 px-1.5 py-1 font-mono text-[11px] text-foreground backdrop-blur-sm"
        data-testid="three-zoom-controls"
      >
        <button
          type="button"
          onClick={() => adjustZoom(-ZOOM_STEP)}
          disabled={zoomPercent <= MIN_ZOOM}
          aria-label={locale === 'vi' ? 'Thu nhỏ 3D' : 'Zoom out 3D'}
          className="flex size-5 cursor-pointer items-center justify-center rounded-full text-xs transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
        >
          −
        </button>
        <span className="min-w-[3rem] text-center font-semibold tabular-nums">{zoomPercent}%</span>
        <button
          type="button"
          onClick={() => adjustZoom(ZOOM_STEP)}
          disabled={zoomPercent >= MAX_ZOOM}
          aria-label={locale === 'vi' ? 'Phóng to 3D' : 'Zoom in 3D'}
          className="flex size-5 cursor-pointer items-center justify-center rounded-full text-xs transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
        >
          +
        </button>
      </div>

      {/* Projected 3D Self-Heal feedback badge */}
      <div
        ref={selfHealLabelRef}
        className={
          activeStageIndex === 4
            ? 'pointer-events-none absolute top-0 left-0 z-10 rounded-full border border-orange-500/80 bg-orange-50/95 px-3 py-1 font-mono text-[11px] font-semibold whitespace-nowrap text-orange-800 transition-opacity duration-200 dark:border-orange-400/80 dark:bg-[#2b1914]/95 dark:text-orange-200'
            : 'pointer-events-none absolute top-0 left-0 z-10 rounded-full border border-orange-500/40 bg-background/90 px-3 py-1 font-mono text-[11px] whitespace-nowrap text-orange-700 transition-opacity duration-200 dark:border-orange-400/40 dark:text-orange-300'
        }
        style={{opacity: 0}}
      >
        {locale === 'vi' ? '↻ Vòng tự sửa (QA)' : '↻ Self-Heal Loop'}
      </div>

      {/* Projected clickable HTML node labels */}
      {NODE_SPECS.map(node => {
        const isActive = node.stageIndex === activeStageIndex;
        return (
          <button
            key={node.id}
            ref={el => {
              labelRefs.current[node.id] = el;
            }}
            type="button"
            onClick={() => onSelectStage(node.stageIndex)}
            className={
              isActive
                ? `absolute top-0 left-0 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1.5 font-mono text-[11.5px] font-bold whitespace-nowrap transition-colors sm:text-xs ${node.activePillClass}`
                : 'absolute top-0 left-0 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background/90 px-3 py-1.5 font-mono text-[11.5px] whitespace-nowrap text-foreground/90 backdrop-blur-sm transition-colors hover:border-foreground/40 sm:text-xs'
            }
            style={{opacity: 0}}
          >
            <span className={`size-2.5 shrink-0 rounded-full ${node.dotClass}`} aria-hidden="true" />
            <span aria-hidden="true">{node.glyph}</span>
            <span>{node.label[locale]}</span>
          </button>
        );
      })}
    </div>
  );
}
