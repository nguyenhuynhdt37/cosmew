import type {CosmewClient as SdkClient} from '@cosmew/sdk';

export type SubmitAcceptance = void | boolean;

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
  onBackgroundTask?: () => void;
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
