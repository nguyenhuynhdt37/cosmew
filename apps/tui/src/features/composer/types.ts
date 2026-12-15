import type {CosmewClient as SdkClient, DisplayMode, PromptHistoryEntry, PromptHistoryScope} from '@cosmew/sdk';
import type {JSX} from '@opentui/solid';
import type {CosmewClient} from '../../contexts/client';
import type {Completion} from '../autocomplete/main';
import type {TaskBreakdown, VisibleTask} from '../background-tasks/tasks';
import type {PasteState} from '../paste/logic';
import type {SessionUsageDisplay} from '../usage/logic';
import type {ComposerFooterAction, UpdateBannerState} from './status/types';
import type {VimState} from './vim';

export type SubmitAcceptance = void | boolean;

export interface SearchState {
  query: string;
  /** Position in the newest-first list of matches. */
  selected: number;
  draft: PasteState;
  scope: PromptHistoryScope;
  entries: PromptHistoryEntry[];
}

export interface ComposerOptions {
  /** Host checks startup gates, routes transcript, starts/owns the SDK iterator and returns at acceptance. */
  onSubmit: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onCommand?: (command: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  /** Optional until the SDK exposes a mediated memory-write API. Never writes files in the TUI. */
  onRemember?: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onShellStart?: (command: string) => string | void;
  onShellError?: (code: string) => void;
  onShellResult?: (result: Awaited<ReturnType<SdkClient['runShellCommand']>>) => void;
  onShellOutput?: NonNullable<Parameters<SdkClient['runShellCommand']>[1]>['onOutput'];
  onToggleTasks?: () => void;
  /** Esc Esc on an empty input: the host opens the rewind list. Without it the key reports "Not implemented". */
  onRewind?: () => void;
  /** Ctrl+G, Ctrl+Z and Ctrl+V need a host bridge; without one they report "Not implemented" and change nothing. */
  onEditor?: () => void;
  onSuspend?: () => void;
  /** A visible sibling panel can yield focus to the draft on bracketed paste. */
  onPasteFocus?: () => boolean;
  onPasteImage?: () => void;
  onReadClipboardImage?: () => Promise<Parameters<SdkClient['attachImage']>[0] | undefined>;
  onReadDroppedImages?: (text: string) => Promise<{
    images: Parameters<SdkClient['attachImage']>[0][];
    remainingText: string;
    rejected?: string;
  } | null>;
  onOpenBackgroundTasks?: (taskId?: string) => void;
  /** Ctrl+X Ctrl+S: the host transfers/interrupts the turn through SDK sendQueuedNow and drains the inbox. */
  onSendQueuedNow?: () => void;
  /** Ctrl+L: repaint the whole screen. */
  onRedraw?: () => void;
  /** Footer: Enter / ↓ on the selected agent opens the agents panel. */
  onOpenAgents?: (taskId?: string) => void;
  /** Optional extra shells owned by a legacy host; SDK backgroundTasks supplies the normal count. */
  backgroundShells?: number;
  onNotice?: (message: string) => void;
  busy?: boolean;
  isActive?: boolean;
  /** Set only after folder consent; the SDK list API does not enforce this UI gate. */
  workspaceAccess?: boolean;
  transcriptItems?: boolean;
  initialValue?: string;
  /** Override the default startup example; false disables it for custom prompts. */
  startupSuggestion?: string | false;
  initialHistory?: readonly string[];
  inputWidth?: number;
  onEmptyHomeEnd?: (edge: 'start' | 'end') => void;
}

export interface ComposerController {
  readonly status: ReturnType<CosmewClient['status']>;
  readonly context: ReturnType<CosmewClient['context']>;
  readonly shortcuts: boolean;
  readonly vimMode: VimState['mode'] | undefined;
  readonly vimPending: string;
  readonly vimRange: [number, number] | undefined;
  readonly shortcutColumns: readonly (readonly string[])[];
  confirmExit: () => boolean;
  pressEof: () => boolean;
  flash: (message: string, ms?: number) => void;
  readonly pasteDeletedHint: boolean;
  readonly queued: string[];
  readonly tasks: VisibleTask[];
  readonly selectedTask: string | undefined;
  readonly agents: number;
  readonly taskBreakdown: TaskBreakdown;
  readonly backgroundShells: number;
  readonly images: ReturnType<CosmewClient['imageAttachments']>;
  readonly selectedImage: number | null;
  readonly draft: PasteState;
  setDraft: (next: PasteState, showMenu?: boolean) => void;
  readonly content: string;
  readonly history: readonly string[];
  readonly search: SearchState | null;
  readonly searchFound: PromptHistoryEntry[];
  searchSelect: (index: number) => void;
  searchMove: (step: number) => void;
  acceptSearch: () => false | undefined;
  readonly slotNotice: string;
  readonly exitKey: 'Ctrl+C' | 'Ctrl+D' | undefined;
  readonly toast: string;
  readonly notice: string;
  readonly busy: boolean;
  readonly items: Completion[];
  readonly selected: number;
  readonly completionQuery: string;
  selectCompletion: (index: number) => void;
  moveCompletion: (delta: number) => void;
  acceptCompletionAt: (index: number) => void;
  readonly completionRunsCommand: boolean;
  readonly completionError: string;
  readonly startupSuggestion: string | undefined;
  readonly workspaceAccess: boolean;
  submit: (override?: string) => Promise<void>;
  paste: (text: string) => void;
  interrupt: () => boolean;
  shutdown: () => Promise<void>;
}

export interface ComposerViewProps {
  usage?: SessionUsageDisplay;
  controller: ComposerController;
  width?: number;
  maxRows?: number;
  placeholder?: string;
  isActive?: boolean;
  /** Show shortcuts that apply to the current input state. */
  showHints?: boolean;
  /** Use the fullscreen bottom block. */
  fullscreen?: boolean;
  /** Centered home stage card presentation (OpenCode/Codex style focused composer). */
  heroStage?: boolean;
  /** Active display mode shown as an interactive status chip when room allows. */
  displayMode?: DisplayMode;
  /** Activity row directly above the composer. */
  activity?: JSX.Element;
  /** Warning line between the lower rule and the footer. */
  warning?: string;
  transcriptHint?: string;
  goalChip?: {label: string; active: boolean};
  updateBanner?: UpdateBannerState | null;
  toastInTranscript?: boolean;
  onFooterAction?: (action: ComposerFooterAction) => void;
  onSandboxClick?: () => void;
  onSessionModeClick?: () => void;
  onWarningClick?: () => void;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

export interface ComposerProps extends Omit<ComposerOptions, 'inputWidth'> {
  width?: number;
  maxRows?: number;
  placeholder?: string;
}
