import type {PermissionSettingsSnapshot} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export type SandboxDialogProps = DialogProps;
export type SandboxSnapshot = PermissionSettingsSnapshot['sandbox'];
export type SandboxDepStatus = 'loading' | 'ready' | 'error';

export interface SandboxConfigRow {
  text: string;
  heading?: boolean;
  muted?: boolean;
}

export interface SandboxProblem {
  title: string;
  explanation: string;
  tone: 'error' | 'warning';
}
