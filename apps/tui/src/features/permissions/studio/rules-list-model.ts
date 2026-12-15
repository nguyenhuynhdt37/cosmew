import {
  PERMISSION_MODE_HINTS,
  PERMISSION_MODE_LABELS,
  type PermissionMode,
  type PermissionPromptRequest,
  type PermissionRuleEffect,
  type PermissionSettingsScope,
  type PermissionSettingsSnapshot,
} from '@cosmew/contracts';
import type {PickerItem} from '../../../ui/input/list-picker-types';
import {RULE_TABS, type RuleCounts, type RuleFilter, type RuleTab, type TranslateFn} from '../types';

export const TAB_NOTE: Record<RuleTab, string> = {
  Rules: 'Allow, ask, or deny rules across local, project, and user settings.',
  'Mode & Trust': 'Session permission mode and untrusted repository settings.',
  Blocked: 'Requests denied, expired, or dismissed in this session.',
  Workspace: 'Directories Cosmew can read and write (use /add-dir to add more).',
};

export const VI_TAB_NOTE: Record<RuleTab, string> = {
  Rules: 'Quản lý quy tắc cho phép, hỏi hoặc từ chối ở các mức cấu hình.',
  'Mode & Trust': 'Chế độ quyền của phiên và cấu hình kho mã chưa được tin cậy.',
  Blocked: 'Yêu cầu bị từ chối, hết hạn hoặc đã đóng trong phiên này.',
  Workspace: 'Các thư mục Cosmew có thể đọc và ghi. Dùng /add-dir để thêm thư mục.',
};

export const VI_MODE_LABEL: Record<PermissionMode, string> = {
  default: 'hỏi quyền',
  acceptEdits: 'tự duyệt sửa tệp',
  plan: 'lập kế hoạch',
  bypassPermissions: 'bỏ qua hỏi quyền',
};

export const VI_MODE_HINTS: Record<PermissionMode, string> = {
  default: 'Hỏi trước khi sửa tệp hoặc chạy lệnh cần phê duyệt. Các lệnh đã biết là an toàn có thể chạy tự động.',
  acceptEdits: 'Tự duyệt việc sửa tệp trong thư mục làm việc. Các lệnh vẫn theo chế độ hỏi quyền.',
  plan: 'Chỉ đọc. Có thể chạy các lệnh đã biết là an toàn. Cosmew từ chối sửa tệp, lệnh khác và truy cập mạng.',
  bypassPermissions: 'Bỏ qua các yêu cầu phê duyệt thông thường. Lệnh chạy tại thư mục bên ngoài vẫn cần phê duyệt.',
};

export const VI_EFFECT: Record<PermissionRuleEffect, string> = {
  allow: 'Cho phép',
  ask: 'Hỏi',
  deny: 'Từ chối',
};

export const VI_SCOPE: Record<PermissionSettingsScope, string> = {
  local: 'cục bộ',
  project: 'dự án',
  user: 'người dùng',
};

export const EFFECT_BADGE: Record<PermissionRuleEffect, string> = {
  allow: 'Allow',
  ask: 'Ask',
  deny: 'Deny',
};

export const FILTER_CYCLE: readonly RuleFilter[] = ['all', 'allow', 'ask', 'deny'];

export interface RuleStudioTabItem {
  id: RuleTab;
  label: string;
  compactLabel?: string;
  count?: number;
  attention?: boolean;
}

export interface RuleStudioOverviewSegment {
  label: string;
  tone?: 'success' | 'warning' | 'error' | 'info' | 'foregroundMuted' | 'accent';
}

export function getModeLabel(mode: PermissionMode, tr: TranslateFn): string {
  return tr(PERMISSION_MODE_LABELS[mode], VI_MODE_LABEL[mode]);
}

export function getModeHint(mode: PermissionMode, tr: TranslateFn): string {
  return tr(PERMISSION_MODE_HINTS[mode], VI_MODE_HINTS[mode]);
}

export function getScopeLabel(scope: PermissionSettingsScope, tr: TranslateFn): string {
  return tr(scope, VI_SCOPE[scope]);
}

export function getEffectLabel(effect: PermissionRuleEffect, tr: TranslateFn): string {
  return tr(EFFECT_BADGE[effect], VI_EFFECT[effect]);
}

export function getOutcomeLabel(status: string, tr: TranslateFn): string {
  if (status === 'denied') return tr(status, 'bị từ chối');
  if (status === 'expired') return tr(status, 'đã hết hạn');
  if (status === 'dismissed') return tr(status, 'đã đóng');
  return status;
}

export function getTabNote(tab: RuleTab, tr: TranslateFn): string {
  return tr(TAB_NOTE[tab], VI_TAB_NOTE[tab]);
}

export function computeRuleCounts(snapshot: PermissionSettingsSnapshot): RuleCounts {
  const counts: RuleCounts = {allow: 0, ask: 0, deny: 0};
  for (const file of snapshot.files) {
    counts.allow += file.rules.allow.length;
    counts.ask += file.rules.ask.length;
    counts.deny += file.rules.deny.length;
  }
  return counts;
}

export function nextRuleFilter(current: RuleFilter): RuleFilter {
  return FILTER_CYCLE[(FILTER_CYCLE.indexOf(current) + 1) % FILTER_CYCLE.length]!;
}

export function nextRuleTab(current: RuleTab, step: 1 | -1): RuleTab {
  return RULE_TABS[(RULE_TABS.indexOf(current) + (step < 0 ? RULE_TABS.length - 1 : 1)) % RULE_TABS.length]!;
}

export function defaultHighlightForTab(tab: RuleTab): string {
  if (tab === 'Rules') return 'add';
  if (tab === 'Mode & Trust') return 'mode:default';
  if (tab === 'Workspace') return 'ws:root';
  return '';
}

export function parseRuleItemId(
  id: string,
): {effect: PermissionRuleEffect; scope: PermissionSettingsScope; rule: string} | null {
  const parts = id.split('\0');
  if (parts.length < 3 || !parts[2]) return null;
  return {
    effect: parts[0] as PermissionRuleEffect,
    scope: parts[1] as PermissionSettingsScope,
    rule: parts[2],
  };
}

export function buildRuleStudioTabs(params: {
  snapshot: PermissionSettingsSnapshot;
  totalRuleCount: number;
  blockedCount: number;
  permissionMode: PermissionMode;
  tr: TranslateFn;
}): readonly RuleStudioTabItem[] {
  const {snapshot, totalRuleCount, blockedCount, permissionMode, tr} = params;
  const untrustedCount = snapshot.pendingTrust.length;
  return [
    {id: 'Rules', label: tr('Rules', 'Quy tắc'), count: totalRuleCount},
    {
      id: 'Mode & Trust',
      label: tr('Mode & Trust', 'Chế độ và tin cậy'),
      compactLabel: tr('Mode', 'Chế độ'),
      count: untrustedCount > 0 ? untrustedCount : undefined,
      attention: untrustedCount > 0 || permissionMode === 'bypassPermissions',
    },
    {id: 'Blocked', label: tr('Blocked', 'Bị chặn'), count: blockedCount},
    {
      id: 'Workspace',
      label: tr('Workspace', 'Thư mục'),
      compactLabel: tr('Dirs', 'Thư mục'),
      count: 1 + snapshot.additionalDirectories.length,
    },
  ];
}

export function buildOverviewSegments(params: {
  snapshot: PermissionSettingsSnapshot;
  totalRuleCount: number;
  tr: TranslateFn;
}): readonly RuleStudioOverviewSegment[] {
  const {snapshot, totalRuleCount, tr} = params;
  const segments: RuleStudioOverviewSegment[] = [
    {label: tr(`${totalRuleCount} rules`, `${totalRuleCount} quy tắc`), tone: 'info'},
    {
      label: `Sandbox ${snapshot.sandbox.enabled ? tr('on', 'bật') : tr('OFF', 'TẮT')}`,
      tone: snapshot.sandbox.enabled ? 'success' : 'warning',
    },
  ];
  if (snapshot.pendingTrust.length > 0) {
    segments.push({
      label: tr(`${snapshot.pendingTrust.length} untrusted`, `${snapshot.pendingTrust.length} chưa tin cậy`),
      tone: 'warning',
    });
  }
  return segments;
}

export function buildUntrustedExplanation(
  pendingTrust: PermissionSettingsSnapshot['pendingTrust'],
  tr: TranslateFn,
): string {
  if (!pendingTrust.length) return '';
  const scopes = pendingTrust.map(item => getScopeLabel(item.scope, tr)).join(', ');
  return tr(
    `${pendingTrust.length} repository settings ${pendingTrust.length === 1 ? 'file' : 'files'} (${scopes}) ignored until you approve its exact SHA-256 content.`,
    `Cosmew bỏ qua ${pendingTrust.length} tệp cấu hình kho mã (${scopes}) cho đến khi bạn duyệt đúng nội dung theo mã SHA-256.`,
  );
}

export function buildFilterBarText(
  activeFilter: RuleFilter,
  counts: RuleCounts,
  narrow: boolean,
  tr: TranslateFn,
): string {
  const fmtFilter = (value: RuleFilter, label: string) => (activeFilter === value ? `[${label}]` : label);
  return narrow
    ? `${fmtFilter('all', tr('All', 'Tất cả'))} ${fmtFilter('allow', `${getEffectLabel('allow', tr)}(${counts.allow})`)} ${fmtFilter('ask', `${getEffectLabel('ask', tr)}(${counts.ask})`)} ${fmtFilter('deny', `${getEffectLabel('deny', tr)}(${counts.deny})`)}`
    : `${tr('Filter', 'Bộ lọc')}: ${fmtFilter('all', tr('All', 'Tất cả'))} · ${fmtFilter('allow', `${getEffectLabel('allow', tr)} (${counts.allow})`)} · ${fmtFilter('ask', `${getEffectLabel('ask', tr)} (${counts.ask})`)} · ${fmtFilter('deny', `${getEffectLabel('deny', tr)} (${counts.deny})`)}  ${tr('(c cycle)', '(c để đổi)')}`;
}

export function buildRulesStudioItems(params: {
  snapshot: PermissionSettingsSnapshot;
  activeTab: RuleTab;
  isSplit: boolean;
  permissionMode: PermissionMode;
  bypassAvailable: boolean;
  workspace: string;
  blocked: readonly PermissionPromptRequest[];
  ruleFilter: RuleFilter;
  tr: TranslateFn;
}): PickerItem[] {
  const {snapshot, activeTab, isSplit, permissionMode, bypassAvailable, workspace, blocked, ruleFilter, tr} = params;
  if (activeTab === 'Mode & Trust') {
    const modes: PermissionMode[] = [
      'default',
      'acceptEdits',
      'plan',
      ...(bypassAvailable ? (['bypassPermissions'] as const) : []),
    ];
    return [
      ...modes.map(mode => ({
        id: `mode:${mode}`,
        label: getModeLabel(mode, tr),
        current: permissionMode === mode,
        description: isSplit ? undefined : getModeHint(mode, tr),
        keywords: PERMISSION_MODE_HINTS[mode],
      })),
      ...snapshot.pendingTrust.flatMap(pending => [
        {
          id: `trust-session:${pending.path}`,
          label: tr(
            `Trust ${pending.scope} settings for this session`,
            `Tin cậy cấu hình ${getScopeLabel(pending.scope, tr)} trong phiên này`,
          ),
          description: isSplit ? undefined : pending.grants.join('; ').slice(0, 200),
          keywords: pending.grants.join('; ').slice(0, 200),
        },
        {
          id: `trust-always:${pending.path}`,
          label: tr(
            `Always trust this content of ${pending.scope} settings`,
            `Luôn tin cậy nội dung cấu hình ${getScopeLabel(pending.scope, tr)} này`,
          ),
          description: isSplit ? undefined : pending.path,
          keywords: pending.path,
        },
      ]),
    ];
  }
  if (activeTab === 'Blocked') {
    return blocked.map(request => ({
      id: request.approvalId,
      label: `${request.action} ${request.target}`.slice(0, 80),
      description: getOutcomeLabel(request.status, tr),
    }));
  }
  if (activeTab === 'Workspace') {
    return [
      {id: 'ws:root', label: workspace, description: tr('Working directory', 'Thư mục làm việc')},
      ...snapshot.additionalDirectories.map(dir => ({
        id: `ws:${dir}`,
        label: dir,
        description: tr('Additional directory', 'Thư mục bổ sung'),
      })),
    ];
  }
  const visibleEffects: readonly PermissionRuleEffect[] =
    ruleFilter === 'all' ? (['allow', 'ask', 'deny'] as const) : [ruleFilter];
  return [
    {id: 'add', label: tr('Add a new rule…', 'Thêm quy tắc mới…')},
    ...visibleEffects.flatMap(ruleEffect =>
      snapshot.files.flatMap(file =>
        file.rules[ruleEffect].map(rule => ({
          id: `${ruleEffect}\0${file.scope}\0${rule}`,
          label: `[${getEffectLabel(ruleEffect, tr)}] ${rule}`,
          description: `${getScopeLabel(file.scope, tr)}${file.trusted ? '' : tr(', untrusted', ', chưa tin cậy')}`,
        })),
      ),
    ),
  ];
}

export function computePickerRows(params: {
  compactRows: boolean;
  fullScreen: boolean;
  activeTab: RuleTab;
  narrow: boolean;
  permissionMode: PermissionMode;
  diagnosticsCount: number;
  effectiveRows: number;
  hasTaskMessage: boolean;
  sizeVisibleRows: number;
  explicitVisibleRows?: number;
}): number {
  const {
    compactRows,
    fullScreen,
    activeTab,
    narrow,
    permissionMode,
    diagnosticsCount,
    effectiveRows,
    hasTaskMessage,
    sizeVisibleRows,
    explicitVisibleRows,
  } = params;
  if (compactRows) return Math.max(3, Math.min(sizeVisibleRows, 6));
  if (fullScreen) {
    const filterable = activeTab !== 'Workspace' && activeTab !== 'Mode & Trust';
    const headerChrome =
      2 +
      (1 + (!narrow ? 1 : 0)) +
      (narrow ? 2 : 1) +
      1 +
      (permissionMode === 'bypassPermissions' ? 2 : 0) +
      (activeTab === 'Mode & Trust' ? (narrow ? 1 : 2) : 0) +
      Math.min(2, diagnosticsCount) +
      (!narrow ? 1 : 0);
    const searchChrome = filterable ? 3 : 0;
    const footerChrome = (effectiveRows >= 18 ? 1 : 0) + (narrow ? 2 : 1) + (hasTaskMessage ? 1 : 0);
    const computed = Math.max(4, effectiveRows - headerChrome - searchChrome - footerChrome - 2);
    return explicitVisibleRows !== undefined ? Math.min(sizeVisibleRows, computed) : computed;
  }
  return sizeVisibleRows;
}
