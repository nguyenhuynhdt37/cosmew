import type {RewindScope} from '@cosmew/sdk';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const SUMMARY_MAX_LENGTH = 4000;

export type RewindDialogProps = DialogProps & {
  onCancel?: () => void;
  readClipboard?: () => Promise<string | undefined>;
};

export interface RewindScopeOption {
  scope: RewindScope | 'cancel';
  label: string;
  disabled?: boolean;
}
