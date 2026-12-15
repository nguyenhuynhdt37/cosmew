import type {JSX} from '@opentui/solid';
import {
  HOOK_EVENTS,
  type HookEventName,
  type HookHandlerDefinition,
  type HookImportCandidate,
  type HookImportSource,
  type HookInput,
  type HookManagementAction,
  type HookSettingsScope,
  type HookTemplate,
  type HookValidationIssue,
  type ManagedHookView,
} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';
import {safeText} from '../../ui/primitives/text-layout';
import {englishHookText, hookManagerMessage, hookScopeLabel, type HookText} from './copy';

export const HOOKS_STUDIO_TABS = ['Configured', 'Templates', 'Add', 'Import', 'Events'] as const;
export type HooksStudioTab = (typeof HOOKS_STUDIO_TABS)[number];

export type HooksMainTab = 'Configured' | 'Templates' | 'Import' | 'Events';

export interface HooksManagerDialogProps extends DialogProps {
  fallback?: JSX.Element;
  initialTab?: HooksStudioTab;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

export interface HookFormDraftPreset {
  scope?: HookSettingsScope;
  event?: HookEventName;
  matcher?: string;
  definition?: HookHandlerDefinition;
  sourceLabel?: string;
}

export interface HookFormSavePayload {
  mode: 'add' | 'edit';
  id?: string;
  scope: HookSettingsScope;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}

export type AddHookChoice = 'builder' | 'paste-json';

export interface ImportCandidateRow {
  source: HookImportSource;
  candidate: HookImportCandidate;
}

export type HookTestTarget =
  | {kind: 'saved'; hook: ManagedHookView}
  | {kind: 'draft'; id?: string; event: HookEventName; matcher?: string; definition: HookHandlerDefinition};

export type HookActionId =
  'dry-run' | 'live-test' | 'validate' | 'edit' | 'toggle' | 'remove' | 'open-permissions' | 'open-plugins';

export type HooksStackFrame =
  | {kind: 'hook-actions'; hookId: string}
  | {kind: 'confirm-remove'; hook: ManagedHookView}
  | {kind: 'test'; target: HookTestTarget; initialMode: 'dry-run' | 'live'}
  | {
      kind: 'validate';
      title: string;
      subtitle?: string;
      ok: boolean;
      message?: string;
      issues: readonly HookValidationIssue[];
    }
  | {kind: 'template-install'; template: HookTemplate}
  | {kind: 'import-pick'; row: ImportCandidateRow}
  | {kind: 'add-choice'}
  | {kind: 'paste-json'; initialText?: string; autoParse?: boolean}
  | {kind: 'builder'; mode: 'add'; preset?: HookFormDraftPreset}
  | {kind: 'builder'; mode: 'edit'; hook: ManagedHookView};

export function toMainTab(tab?: HooksStudioTab): HooksMainTab {
  if (tab === 'Templates' || tab === 'Import' || tab === 'Events' || tab === 'Configured') return tab;
  return 'Configured';
}

export function looksLikeHooksJson(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 10 || !trimmed.startsWith('{') || !trimmed.endsWith('}')) return false;
  if (trimmed.includes('"hooks"')) return true;
  return HOOK_EVENTS.some(ev => trimmed.includes(`"${ev}"`));
}

export function progressTextForAction(action: HookManagementAction, t: HookText = englishHookText): string {
  switch (action.type) {
    case 'add':
      return t(
        `Saving ${action.event} hook to ${action.scope}…`,
        `Đang lưu hook ${action.event} vào cài đặt ${hookScopeLabel(action.scope, t)}…`,
      );
    case 'edit':
      return t(`Updating ${action.event} hook…`, `Đang cập nhật hook ${action.event}…`);
    case 'remove':
      return t('Removing hook…', 'Đang xóa hook…');
    case 'enable':
      return t('Enabling hook…', 'Đang bật hook…');
    case 'disable':
      return t('Disabling hook…', 'Đang tắt hook…');
    case 'import':
      return t(
        `Importing ${action.items.length} ${action.items.length === 1 ? 'hook' : 'hooks'} to ${action.scope}…`,
        `Đang nhập ${action.items.length} hook vào cài đặt ${hookScopeLabel(action.scope, t)}…`,
      );
    case 'test':
      return action.live
        ? t('Running sandboxed live test…', 'Đang chạy thử trong sandbox…')
        : t('Running dry-run test…', 'Đang chạy thử mô phỏng…');
    case 'templates':
      return t('Loading hook templates…', 'Đang tải các mẫu hook…');
    case 'parse-snippet':
      return t('Parsing JSON snippet…', 'Đang phân tích JSON…');
    case 'import-scan':
      return t('Scanning hook sources…', 'Đang quét nguồn hook…');
    case 'validate':
      return t('Validating hook…', 'Đang kiểm tra hook…');
    case 'snapshot':
      return t('Refreshing hooks…', 'Đang làm mới hook…');
  }
}

export function buildHookTestAction(
  target: HookTestTarget,
  opts: {live: boolean; sampleInput?: Partial<HookInput>},
): HookManagementAction {
  return target.kind === 'saved'
    ? {
        type: 'test',
        id: target.hook.id,
        live: opts.live,
        ...(opts.sampleInput ? {sampleInput: opts.sampleInput} : {}),
      }
    : {
        type: 'test',
        ...(target.id ? {id: target.id} : {}),
        event: target.event,
        ...(target.matcher ? {matcher: target.matcher} : {}),
        definition: target.definition,
        live: opts.live,
        ...(opts.sampleInput ? {sampleInput: opts.sampleInput} : {}),
      };
}

export function formatMutationOutcomeMessage(
  action: HookManagementAction,
  ok: boolean,
  message: string | undefined,
  problems: readonly string[] | undefined,
  t: HookText = englishHookText,
): string {
  if (!ok) {
    return safeText(
      hookManagerMessage(message ?? problems?.[0] ?? t('Hook update failed.', 'Không cập nhật được hook.'), t),
    );
  }
  const msg = hookManagerMessage(message ?? t('Saved.', 'Đã lưu.'), t);
  const scopeNotice =
    (action.type === 'add' || action.type === 'import' || action.type === 'edit') &&
    (action.scope === 'local' || action.scope === 'project')
      ? t(
          ' Approve its SHA-256 hash in /permissions to activate.',
          msg.includes('/permissions') ? '' : ' Duyệt mã băm SHA-256 trong /permissions để kích hoạt.',
        )
      : '';
  return `${safeText(msg)}${scopeNotice}`;
}
