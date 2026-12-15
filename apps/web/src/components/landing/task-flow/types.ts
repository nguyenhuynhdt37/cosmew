import type {Locale} from '@/lib/site-config';

export type TaskFlowNodeId =
  'intake' | 'orchestrate' | 'subExplorer' | 'coderMcp' | 'bgShell' | 'dispatcher' | 'sandboxVerify' | 'sqliteWal';

export interface TaskFlowEngineNodeInput {
  readonly id: TaskFlowNodeId;
  readonly stageIndex: number;
  readonly pos: readonly [number, number, number];
  readonly labelOffset: number;
}

export interface TaskFlowNodeSpec extends TaskFlowEngineNodeInput {
  readonly glyph: string;
  readonly dotClass: string;
  readonly activePillClass: string;
  readonly svgColor: string;
  readonly label: Record<Locale, string>;
}

export interface StageVisualMeta {
  readonly stageIndex: number;
  readonly glyph: string;
  readonly dots: readonly string[];
  readonly legendLabel: Record<Locale, string>;
  readonly activeCardClass: string;
  readonly activeCodeClass: string;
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

export interface TaskFlowThreeCanvasProps {
  locale: Locale;
  activeStageIndex: number;
  onSelectStage: (stageIndex: number) => void;
  resetTrigger: number;
  orbitHint: string;
}

export interface TaskFlowFallbackSvgProps {
  locale: Locale;
  activeStageIndex: number;
  onSelectStage: (stageIndex: number) => void;
  webglFailed: boolean;
  contextLost: boolean;
  prefersReducedMotion: boolean;
  compactOrbitHint: string;
}

export interface TaskFlowThreeSectionProps {
  locale: Locale;
}

export interface PipeSpec {
  readonly id: string;
  readonly from: TaskFlowNodeId;
  readonly to: TaskFlowNodeId;
  readonly activeStages: readonly number[];
  readonly colorNode: TaskFlowNodeId | 'loop';
  readonly midPointOffset?: readonly [number, number, number];
  readonly pulseCount: number;
  readonly speed: number;
}

export interface NodeColorSet {
  readonly idleFill: number;
  readonly activeFill: number;
  readonly idleEdge: number;
  readonly activeEdge: number;
}

export interface ScenePalette {
  readonly gridMain: number;
  readonly gridSub: number;
  readonly loopIdle: number;
  readonly loopActive: number;
  readonly nodes: Record<TaskFlowNodeId, NodeColorSet>;
}
