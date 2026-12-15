import type {DialogProps} from '../../ui/dialog/picker-dialog';

export interface SessionsDialogProps extends DialogProps {
  onChanged?: () => void;
  onNotice?: (text: string) => void;
}

export type TranslateFn = (en: string, vi: string) => string;

export type SessionDialogMode = 'actions' | 'delete' | 'rename';
export type SessionFilterTab = 'all' | 'active' | 'running';
export const SESSION_TABS: readonly SessionFilterTab[] = ['all', 'active', 'running'];
export type SessionStudioTab = SessionFilterTab | 'new';
