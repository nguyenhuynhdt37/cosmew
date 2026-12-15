import type {FooterActionItem} from '../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../ui/layout/master-detail';
import type {ModelPickerEntry} from './logic';
import type {ModelsStudioTab, TranslateFn} from './types';

export function buildModelInspectorActions(params: {
  entry: ModelPickerEntry | undefined;
  isEmptyRecent: boolean;
  isCurrent: boolean;
  currentEffort: string;
  t: TranslateFn;
  onSelectStudioTab: (next: ModelsStudioTab) => void;
  onOpenManual: () => void;
  onSelectEntry: (entry: ModelPickerEntry) => void;
  onApplySessionOnly: (entry: ModelPickerEntry) => void;
  onOpenEffortTarget: (entry: ModelPickerEntry) => void;
  onRefreshAccount: (accountId: string) => void;
}): InspectorActionItem[] {
  const {entry, t} = params;
  if (!entry) {
    if (params.isEmptyRecent) {
      return [
        {
          id: 'browse-all',
          label: t('Switch to All Models', 'Chuyển đến tất cả mô hình'),
          tone: 'accent',
          hint: 'Tab',
          onTrigger: () => params.onSelectStudioTab('all'),
        },
        {
          id: 'manual',
          label: t('Add custom model ID…', 'Thêm mã mô hình…'),
          hint: 'Ctrl+A',
          onTrigger: params.onOpenManual,
        },
      ];
    }
    return [];
  }
  if (entry.kind === 'connect') {
    return [
      {
        id: 'connect',
        label: t('Connect or add custom provider', 'Kết nối hoặc thêm nhà cung cấp'),
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => params.onSelectEntry(entry),
      },
    ];
  }
  if (entry.kind === 'disconnected') {
    return [
      {
        id: 'signin',
        label: `Sign in to ${entry.providerName}`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => params.onSelectEntry(entry),
      },
    ];
  }
  if (!entry.accountId) return [];
  const accountId = entry.accountId;
  const list: InspectorActionItem[] = [];
  if (entry.modelId) {
    list.push({
      id: 'use-default',
      label: params.isCurrent
        ? t('Keep active (apply effort)', 'Giữ mô hình này và áp dụng mức suy luận')
        : `Use ${entry.modelId}`,
      tone: 'accent',
      hint: 'Enter',
      onTrigger: () => params.onSelectEntry(entry),
    });
    list.push({
      id: 'use-session',
      label: t('Use for this session only', 'Chỉ dùng trong phiên này'),
      hint: 'Ctrl+S',
      onTrigger: () => params.onApplySessionOnly(entry),
    });
    if (entry.model) {
      list.push({
        id: 'effort-picker',
        label: `Reasoning effort picker (${params.currentEffort})`,
        hint: 'Ctrl+E',
        onTrigger: () => params.onOpenEffortTarget(entry),
      });
    }
  }
  list.push({
    id: t('refresh', 'làm mới'),
    label: t('Refresh models for account', 'Làm mới mô hình của tài khoản'),
    hint: 'Ctrl+R',
    onTrigger: () => params.onRefreshAccount(accountId),
  });
  list.push({
    id: 'manual',
    label: t('Add custom model ID…', 'Thêm mã mô hình…'),
    hint: 'Ctrl+A',
    onTrigger: params.onOpenManual,
  });
  return list;
}

export function buildModelsFooterItems(params: {
  isSplit: boolean;
  detailFocused: boolean;
  actionCursor: number;
  hasInspectorActions: boolean;
  entry: ModelPickerEntry | undefined;
  isEmptyRecent: boolean;
  width: number;
  t: TranslateFn;
  onInvokeAction: (index: number) => void;
  onFocusMaster: () => void;
  onFocusDetail: () => void;
  onSelectStudioTab: (next: ModelsStudioTab) => void;
  onSelectEntry: (entry: ModelPickerEntry) => void;
  onOpenEffortPicker: () => void;
  onRefresh: () => void;
  onOpenManual: () => void;
  onClose: () => void;
}): FooterActionItem[] {
  const {isSplit, detailFocused, entry, isEmptyRecent, width, t} = params;
  if (isSplit && detailFocused) {
    return [
      {id: 'nav', keys: '↑/↓', label: t('action', 'thao tác')},
      {
        id: 'run',
        keys: 'Enter',
        label: t('run', 'chạy'),
        onTrigger: () => params.onInvokeAction(params.actionCursor),
      },
      {
        id: 'back',
        keys: 'Alt+←/Esc',
        label: t('back', 'quay lại'),
        onTrigger: params.onFocusMaster,
      },
    ];
  }
  const canPickEffort = Boolean(entry && entry.kind !== 'disconnected' && entry.accountId && entry.model);
  const selectAction = () => {
    if (isEmptyRecent) {
      params.onSelectStudioTab('all');
      return;
    }
    if (entry) params.onSelectEntry(entry);
  };

  if (width < 52) {
    return [
      {
        id: t('select', 'chọn'),
        keys: 'Enter',
        label: isEmptyRecent ? 'all' : t('select', 'chọn'),
        onTrigger: selectAction,
      },
      {id: t('effort', 'suy luận'), keys: '←/→', label: t('effort', 'suy luận')},
      {id: t('close', 'đóng'), keys: 'Esc', label: '', onTrigger: params.onClose},
    ];
  }
  if (width < 68) {
    return [
      {
        id: t('select', 'chọn'),
        keys: 'Enter',
        label: isEmptyRecent ? 'all' : t('select', 'chọn'),
        onTrigger: selectAction,
      },
      {id: t('effort', 'suy luận'), keys: '←/→', label: t('effort', 'suy luận')},
      {
        id: 'add',
        keys: 'Ctrl+A',
        label: t('add', 'thêm'),
        onTrigger: params.onOpenManual,
      },
      {id: t('close', 'đóng'), keys: 'Esc', label: t('close', 'đóng'), onTrigger: params.onClose},
    ];
  }
  const list: FooterActionItem[] = [
    {
      id: t('select', 'chọn'),
      keys: 'Enter',
      label: isEmptyRecent ? t('all models', 'tất cả mô hình') : t('select', 'chọn'),
      onTrigger: selectAction,
    },
    {id: t('effort', 'suy luận'), keys: '←/→', label: t('effort', 'suy luận')},
    {
      id: 'effort-picker',
      keys: 'Ctrl+E',
      label: t('effort', 'suy luận'),
      disabled: !canPickEffort,
      onTrigger: params.onOpenEffortPicker,
    },
    {id: t('refresh', 'làm mới'), keys: 'Ctrl+R', label: t('refresh', 'làm mới'), onTrigger: params.onRefresh},
    {
      id: 'add',
      keys: 'Ctrl+A',
      label: t('add', 'thêm'),
      onTrigger: params.onOpenManual,
    },
  ];
  if (isSplit && params.hasInspectorActions) {
    list.push({
      id: t('actions', 'thao tác'),
      keys: 'Alt+→',
      label: t('actions', 'thao tác'),
      onTrigger: params.onFocusDetail,
    });
  }
  list.push({id: t('close', 'đóng'), keys: 'Esc', label: t('close', 'đóng'), onTrigger: params.onClose});
  return list;
}
