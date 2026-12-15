import type {DisplayMode} from '@cosmew/sdk';
import type {JSX} from '@opentui/solid';
import type {SessionUsageDisplay} from '../usage/logic';
import type {ComposerFooterAction, UpdateBannerState} from './status/types';
import type {ComposerController, ComposerOptions} from './use-composer';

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
