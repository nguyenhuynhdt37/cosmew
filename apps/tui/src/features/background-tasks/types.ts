import type {useTranslateText} from '../../contexts/ui-language';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const TASK_MARKS = {running: '●', done: '✔', failed: '✘', stopped: '■'} as const;

export const TASK_STUDIO_TABS = ['all', 'running', 'completed', 'agents', 'shell'] as const;
export type TaskStudioTab = (typeof TASK_STUDIO_TABS)[number];

/** Chỉ snapshot/điều khiển: shell vẫn là chủ sở hữu duy nhất của các turn SDK và thông báo. */
export type TaskDialogProps = DialogProps & {initialTaskId?: string; onClose?: () => void};

export type TaskTranslate = ReturnType<typeof useTranslateText>;

export interface TaskListItem {
  id: string;
  label: string;
  labelTone?: 'dim' | 'error' | 'success' | 'warning';
  dim?: boolean;
  group?: string;
  description?: string;
}
