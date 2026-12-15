import type {StageVisualMeta, TaskFlowNodeId, TaskFlowNodeSpec} from './types';

export const MIN_ZOOM = 75;
export const MAX_ZOOM = 140;
export const ZOOM_STEP = 15;

export const NODE_SPECS: readonly TaskFlowNodeSpec[] = [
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

export const SVG_COORDS: Record<TaskFlowNodeId, readonly [number, number]> = {
  intake: [70, 88],
  orchestrate: [205, 88],
  subExplorer: [345, 40],
  coderMcp: [345, 88],
  bgShell: [345, 136],
  dispatcher: [485, 88],
  sandboxVerify: [605, 88],
  sqliteWal: [700, 88],
};

export const STAGE_VISUAL_META: readonly StageVisualMeta[] = [
  {
    stageIndex: 0,
    glyph: '▲',
    dots: ['bg-[#0ea5e9]'],
    legendLabel: {en: '01 Input', vi: '01 Tiếp nhận'},
    activeCardClass: 'border-sky-600/75 bg-sky-500/10 dark:border-sky-400/75',
    activeCodeClass: 'font-semibold text-sky-700 dark:text-sky-300',
  },
  {
    stageIndex: 1,
    glyph: '◆',
    dots: ['bg-[#d77757]'],
    legendLabel: {en: '02 Core AI', vi: '02 Điều phối'},
    activeCardClass: 'border-[#c2410c]/75 bg-[#d77757]/12 dark:border-[#d77757]/80',
    activeCodeClass: 'font-semibold text-[#c2410c] dark:text-[#fba082]',
  },
  {
    stageIndex: 2,
    glyph: '⬡ · ⬢ · ◎',
    dots: ['bg-[#8b5cf6]', 'bg-[#f59e0b]', 'bg-[#14b8a6]'],
    legendLabel: {en: '03 Parallel (Plan / MCP / Bg)', vi: '03 Song song (Plan / MCP / Nền)'},
    activeCardClass: 'border-violet-600/75 bg-violet-500/10 dark:border-violet-400/75',
    activeCodeClass: 'font-semibold text-violet-700 dark:text-violet-300',
  },
  {
    stageIndex: 3,
    glyph: '❖',
    dots: ['bg-[#f43f5e]'],
    legendLabel: {en: '04 ToolDispatcher', vi: '04 ToolDispatcher'},
    activeCardClass: 'border-rose-600/75 bg-rose-500/10 dark:border-rose-400/75',
    activeCodeClass: 'font-semibold text-rose-700 dark:text-rose-300',
  },
  {
    stageIndex: 4,
    glyph: '▣ (+ ↻)',
    dots: ['bg-[#10b981]', 'bg-[#fb923c]'],
    legendLabel: {en: '05 Sandbox QA', vi: '05 Sandbox QA'},
    activeCardClass: 'border-emerald-600/75 bg-emerald-500/10 dark:border-emerald-400/75',
    activeCodeClass: 'font-semibold text-emerald-700 dark:text-emerald-300',
  },
  {
    stageIndex: 5,
    glyph: '⛁',
    dots: ['bg-[#3b82f6]'],
    legendLabel: {en: '06 SQLite WAL', vi: '06 SQLite WAL'},
    activeCardClass: 'border-blue-600/75 bg-blue-500/10 dark:border-blue-400/75',
    activeCodeClass: 'font-semibold text-blue-700 dark:text-blue-300',
  },
];
