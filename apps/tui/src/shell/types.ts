import type {Accessor, Setter} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {DisplayMode} from '@cosmew/sdk';
import type {ModelEvent} from '@cosmew/contracts';
import type {ClientStatus, CosmewClient} from '../contexts/client';
import type {DisplayModeController} from '../contexts/display-mode';
import type {OverlayRouter} from '../contexts/overlay';
import type {TerminalSize} from '../contexts/terminal-size';
import type {ThemeValue} from '../contexts/theme';
import type {ComposerController} from '../features/composer/hooks/use-composer';
import type {ComposerFooterAction, UpdateBannerState} from '../features/composer/status/types';
import type {diffPanelLayout} from '../features/diff/logic';
import type {useDiff} from '../features/diff/use-diff';
import type {useNotices} from '../ui/feedback/notices';
import type {usePlan} from '../features/plan/main';
import type {SideQuestionController} from '../features/side-question/main';
import type {useStartupGate} from '../features/startup-gate/main';
import type {useDetailedTranscript} from '../features/transcript/main';
import type {useTranscript} from '../features/transcript/use-transcript';
import type {TranscriptItem} from '../features/transcript/model';
import type {SessionUsageDisplay} from '../features/usage/logic';
import type {selectRecentSessions} from '../features/welcome/hero/logic';
import type {WelcomeUpdateHint} from '../features/welcome/types';
import type {TuiUpdateCheck, TuiUpdateResult} from '../types';
import type {readClipboardImage} from '../platform/clipboard/main';
import type {readDroppedImages} from '../platform/image-drop';
import type {ContextHeaderAction} from './views/context-header';

export interface SolidAppSlots {
  transcript?: JSX.Element;
  plan?: JSX.Element;
  composer?: JSX.Element;
  status?: JSX.Element;
}

export interface SolidShellProps {
  slots?: SolidAppSlots;
  client?: CosmewClient;
  initialCommand?: string;
  /** Giá trị 0 chọn chế độ render inline theo chiều cao tự nhiên. */
  rows?: number;
  onExit?: () => void;
  onEdit?: (draft: string) => Promise<string | undefined>;
  onEditPlan?: (plan: string) => Promise<string | undefined>;
  planEditorLabel?: string;
  onSuspend?: () => void | Promise<void>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  writeTranscript?: (text: string) => void;
  writeTerminal?: (sequence: string) => void;
  copyText?: (text: string) => Promise<boolean>;
  setTerminalTitle?: (title: string) => void;
  detachOnExit?: boolean;
  registerShutdown?: (shutdown: () => Promise<void>) => void;
  initialUpdateCheck?: TuiUpdateCheck | null;
  updateCheckDelayMs?: number;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
  animateMascot?: boolean;
  registerDraft?: (read: () => string) => void;
}

export interface ShellGoalChip {
  label: string;
  active: boolean;
}

export interface ShellDiffSummary {
  files: number;
  additions: number;
  deletions: number;
}

export interface ShellHeroMetadata {
  recentSessions: ReturnType<typeof selectRecentSessions>;
  skillCount: number;
  mcpConnected: number;
  mcpTotal: number;
}

export interface ShellPaletteRenderOptions {
  width: Accessor<number>;
  busy: Accessor<boolean>;
  onClose: () => void;
  onSelect: (selected: string) => void;
}

export interface UpdateBannerController {
  visibleUpdateBanner: Accessor<UpdateBannerState | undefined>;
  welcomeUpdateHint: Accessor<WelcomeUpdateHint | undefined>;
  applyUpdateCheckResult: (result: TuiUpdateCheck | null, explicit?: boolean) => void;
  applyUpdateRunResult: (result: TuiUpdateResult) => void;
  dismissUpdateBanner: () => void;
}

export interface ShellDiffController {
  diff: ReturnType<typeof useDiff>;
  diffOpen: Accessor<boolean>;
  setDiffOpen: Setter<boolean>;
  diffFocused: Accessor<boolean>;
  setDiffFocused: Setter<boolean>;
  layout: () => ReturnType<typeof diffPanelLayout>;
  diffHasFocus: () => boolean;
  headerDiffSummary: Accessor<ShellDiffSummary>;
  close: () => void;
  blurIfFocused: () => void;
  reset: () => void;
  onModelEvent: (event: ModelEvent) => void;
}

export interface ShellChromeActions {
  externalEditor: (initial: string, markdown?: boolean) => Promise<string | undefined>;
  editPlan: (plan: string) => Promise<string | undefined>;
  runSuspended: (work: () => void | Promise<void>) => Promise<boolean>;
  editDraft: () => Promise<void>;
  readClipboardImage: () => ReturnType<typeof readClipboardImage>;
  readDroppedImages: typeof readDroppedImages;
  remember: (content: string) => Promise<boolean>;
  prefillDraft: (text: string) => void;
  applyDisplayMode: (mode: DisplayMode, persist?: boolean) => Promise<void>;
  toggleDisplayMode: () => void;
  viewerStatus: Accessor<string | undefined>;
  setViewerStatus: Setter<string | undefined>;
  selectionMessage: () => string;
  warning: () => string | undefined;
  extraChromeRows: () => number;
  runChromeCommand: (raw: string) => void;
  handleHeaderAction: (action: ContextHeaderAction) => void;
  handleFooterAction: (action: ComposerFooterAction) => void;
  handleWarningClick: () => void;
  handleTranscriptCycleMode: () => void;
  handleHeroCycleMode: () => void;
  handleSandboxClick: () => void;
  handleSessionModeClick: () => void;
  handleGoalClick: () => void;
  handleUpdateClick: () => void;
  handleSuspend: () => void;
}

export interface ShellCore {
  client: CosmewClient;
  theme: ThemeValue;
  status: Accessor<ClientStatus>;
  overlay: OverlayRouter;
  display: DisplayModeController;
  terminal: Accessor<TerminalSize>;
  fullscreen: () => boolean;
  ready: Accessor<boolean>;
  detail: ReturnType<typeof useDetailedTranscript>;
  notices: ReturnType<typeof useNotices>;
  plan: ReturnType<typeof usePlan>;
}

export interface ShellRuntimeFlags {
  closing: boolean;
  mounted: boolean;
}

export interface ShellController extends ShellCore {
  gate?: ReturnType<typeof useStartupGate>;
  transcript: ReturnType<typeof useTranscript>;
  composer: ComposerController;
  sideQuestion: SideQuestionController;
  shellDiff: ShellDiffController;
  updateBanner: UpdateBannerController;
  chrome: ShellChromeActions;
  inlineScrollbackActive: Accessor<boolean>;
  liveItems: Accessor<readonly TranscriptItem[]>;
  appliedVerbose: Accessor<boolean>;
  appliedShowTurnDuration: Accessor<boolean>;
  showHero: Accessor<boolean>;
  heroRows: () => number;
  heroMetadata: Accessor<ShellHeroMetadata | undefined>;
  sessionUsage: Accessor<SessionUsageDisplay>;
  activity: Accessor<TranscriptItem | undefined>;
  activityTick: Accessor<number>;
  activityPhase: Accessor<ClientStatus['phase']>;
  userTurnCount: Accessor<number>;
  submissionBusy: Accessor<boolean>;
  textSelection: Accessor<boolean>;
  overlayExitHint: Accessor<string | undefined>;
  overlayNotice: Accessor<string | undefined>;
  scrollBack: Accessor<number>;
  setScrollBack: Setter<number>;
  setFocusedActivity: Setter<string | undefined>;
  goalChip: Accessor<ShellGoalChip | undefined>;
  homeStageWidth: () => number;
  homeStageActive: Accessor<boolean>;
  showContextHeader: Accessor<boolean>;
  toastInTranscript: () => boolean;
  canUseHero: () => boolean;
  animateMascot: () => boolean;
  transcriptHint: () => string | undefined;
  runCommand: (raw: string) => void;
}
