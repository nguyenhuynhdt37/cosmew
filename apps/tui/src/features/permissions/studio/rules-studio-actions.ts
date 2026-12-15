import type {PermissionMode, PermissionRuleEffect} from '@cosmew/contracts';
import type {FooterActionItem} from '../../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../../ui/layout/master-detail';
import type {PendingRuleRemoval, RuleFilter, RuleTab, TranslateFn} from '../types';
import {getEffectLabel, getModeLabel, parseRuleItemId} from './rules-list-model';

export interface BuildInspectorActionsParams {
  activeTab: RuleTab;
  highlight: string;
  ruleFilter: RuleFilter;
  permissionMode: PermissionMode;
  tr: TranslateFn;
  onStartAddWithEffect: (effect: PermissionRuleEffect) => void;
  onCycleFilter: () => void;
  onRequestRemove: (pending: PendingRuleRemoval) => void;
  onApplyMode: (mode: PermissionMode) => void;
  onApproveTrust: (path: string, persist: boolean) => void;
}

export function buildInspectorActions(params: BuildInspectorActionsParams): InspectorActionItem[] {
  const {
    activeTab,
    highlight,
    ruleFilter,
    permissionMode,
    tr,
    onStartAddWithEffect,
    onCycleFilter,
    onRequestRemove,
    onApplyMode,
    onApproveTrust,
  } = params;

  if (activeTab === 'Rules') {
    if (highlight === 'add') {
      return [
        {
          id: 'new-allow',
          label: tr('Add Allow rule (run without asking)', 'Thêm quy tắc Cho phép (chạy không hỏi)'),
          tone: 'success',
          onTrigger: () => onStartAddWithEffect('allow'),
        },
        {
          id: 'new-ask',
          label: tr('Add Ask rule (always prompt)', 'Thêm quy tắc Hỏi (luôn hỏi trước)'),
          tone: 'warning',
          onTrigger: () => onStartAddWithEffect('ask'),
        },
        {
          id: 'new-deny',
          label: tr('Add Deny rule (always block)', 'Thêm quy tắc Từ chối (luôn chặn)'),
          tone: 'error',
          onTrigger: () => onStartAddWithEffect('deny'),
        },
        {
          id: 'cycle-filter',
          label: tr(
            `Filter rule type (${ruleFilter})`,
            `Lọc loại quy tắc (${ruleFilter === 'all' ? 'tất cả' : getEffectLabel(ruleFilter, tr)})`,
          ),
          hint: 'c',
          onTrigger: onCycleFilter,
        },
      ];
    }
    const parsed = parseRuleItemId(highlight);
    if (parsed) {
      return [
        {
          id: 'remove',
          label: tr(`Remove ${parsed.effect} rule…`, `Xóa quy tắc ${getEffectLabel(parsed.effect, tr)}…`),
          tone: 'error',
          hint: 'Enter',
          onTrigger: () => onRequestRemove(parsed),
        },
      ];
    }
    return [];
  }

  if (activeTab === 'Mode & Trust') {
    if (highlight.startsWith('mode:')) {
      const mode = highlight.slice(5) as PermissionMode;
      return [
        {
          id: 'apply-mode',
          label:
            permissionMode === mode
              ? tr(`${getModeLabel(mode, tr)} (active)`, `${getModeLabel(mode, tr)} (đang dùng)`)
              : tr(`Switch to ${getModeLabel(mode, tr)}`, `Chuyển sang ${getModeLabel(mode, tr)}`),
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => onApplyMode(mode),
        },
      ];
    }
    if (highlight.startsWith('trust-')) {
      const persist = highlight.startsWith('trust-always:');
      const path = highlight.slice(highlight.indexOf(':') + 1);
      return [
        {
          id: 'trust',
          label: persist
            ? tr('Always trust this file content', 'Luôn tin cậy nội dung tệp này')
            : tr('Trust for this session', 'Tin cậy trong phiên này'),
          tone: 'warning',
          hint: 'Enter',
          onTrigger: () => onApproveTrust(path, persist),
        },
      ];
    }
    return [];
  }

  return [];
}

export interface BuildStudioFooterParams {
  busy: boolean;
  detailFocusedSplit: boolean;
  inspectorActionCount: number;
  activeTab: RuleTab;
  highlight: string;
  narrow: boolean;
  tr: TranslateFn;
  onApplyInspectorAction: () => void;
  onFocusMaster: () => void;
  onNextTab: () => void;
  onClose: () => void;
  onSelectItem: (id: string) => void;
  onCycleFilter: () => void;
  onStartAddFlow: () => void;
}

export function buildStudioFooterItems(params: BuildStudioFooterParams): FooterActionItem[] {
  const {
    busy,
    detailFocusedSplit,
    inspectorActionCount,
    activeTab,
    highlight,
    narrow,
    tr,
    onApplyInspectorAction,
    onFocusMaster,
    onNextTab,
    onClose,
    onSelectItem,
    onCycleFilter,
    onStartAddFlow,
  } = params;

  if (detailFocusedSplit) {
    return [
      {id: 'action', keys: '↑/↓', label: tr('action', 'thao tác')},
      {
        id: 'apply',
        keys: 'Enter',
        label: tr('apply', 'áp dụng'),
        disabled: busy || inspectorActionCount === 0,
        onTrigger: onApplyInspectorAction,
      },
      {
        id: 'back',
        keys: 'Alt+←/Esc',
        label: tr('back to list', 'về danh sách'),
        onTrigger: onFocusMaster,
      },
    ];
  }

  const navItems: FooterActionItem[] = [
    {id: 'tab', keys: 'Tab', label: tr('switch', 'đổi tab'), onTrigger: onNextTab},
    {id: 'close', keys: 'Esc', label: tr('close', 'đóng'), onTrigger: onClose},
  ];

  if (activeTab === 'Rules') {
    return [
      {
        id: 'enter',
        keys: 'Enter',
        label: highlight === 'add' ? tr('add rule', 'thêm quy tắc') : tr('remove rule', 'xóa quy tắc'),
        disabled: busy,
        onTrigger: () => onSelectItem(highlight),
      },
      {
        id: 'filter',
        keys: 'c',
        label: narrow ? tr('type', 'loại') : tr('filter type', 'lọc theo loại'),
        onTrigger: onCycleFilter,
      },
      {id: 'new', keys: 'n', label: tr('new', 'thêm'), disabled: busy, onTrigger: onStartAddFlow},
      ...navItems,
    ];
  }

  if (activeTab === 'Mode & Trust') {
    return [
      {
        id: 'enter',
        keys: 'Enter',
        label: narrow ? tr('select', 'chọn') : tr('select mode/trust', 'chọn chế độ / tin cậy'),
        disabled: busy,
        onTrigger: () => onSelectItem(highlight),
      },
      ...navItems,
    ];
  }

  return [{id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')}, ...navItems];
}
