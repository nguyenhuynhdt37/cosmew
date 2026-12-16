import type {KeyboardEvent as ReactKeyboardEvent, RefObject} from 'react';
import type {PermissionModeId, PermissionModeSpec, TuiSceneId, TuiThemePresetId} from '@/lib/cosmew-theme';
import type {ShikiMode} from '@/lib/shiki-highlight';
import type {Locale} from '@/lib/site-config';
import type {QuickTryChip} from '@/lib/tui-scenarios';
import type {
  ApprovalDecision,
  CompletionItem,
  McpServerItem,
  TaskItem,
  TranscriptEntry,
  TuiRuntimeState,
} from '@/lib/tui/main';

export interface TuiShowcaseSectionProps {
  locale: Locale;
}

export interface MascotPixel {
  readonly x: number;
  readonly y: number;
}

export interface FollowUpNotice {
  readonly taskId: string;
  readonly tone: 'warn' | 'success';
  readonly text: string;
}

export interface ShowcaseStateSnapshot {
  runtime: TuiRuntimeState;
  modeId: PermissionModeId;
  themeId: TuiThemePresetId;
  scene: TuiSceneId;
}

export interface TranscriptEntryRowProps {
  entry: TranscriptEntry;
  detailsOpen: boolean;
  themeMode: ShikiMode;
}

export interface ExternalControlBarProps {
  locale: Locale;
  scene: TuiSceneId;
  themeId: TuiThemePresetId;
  onSelectScene: (scene: TuiSceneId) => void;
  onSelectTheme: (themeId: TuiThemePresetId) => void;
  onOpenPalette: () => void;
  onResetAll: () => void;
}

export interface TerminalContextBarProps {
  locale: Locale;
  diffOpen: boolean;
  addedCount: number;
  removedCount: number;
  onToggleDiff: () => void;
}

export interface TerminalMascotHeaderProps {
  locale: Locale;
  mascotPixels: readonly MascotPixel[];
  runtime: TuiRuntimeState;
  onCycleModel: () => void;
  onCycleEffort: () => void;
  onToggleSandbox: () => void;
  onRunQuickCommand: (cmd: string) => void;
}

export interface SessionScenePanelProps {
  locale: Locale;
  runtime: TuiRuntimeState;
  activeMode: PermissionModeSpec;
  themeMode: ShikiMode;
  isStreaming: boolean;
  promptInput: string;
  showCompletions: boolean;
  completions: readonly CompletionItem[];
  selectedCompletionIdx: number;
  quickChips: readonly QuickTryChip[];
  transcriptScrollRef: RefObject<HTMLDivElement | null>;
  promptInputRef: RefObject<HTMLInputElement | null>;
  autocompletePopupRef: RefObject<HTMLDivElement | null>;
  onCancelStream: () => void;
  onApproval: (action: ApprovalDecision) => void;
  onToggleDiff: () => void;
  onPromptChange: (value: string) => void;
  onPromptFocus: () => void;
  onPromptBlur: (relatedTarget: EventTarget | null) => void;
  onPromptKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  onSubmitPrompt: (rawText: string) => void;
  onPickCompletion: (item: CompletionItem) => void;
  onClickQuickChip: (chip: QuickTryChip) => void;
}

export interface McpScenePanelProps {
  locale: Locale;
  runtime: TuiRuntimeState;
  mcpQuery: string;
  onMcpQueryChange: (value: string) => void;
  onToggleServer: (serverId: string) => void;
  onDoctor: (server: McpServerItem) => void;
  onOAuthRefresh: (server: McpServerItem) => void;
  onInstallRegistry: (candidate: McpServerItem) => void;
  onRemoveRegistry: (serverId: string) => void;
}

export interface TasksScenePanelProps {
  locale: Locale;
  tasks: readonly TaskItem[];
  detailsOpen: boolean;
  selectedTaskId: string;
  taskInstructInput: string;
  followUpNotice: FollowUpNotice | null;
  onSelectTask: (taskId: string) => void;
  onSpawnSubagent: () => void;
  onStopTask: (taskId: string) => void;
  onInstructInputChange: (value: string) => void;
  onInstructTask: (taskId: string) => void;
}
