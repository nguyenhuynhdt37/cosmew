import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const FEEDBACK_MAX_LENGTH = 4000;

export interface PlanApprovalDialogProps extends DialogProps {
  onCancel: () => void;
  onEdit?: (text: string) => Promise<string | undefined>;
  editorLabel?: string;
  readClipboard?: () => Promise<string | undefined>;
}
