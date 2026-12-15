import type {NodeColorSet, PipeSpec, ScenePalette, TaskFlowNodeId} from './types';

export const GRID_Y = -1.55;
export const GRID_SIZE = 22;
export const GRID_DIVISIONS = 22;

export const CAMERA_CONFIG = {
  fov: 37,
  near: 0.1,
  far: 100,
  minWidth: 300,
  minHeight: 320,
  fallbackWidth: 960,
  fallbackHeight: 520,
  baseRadius: 12.2,
  aspectThreshold: 1.95,
  maxDistScale: 1.75,
  minAspect: 0.75,
  camOffsetY: 0.35,
  lookAtY: 0.05,
} as const;

export const LIGHTING_CONFIG = {
  ambient: {color: 0xffffff, intensity: 1.4},
  key: {color: 0xffffff, intensity: 1.5, pos: [6, 12, 9] as const},
  rim: {color: 0xd77757, intensity: 0.55, pos: [-8, 4, -7] as const},
} as const;

export const DEFAULT_ORBIT = {
  azimuth: 0.05,
  polar: 0.46,
  lookX: 0.05,
} as const;

export const ORBIT_BOUNDS = {
  minAzimuth: -0.62,
  maxAzimuth: 0.62,
  minPolar: 0.22,
  maxPolar: 0.84,
  azimuthSensitivity: 0.0045,
  polarSensitivity: 0.0038,
  clickDragThreshold: 7,
} as const;

export const SELF_HEAL_LABEL_POS = [2.05, 2.68, -0.55] as const;

export const PIPE_SPECS: readonly PipeSpec[] = [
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

export const LIGHT_NODE_PALETTE: Record<TaskFlowNodeId, NodeColorSet> = {
  intake: {idleFill: 0xe0f2fe, activeFill: 0xbae6fd, idleEdge: 0x0284c7, activeEdge: 0x0369a1},
  orchestrate: {idleFill: 0xffedd5, activeFill: 0xfed7aa, idleEdge: 0xc2410c, activeEdge: 0x9a3412},
  subExplorer: {idleFill: 0xede9fe, activeFill: 0xddd6fe, idleEdge: 0x7c3aed, activeEdge: 0x5b21b6},
  coderMcp: {idleFill: 0xfef3c7, activeFill: 0xfde68a, idleEdge: 0xd97706, activeEdge: 0xb45309},
  bgShell: {idleFill: 0xccfbf1, activeFill: 0x99f6e4, idleEdge: 0x0d9488, activeEdge: 0x0f766e},
  dispatcher: {idleFill: 0xffe4e6, activeFill: 0xfecdd3, idleEdge: 0xe11d48, activeEdge: 0xbe123c},
  sandboxVerify: {idleFill: 0xd1fae5, activeFill: 0xa7f3d0, idleEdge: 0x059669, activeEdge: 0x047857},
  sqliteWal: {idleFill: 0xdbeafe, activeFill: 0xbfdbfe, idleEdge: 0x2563eb, activeEdge: 0x1d4ed8},
};

export const DARK_NODE_PALETTE: Record<TaskFlowNodeId, NodeColorSet> = {
  intake: {idleFill: 0x112436, activeFill: 0x163854, idleEdge: 0x38bdf8, activeEdge: 0x7dd3fc},
  orchestrate: {idleFill: 0x2b1914, activeFill: 0x42231a, idleEdge: 0xd77757, activeEdge: 0xfba082},
  subExplorer: {idleFill: 0x211a3a, activeFill: 0x33265c, idleEdge: 0xa78bfa, activeEdge: 0xc4b5fd},
  coderMcp: {idleFill: 0x2c2110, activeFill: 0x453214, idleEdge: 0xf59e0b, activeEdge: 0xfcd34d},
  bgShell: {idleFill: 0x102a2a, activeFill: 0x164240, idleEdge: 0x2dd4bf, activeEdge: 0x5eead4},
  dispatcher: {idleFill: 0x2e1520, activeFill: 0x4a1d2f, idleEdge: 0xfb7185, activeEdge: 0xfda4af},
  sandboxVerify: {idleFill: 0x112a20, activeFill: 0x184231, idleEdge: 0x34d399, activeEdge: 0x6ee7b7},
  sqliteWal: {idleFill: 0x13203b, activeFill: 0x1d335e, idleEdge: 0x60a5fa, activeEdge: 0x93c5fd},
};

export function getScenePalette(isLight: boolean): ScenePalette {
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
