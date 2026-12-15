import type {PendingQuestion} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const OTHER_MAX_LENGTH = 2000;

export interface QuestionDialogProps extends DialogProps {
  questionId?: string;
  pendingCount?: number;
  readClipboard?: () => Promise<string | undefined>;
}

export interface QuestionRequestDialogProps extends DialogProps {
  request: PendingQuestion;
  pendingCount?: number;
  dismissOnUnmount?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}
