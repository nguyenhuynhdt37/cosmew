import type {Account, Integration, ModelInfo, Provider, Selection} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import type {PickerItem} from '../../ui/input/list-picker-types';

export type ModelsStudioTab = 'all' | 'recent' | 'add';
export type ModelsActiveTab = 'all' | 'recent';

export interface ModelPickerEntry extends PickerItem {
  kind: 'recent' | 'connected' | 'disconnected' | 'connect';
  providerId: string;
  providerName: string;
  accountId?: string;
  accountAlias?: string;
  modelId?: string;
  model?: ModelInfo;
}

export interface BuildModelPickerOptions {
  accounts: readonly Account[];
  providers: readonly Provider[];
  integrations: readonly Integration[];
  cachedModels: (accountId: string) => readonly ModelInfo[];
  recentModels: readonly Selection[];
  activeSelection: Selection | null;
  activeAccountId?: string | null;
  showAll: boolean;
  language?: UiLanguage;
}

export interface BuiltModelPickerList {
  items: ModelPickerEntry[];
  hiddenNonCoding: number;
}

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
