import type {AppearanceConfig} from '@cosmew/contracts';
import type {MouseEvent} from '@opentui/core';
import {isInlineValueAction, SETTINGS_TABS, type ConfigurationRow, type SettingsTab} from './logic';
import {isRemoteClient} from '../../platform/client-call';
import type {useWorkspaceReportClient} from '../../contexts/workspace-report';
import type {FooterActionItem} from '../../ui/layout/action-bar';
import type {InspectorActionItem} from '../../ui/layout/master-detail';
import type {StudioOverviewTone, StudioTabItem} from '../../ui/layout/studio-chrome';
import type {SectionedConfigRow, SettingsScope} from './types';

export type CopyFn = (text: string) => string;

export function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

export function createSafeReportClient(reportClient: ReturnType<typeof useWorkspaceReportClient>) {
  if (isRemoteClient(reportClient)) return reportClient;
  return new Proxy(reportClient, {
    get(target, key, receiver) {
      if (key === 'getWorkspaceDiff') {
        return () => {
          try {
            return target.getWorkspaceDiff();
          } catch {
            return null;
          }
        };
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function formatRowScope(row: SectionedConfigRow, scope: SettingsScope, copy: CopyFn): string {
  if (row.section === 'Appearance') {
    if (scope === 'project') return copy('This session (session override)');
    if (row.source === 'workspace') return copy('Global (shadowed by session override)');
    return copy('Global');
  }
  if (row.source === 'session override') return copy('This session (session override)');
  if (row.scope === 'session' || row.source === 'session' || row.source === 'session only') {
    return copy('This session');
  }
  if (row.scope === 'readonly') return copy('Read-only');
  return copy('Global');
}

export function formatRowValue(
  row: ConfigurationRow,
  vietnamese: boolean,
  untrustedCount: number,
  copy: CopyFn,
): string {
  if (vietnamese && row.label === 'Untrusted repository settings') {
    return `${untrustedCount} đang chờ duyệt · Enter mở /permissions`;
  }
  // Các giá trị này đến trực tiếp từ người dùng hoặc provider và có thể trùng với nhãn giao diện.
  if (['Workspace', 'Active directory', 'Provider', 'Account', 'Default model', 'Active session'].includes(row.label)) {
    return row.value;
  }
  return copy(row.value);
}

export function formatRowDescription(
  row: ConfigurationRow,
  vietnamese: boolean,
  untrustedCount: number,
  untrustedScopes: string,
  copy: CopyFn,
): string {
  if (vietnamese && row.label === 'Untrusted repository settings') {
    return `Đang bỏ qua ${untrustedScopes} chưa được tin cậy. Nhấn Enter để xem trong /permissions.`;
  }
  return row.description ? copy(row.description) : formatRowValue(row, vietnamese, untrustedCount, copy);
}

export function rowValueTone(row: SectionedConfigRow): 'warning' | 'success' | 'dim' | 'command' {
  if (row.label === 'Untrusted repository settings') return 'warning';
  if (row.action === 'sandbox') return row.value === 'Enabled' ? 'success' : 'warning';
  if (row.disabled || ['OFF', 'DISABLED', 'COLLAPSED'].includes(row.value)) return 'dim';
  if (['ON', 'ENABLED', 'VISIBLE'].includes(row.value)) return 'success';
  return 'command';
}

export function metaValueTone(row: SectionedConfigRow): StudioOverviewTone {
  const tone = rowValueTone(row);
  if (tone === 'warning') return 'warning';
  if (tone === 'success') return 'success';
  if (tone === 'dim') return 'foregroundMuted';
  return 'info';
}

export function describeSettingControl(
  row: SectionedConfigRow,
  appearance: AppearanceConfig,
  copy: CopyFn,
): {label: string; tone?: StudioOverviewTone} {
  if (row.disabled) return {label: copy('Unavailable'), tone: 'warning'};
  if (!row.action) return {label: copy('Read-only'), tone: 'foregroundMuted'};
  if (isInlineValueAction(row.action, appearance)) return {label: copy('←/→ or Enter to cycle')};
  return {label: copy('Enter to open')};
}

export function buildSettingsStudioTabs(
  untrustedCount: number,
  vietnamese: boolean,
  copy: CopyFn,
): readonly StudioTabItem<SettingsTab>[] {
  const compactLabels: Record<SettingsTab, string> = {
    Status: 'Hiện tại',
    Config: 'Cấu hình',
    Usage: 'Sử dụng',
    Stats: 'Số liệu',
  };
  return SETTINGS_TABS.map(id => ({
    id,
    label: copy(id),
    ...(vietnamese ? {compactLabel: compactLabels[id]} : {}),
    ...(id === 'Status' && untrustedCount > 0 ? {count: untrustedCount, attention: true} : {}),
  }));
}

export function buildConfigInspectorActions(params: {
  row: SectionedConfigRow | undefined;
  index: number;
  appearance: AppearanceConfig;
  scope: SettingsScope;
  vietnamese: boolean;
  copy: CopyFn;
  rowValueText: string;
  onStep: (index: number, delta: 1 | -1) => void;
  onActivate: (index: number) => void;
  onToggleScope: () => void;
}): InspectorActionItem[] {
  const {row, index, copy} = params;
  if (!row) return [];
  const list: InspectorActionItem[] = [];
  if (!row.disabled && row.action) {
    if (isInlineValueAction(row.action, params.appearance)) {
      list.push({
        id: 'next',
        label: params.vietnamese
          ? `Đổi sang giá trị tiếp theo (${params.rowValueText})`
          : `Change / Next value (${row.value})`,
        tone: 'accent',
        hint: '→ or Enter',
        onTrigger: () => params.onStep(index, 1),
      });
      list.push({
        id: 'prev',
        label: copy('Previous value'),
        hint: '←',
        onTrigger: () => params.onStep(index, -1),
      });
    } else {
      list.push({
        id: 'open',
        label: params.vietnamese ? `Mở ${copy(row.label)}…` : `Open ${row.label}…`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => params.onActivate(index),
      });
    }
  }
  if (row.section === 'Appearance') {
    list.push({
      id: 'scope',
      label: params.vietnamese
        ? `Đổi phạm vi sang ${params.scope === 'global' ? 'dự án (chỉ phiên này)' : 'toàn cục'}`
        : `Switch scope to ${params.scope === 'global' ? 'project (session only)' : 'global'}`,
      hint: 'Ctrl+G',
      onTrigger: params.onToggleScope,
    });
  }
  return list;
}

export function buildConfigEditFooterItems(params: {
  narrow: boolean;
  configSplit: boolean;
  copy: CopyFn;
  onFocusDetail: () => void;
}): FooterActionItem[] {
  const {copy} = params;
  if (params.narrow) {
    return [
      {id: 'move', keys: '↑/↓', label: copy('move')},
      {id: 'change', keys: '←/→', label: copy('change')},
      {id: 'search', keys: '/', label: copy('search')},
    ];
  }
  return [
    {id: 'move', keys: '↑/↓', label: copy('move')},
    {id: 'change', keys: '←/→/Enter', label: copy('change')},
    ...(params.configSplit
      ? [{id: 'actions', keys: 'Alt+→', label: copy('actions'), onTrigger: params.onFocusDetail}]
      : []),
    {id: 'search', keys: '/', label: copy('search')},
  ];
}

export function buildConfigNavFooterItems(params: {
  narrow: boolean;
  copy: CopyFn;
  onSwitchTab: () => void;
  onToggleScope: () => void;
  onClose: () => void;
}): FooterActionItem[] {
  const {copy} = params;
  return [
    {id: 'pages', keys: params.narrow ? 'Tab' : 'Tab/Shift+Tab', label: copy('pages'), onTrigger: params.onSwitchTab},
    {
      id: 'scope',
      keys: 'Ctrl+G',
      label: copy(params.narrow ? 'scope' : 'appearance scope'),
      onTrigger: params.onToggleScope,
    },
    {id: 'close', keys: 'Esc', label: copy(params.narrow ? 'close' : 'to close'), onTrigger: params.onClose},
  ];
}
