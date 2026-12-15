import type {ModelInfo} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export type ModelsStudioTab = 'all' | 'recent' | 'add';
export type ModelsActiveTab = 'all' | 'recent';

export interface PendingAccountSwitch {
  accountId: string;
  modelId: string;
  providerName: string;
  accountAlias?: string;
  effort?: string;
}

export interface EffortTarget {
  accountId: string;
  model: ModelInfo;
}

export interface ModelsDialogProps extends DialogProps {
  accountId?: string;
  onChanged?: () => void;
  isStreaming?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  afterLogin?: {accountId: string; modelId?: string};
}

export type TranslateFn = (en: string, vi: string) => string;

export type ModelsTone = 'foregroundMuted' | 'accent' | 'info' | 'success' | 'warning' | 'error';

export interface ModelsMetaRow {
  label: string;
  value: string;
  tone?: ModelsTone;
}

export interface ModelsOverviewSegment {
  label: string;
  tone?: ModelsTone;
}

export interface PointerClickEventLike {
  button?: number;
  modifiers?: {
    shift?: boolean;
    alt?: boolean;
    ctrl?: boolean;
  };
}
