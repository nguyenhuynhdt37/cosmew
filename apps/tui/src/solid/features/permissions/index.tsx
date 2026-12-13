/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {For, Match, Show, Switch, batch, createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  ListDetailStudio,
  MasterDetailPane,
  StudioMetaGrid,
  StudioProblemCard,
  StudioSection,
  Text,
  canSplitMasterDetail,
  useMasterDetailFocus,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioOverviewTone,
  type StudioTabItem,
} from '../../ui';
import {
  BYPASS_PERMISSIONS_WARNING,
  PERMISSION_MODE_HINTS,
  PERMISSION_MODE_LABELS,
  type PermissionMode,
  type PermissionSettingsScope,
  type PermissionPromptRequest,
  type PermissionResolutionScope,
  type PermissionRuleEffect,
} from '@cosmew/contracts';
import {useClient as useFutrynClient, useClientState} from '../../contexts/client';
import {createKeybindings as useKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useUiLanguage, useTranslateText} from '../../contexts/ui-language';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useOverlay} from '../../contexts/overlay';
import {
  DialogBody,
  DialogFrame,
  DiffView,
  ListPicker,
  TextLine,
  safeText,
  truncatePath,
  truncateText,
  useDialogFullScreen,
  useDialogRows,
  useUiTheme,
  wrapText,
} from '../../ui';
import {applyCursorEditKey, insertAtCursor, sliceCursorWindow, useInlinePaste} from '../question/text-cursor';
import {Dialog, PickerDialog, TextEntry, useDialogSize, useDialogTask, usePicker, type DialogProps} from '../picker';
import {acceptEditsCopy, vietnamesePermissionChoice, vietnamesePermissionTitle} from './copy';
import {
  createsFile,
  isEscalation,
  permissionChoiceLabel,
  permissionChoices,
  permissionTitle,
  type PermissionChoiceId,
} from '../../../core/features/permissions/logic';
export {
  permissionChoices,
  permissionChoiceLabel,
  isEscalation,
  isNoSandboxCommand,
  permissionTitle,
} from '../../../core/features/permissions/logic';
export function usePermissions() {
  const client = useFutrynClient();
  const state = useClientState();
  const rules = createMemo(() => {
    state.revision();
    return client.permissionRules();
  });
  const router = usePicker();
  return {
    ...router,
    get pending() {
      state.revision();
      return client.listPendingPermissions();
    },
    get rules() {
      return rules();
    },
    get mode() {
      state.revision();
      return client.permissionMode();
    },
    /** Shift+Tab: default -> acceptEdits -> plan (-> bypassPermissions when launched in it). */
    cycleMode: () => callClient(client, 'cyclePermissionMode'),
    openPermissions: (props: PermissionsDialogProps = {}) =>
      router.open('permissions', () => <PermissionsDialog {...props} />),
  };
}
export interface PermissionsDialogProps extends DialogProps {
  approvalId?: string;
  toolName?: string;
  pendingCount?: number;
  /** SDK has no denial-reason field. Host may deliver this text as user feedback after denying. */
  onDenied?: (reason: string, request: PermissionPromptRequest) => void;
  readClipboard?: () => Promise<string | undefined>;
}
const AMEND_MAX_LENGTH = 2048;
export function PermissionsDialog(props: PermissionsDialogProps) {
  const client = useFutrynClient();
  const state = useClientState();
  const router = useOverlay();
  const pending = createMemo(() => {
    state.revision();
    return client.listPendingPermissions();
  });
  const request = createMemo(() => pending().find(r => !props.approvalId || r.approvalId === props.approvalId));
  createEffect(() => {
    if (router.active?.id === 'permissions') {
      router.setFullScreen('permissions', !request()?.approvalId);
    }
  });
  return (
    <Show when={request()?.approvalId} keyed fallback={<PermissionRulesDialog {...props} />}>
      {_id => (
        <PermissionRequestDialog
          {...props}
          pendingCount={props.pendingCount ?? pending().length}
          request={request()!}
        />
      )}
    </Show>
  );
}
export function PermissionRequestDialog({
  request,
  toolName,
  pendingCount,
  onDenied,
  readClipboard,
  dismissOnUnmount = true,
  ...props
}: PermissionsDialogProps & {request: PermissionPromptRequest; dismissOnUnmount?: boolean}) {
  const client = useFutrynClient();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const clientState = useClientState();
  const router = useOverlay();
  const owner = router.active?.content;
  const close = () => {
    if (router.active?.content === owner) router.close();
  };
  const task = useDialogTask();
  const size = useDialogSize(props);
  const {color} = useTheme();
  const ui = useUiTheme();
  const title = permissionTitle(request, toolName);
  const dialogRows = useDialogRows();
  const terminal = useTerminalSize();
  const compact = () => (dialogRows() ?? terminal().rows) < 18;
  const mode = client.permissionMode();
  const items = permissionChoices(request, mode);
  // Short and narrow: wrapped labels would push choices off the screen.
  const terse = () => compact() && size.width < 60;
  const escalation = isEscalation(request);
  const trust = request.capability === 'settings.trust';
  const canAmend = !trust && Boolean(onDenied);
  const safeFirst = escalation || trust;
  const initialLiveCount = client.listPendingPermissions().length;
  const queueCount = createMemo(() => {
    clientState.revision();
    const live = client.listPendingPermissions().length;
    if (pendingCount === undefined) return live;
    return live !== initialLiveCount ? live : pendingCount;
  });
  const [cursor, setCursor] = createSignal(safeFirst ? items.length - 1 : 0);
  const [amending, setAmending] = createSignal(false);
  const [amendText, setAmendText] = createSignal('');
  const [amendCursor, setAmendCursor] = createSignal(0);
  onCleanup(() => {
    if (dismissOnUnmount && client.listPendingPermissions().some(r => r.approvalId === request.approvalId))
      void callClient(client, 'dismissPermissionDialog', request.approvalId).catch(() => {});
  });
  const pauseAmend = () => {
    setAmending(false);
  };
  const clearAmend = () => {
    setAmending(false);
    setAmendText('');
    setAmendCursor(0);
  };
  const applyAmendEdit = (next?: {text: string; cursor: number}) => {
    if (!next) return;
    setAmendText(next.text);
    setAmendCursor(next.cursor);
  };
  const pasteAmendFromClipboard = useInlinePaste({
    active: () => !task.busy() && amending(),
    readClipboard,
    onText: raw =>
      applyAmendEdit(insertAtCursor({text: amendText(), cursor: amendCursor()}, raw, true, AMEND_MAX_LENGTH)),
  });
  const resolve = (decision: PermissionResolutionScope, reason = '') => {
    if (task.busy()) return;
    void task.run(async () => {
      await callClient(client, 'resolvePermission', request.approvalId, request.scopeHash, decision);
      if (decision === 'deny') clearAmend();
      if (decision === 'deny' && onDenied) {
        try {
          void Promise.resolve(onDenied(reason, request)).catch(() => {});
        } catch {
          /* Best-effort feedback callback after denial. */
        }
      }
      if (!client.listPendingPermissions().length) close();
    });
  };
  const choose = (id: PermissionChoiceId) => {
    if (task.busy()) return;
    if (id !== 'acceptEdits') return resolve(id);
    void task.run(async () => {
      await callClient(client, 'resolvePermission', request.approvalId, request.scopeHash, 'once');
      await callClient(client, 'setPermissionMode', 'acceptEdits');
      if (!client.listPendingPermissions().length) close();
    });
  };
  const move = (delta: number) => void setCursor(current => (current + delta + items.length) % items.length);
  // Confirmation keys: Enter confirms the selection, ↑/↓ choose, Tab opens/closes the comment field, Shift+Tab takes the
  // "accept edits for the session" choice (or closes the comment field). Esc exits amending first while preserving draft.
  useKeybindings({
    Confirmation: {
      'confirm:no': () => {
        if (task.busy()) return;
        if (amending()) {
          pauseAmend();
          return;
        }
        resolve('deny');
      },
      'confirm:previous': () => (task.busy() ? undefined : amending() ? false : move(-1)),
      'confirm:next': () => (task.busy() ? undefined : amending() ? false : move(1)),
      'confirm:yes': () => {
        if (task.busy()) return;
        if (amending()) {
          resolve('deny', amendText());
          return;
        }
        choose(items[cursor()]!.id);
      },
      'confirm:amend': () => {
        if (task.busy() || !canAmend) return;
        if (amending()) pauseAmend();
        else setAmending(true);
      },
      'confirm:cycleMode': () => {
        if (task.busy()) return;
        if (amending()) return pauseAmend();
        const accept = items.find(item => item.id === 'acceptEdits');
        if (accept) choose(accept.id);
      },
    },
    Select: {
      'select:cancel': () => {
        if (task.busy()) return;
        if (amending()) {
          pauseAmend();
          return;
        }
        return false;
      },
      'select:accept': () => {
        if (task.busy()) return;
        if (amending()) {
          resolve('deny', amendText());
          return;
        }
        return false;
      },
    },
  });
  const revokeGrants = () => {
    if (task.busy()) return;
    void task.run(async () => {
      await callClient(client, 'revokeToolGrants');
    });
  };
  const grantCount = createMemo(() => {
    clientState.revision();
    return client.listToolGrants().length;
  });
  const amendFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'submit', keys: 'Enter', label: tr('submit', 'gửi'), onTrigger: () => resolve('deny', amendText())},
    {id: 'back', keys: 'Esc', label: tr('back', 'quay lại'), onTrigger: pauseAmend},
  ]);
  const mainFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'cancel', keys: 'Esc', label: tr('to cancel', 'hủy'), onTrigger: () => resolve('deny')},
    ...(canAmend
      ? [
          {
            id: 'amend',
            keys: 'Tab',
            label: tr('to amend', 'gửi góp ý'),
            onTrigger: () => {
              if (!task.busy()) setAmending(true);
            },
          },
        ]
      : []),
  ]);
  const grantFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'revoke', keys: 'Ctrl+X', label: tr('revoke grants', 'thu hồi quyền'), onTrigger: revokeGrants},
  ]);
  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || task.busy()) return;
        if (key.ctrl && input === 'x') {
          revokeGrants();
          return true;
        }
        if (amending()) {
          const result = applyCursorEditKey(
            {text: amendText(), cursor: amendCursor()},
            input,
            key,
            AMEND_MAX_LENGTH,
            pasteAmendFromClipboard,
          );
          if (result.next) applyAmendEdit(result.next);
          return result.handled ? true : undefined;
        }
        if (key.ctrl || key.meta || key.super || key.tab) return;
        const at = items.findIndex(item => item.key === input);
        if (at >= 0) choose(items[at]!.id);
      },
    },
  );
  const muted = color('foregroundMuted');
  const kind = request.capability;
  const edit = kind === 'fs.write';
  const command = kind === 'process.execute';
  const path = edit || kind === 'fs.read' || trust;
  const outside =
    request.review?.outsideWorkspace ??
    /outside (?:the )?working directories/i.test(`${request.action} ${request.reason}`);
  const highRisk = request.riskLevel === 'high';
  const width = () => size.width - 2;
  const veryShort = () => (dialogRows() ?? terminal().rows) < 10;
  const target = safeText(request.review?.target ?? request.target);
  const cwd =
    request.review?.cwd ??
    /^(?:Run in |Run WITHOUT SANDBOX in )(.+?)(?: · | \(outside the working directories\)|$)/.exec(
      request.action,
    )?.[1] ??
    /^Run from (.+)/.exec(request.reason)?.[1] ??
    client.workspace();
  const reason = safeText(request.reason);
  const justification = () =>
    escalation
      ? safeText(
          request.review?.justification ??
            reason.split(" Model's reason: ")[1] ??
            (request.commandSandbox === 'excluded'
              ? 'sandbox.excludedCommands'
              : reason.startsWith('WITHOUT THE SANDBOX:')
                ? tr('The model gave no reason.', 'Mô hình chưa nêu lý do.')
                : reason),
        )
      : undefined;
  const sandbox = () =>
    escalation
      ? tr('NO SANDBOX · Full user permissions', 'KHÔNG CÓ SANDBOX · Toàn quyền của người dùng')
      : request.commandSandbox === 'disabled'
        ? tr('Sandbox off · /sandbox to enable', 'Sandbox tắt · /sandbox để bật')
        : request.commandSandbox === 'sandboxed'
          ? tr('Sandbox on', 'Sandbox bật')
          : undefined;
  const identity = kind === 'mcp.call' ? /^mcp__(.+?)__(.+)$/.exec(target) : null;
  const targetRows = createMemo(() => wrapText(target, width()).map(line => line.trimEnd()));
  const inlineCommand = () =>
    command && !veryShort() && targetRows().length > 1 && targetRows().length <= (compact() ? 2 : 5);
  const pathLabel = () => truncatePath(target.replace(/\n/g, ' '), width());
  const cwdPrefix = () => tr('Cwd: ', 'Thư mục: ');
  const cwdLabel = () => truncatePath(safeText(cwd).replace(/\n/g, ' '), width() - cwdPrefix().length);
  const justificationRows = createMemo(() => {
    const value = justification();
    return value === undefined || (veryShort() && value === 'NO SANDBOX')
      ? []
      : wrapText(`${tr('Reason', 'Lý do')}: ${value}`, width()).map(line => line.trimEnd());
  });
  const argumentsRaw = () => (request.review?.arguments === undefined ? undefined : safeText(request.review.arguments));
  const argumentLabel = () =>
    trust ? tr('Grants', 'Quyền') : kind === 'network.search' ? tr('Query', 'Truy vấn') : tr('Arguments', 'Tham số');
  const argumentPreview = () => {
    const raw = argumentsRaw();
    if (raw === undefined) return undefined;
    const lines = raw.split('\n');
    return raw.startsWith('{\n') ? lines[1]?.trim() || raw : lines[0]!;
  };
  const firstArgument = () => {
    const preview = argumentPreview();
    if (preview === undefined) return undefined;
    return truncateText(`${argumentLabel()}: ${preview}`, width());
  };
  const extraArguments = () => {
    const raw = argumentsRaw();
    const preview = argumentPreview();
    const shown = firstArgument();
    if (raw === undefined || preview === undefined || shown === undefined) return undefined;
    const fullPreview = `${argumentLabel()}: ${preview}`;
    const previewFullyShown = shown === fullPreview;
    const lines = raw.split('\n');
    if (raw.startsWith('{\n')) {
      const inner = lines.slice(1, lines.at(-1)?.trim() === '}' ? -1 : undefined);
      const rest = previewFullyShown && inner[0]?.trim() === preview ? inner.slice(1) : inner;
      const text = rest
        .map(line => line.trimEnd())
        .join('\n')
        .trim();
      return text || undefined;
    }
    if (!previewFullyShown) return `${argumentLabel()}: ${raw}`;
    if (lines.length <= 1) return undefined;
    return lines.slice(1).join('\n');
  };
  const alwaysRule = () => {
    const description = items.find(item => item.id === 'always')?.description;
    if (!description || language() === 'en') return description;
    if (trust) return 'Hỏi lại khi tệp thay đổi';
    return request.alwaysRule?.startsWith('domain:') ? description : `Cho phép: ${request.alwaysRule}`;
  };
  const compactRule = () => {
    const description = alwaysRule();
    if (!terse() || !description) return undefined;
    const preview = request.alwaysRule?.startsWith('domain:')
      ? `${tr('Allow domain', 'Cho phép tên miền')}: ${request.alwaysRule.slice(7)}`
      : description;
    return truncateText(safeText(preview), width(), 'middle');
  };
  const extraTarget = () =>
    path ? (pathLabel() === target ? '' : target) : identity || inlineCommand() ? '' : targetRows().slice(1).join('\n');
  const optionItems = createMemo<OptionItem[]>(() =>
    items.map(item => ({
      id: item.id,
      label:
        language() === 'vi'
          ? vietnamesePermissionChoice(item, request, terse())
          : permissionChoiceLabel(item, request, terse()),
      content:
        item.id === 'acceptEdits' && !terse()
          ? () => (
              <>
                {tr('Yes, and switch to ', acceptEditsCopy.prefix)}
                <Text bold>
                  {tr('accept edits (auto-approve file edits and common file commands)', acceptEditsCopy.mode)}
                </Text>
                {tr(' for this session ', acceptEditsCopy.session)}
                <Text bold>(shift+tab)</Text>
              </>
            )
          : undefined,
    })),
  );
  const frameAccent = escalation ? color('error') : outside || highRisk ? color('warning') : ui.color('rule');
  const headerStatus = () =>
    outside
      ? {
          role: (escalation ? 'error' : 'warning') as 'error' | 'warning',
          label: tr('Outside working directories', 'Ngoài thư mục làm việc'),
        }
      : highRisk && !escalation
        ? {role: 'warning' as const, label: tr('High risk', 'Rủi ro cao')}
        : undefined;
  return (
    <DialogFrame
      width={size.width}
      accent={frameAccent}
      ruleGlyph={veryShort() ? false : undefined}
      header={{
        title: language() === 'vi' ? vietnamesePermissionTitle(title) : title,
        subtitle: queueCount() > 1 ? tr(`(1 of ${queueCount()} pending)`, `(1/${queueCount()} đang chờ)`) : undefined,
        status: headerStatus(),
      }}
      subject={
        <>
          {sandbox() ? (
            <TextLine bold={escalation} color={escalation ? color('error') : muted}>
              {sandbox()!}
            </TextLine>
          ) : null}
          {identity ? (
            <>
              <TextLine wrap="truncate-middle">{`${tr('Server', 'Máy chủ')}: ${identity[1]}`}</TextLine>
              <TextLine wrap="truncate-middle">{`${tr('Tool', 'Công cụ')}: ${identity[2]}`}</TextLine>
            </>
          ) : inlineCommand() ? (
            <TextLine bold color={ui.color('command')}>
              {targetRows().join('\n')}
            </TextLine>
          ) : (
            <TextLine bold color={command ? ui.color('command') : path ? ui.color('path') : undefined}>
              {path ? pathLabel() : targetRows()[0] || tr('(empty)', '(trống)')}
            </TextLine>
          )}
          {command ? <TextLine color={ui.color('path')}>{`${cwdPrefix()}${cwdLabel()}`}</TextLine> : null}
          {justificationRows().length ? <TextLine bold>{justificationRows()[0]!}</TextLine> : null}
          {firstArgument() ? <TextLine>{firstArgument()!}</TextLine> : null}
          {trust ? (
            <TextLine bold>
              {tr('Trust only this settings content.', 'Chỉ tin cậy đúng nội dung cấu hình này.')}
            </TextLine>
          ) : null}
          {compactRule() ? <TextLine color={muted}>{compactRule()!}</TextLine> : null}
        </>
      }
      body={
        <DialogBody maxRows={Math.max(3, size.visibleRows + 1)} wheelStep={edit ? 3 : 1} active={!task.busy()}>
          {edit && request.diffPreview ? (
            <DiffView diff={request.diffPreview} width={width()} variant={createsFile(request) ? 'new' : 'update'} />
          ) : null}
          {extraTarget() ? <TextLine>{extraTarget()}</TextLine> : null}
          {command && cwdLabel() !== cwd ? <TextLine>{`${cwdPrefix()}${safeText(cwd)}`}</TextLine> : null}
          {justificationRows().length > 1 ? <TextLine>{justificationRows().slice(1).join('\n')}</TextLine> : null}
          {extraArguments() ? <TextLine>{extraArguments()!}</TextLine> : null}
          {identity ? <TextLine color={muted}>{target}</TextLine> : null}
          {request.subagent ? (
            <TextLine
              color={muted}
            >{`${tr('Subagent', 'Tác nhân phụ')}: ${request.subagent.agentType} · ${request.subagent.description}`}</TextLine>
          ) : null}
          {trust && reason && !argumentsRaw() ? <TextLine color={muted}>{reason}</TextLine> : null}
          <Show when={compactRule() !== alwaysRule() && alwaysRule()}>
            {rule => <TextLine color={muted}>{rule()}</TextLine>}
          </Show>
          {!trust && reason && justification() !== reason && reason !== argumentsRaw() ? (
            <TextLine color={muted}>{reason}</TextLine>
          ) : null}
        </DialogBody>
      }
      options={
        amending() ? (
          <>
            <TextLine color={muted}>
              {tr('Tell Cosmew what to do differently (optional)', 'Góp ý để Cosmew đổi cách làm (không bắt buộc)')}
            </TextLine>
            <TextLine wrap="truncate-end">
              {`❯ ${sliceCursorWindow(amendText(), amendCursor(), Math.max(4, width() - 2))}`}
            </TextLine>
            <ClickableFooterBar isActive={!task.busy()} wrap items={amendFooterItems()} />
          </>
        ) : (
          <OptionList
            items={optionItems()}
            cursor={cursor()}
            onCursorChange={setCursor}
            isActive={!task.busy()}
            singleLine={terse()}
            width={width()}
          />
        )
      }
      footer={
        <>
          {task.message() ? (
            <TextLine color={color('warning')} wrap="truncate-end">
              {task.message()}
            </TextLine>
          ) : null}
          {!amending() ? <ClickableFooterBar isActive={!task.busy()} wrap items={mainFooterItems()} /> : null}
          {grantCount() && !amending() && !compact() ? (
            <ClickableFooterBar isActive={!task.busy()} items={grantFooterItems()} />
          ) : null}
        </>
      }
    />
  );
}
export type PermissionRulesDialogProps = DialogProps;
const RULE_TABS = ['Rules', 'Mode & Trust', 'Blocked', 'Workspace'] as const;
type RuleTab = (typeof RULE_TABS)[number];
type RuleFilter = 'all' | PermissionRuleEffect;
const TAB_NOTE: Record<RuleTab, string> = {
  Rules: 'Allow, ask, or deny rules across local, project, and user settings.',
  'Mode & Trust': 'Session permission mode and untrusted repository settings.',
  Blocked: 'Requests denied, expired, or dismissed in this session.',
  Workspace: 'Directories Cosmew can read and write (use /add-dir to add more).',
};
const VI_TAB_NOTE: Record<RuleTab, string> = {
  Rules: 'Quản lý quy tắc cho phép, hỏi hoặc từ chối ở các mức cấu hình.',
  'Mode & Trust': 'Chế độ quyền của phiên và cấu hình kho mã chưa được tin cậy.',
  Blocked: 'Yêu cầu bị từ chối, hết hạn hoặc đã đóng trong phiên này.',
  Workspace: 'Các thư mục Cosmew có thể đọc và ghi. Dùng /add-dir để thêm thư mục.',
};
const VI_MODE_LABEL: Record<PermissionMode, string> = {
  default: 'hỏi quyền',
  acceptEdits: 'tự duyệt sửa tệp',
  plan: 'lập kế hoạch',
  bypassPermissions: 'bỏ qua hỏi quyền',
};
const VI_MODE_HINTS: Record<PermissionMode, string> = {
  default: 'Hỏi trước khi sửa tệp hoặc chạy lệnh cần phê duyệt. Các lệnh đã biết là an toàn có thể chạy tự động.',
  acceptEdits: 'Tự duyệt việc sửa tệp trong thư mục làm việc. Các lệnh vẫn theo chế độ hỏi quyền.',
  plan: 'Chỉ đọc. Có thể chạy các lệnh đã biết là an toàn. Cosmew từ chối sửa tệp, lệnh khác và truy cập mạng.',
  bypassPermissions: 'Bỏ qua các yêu cầu phê duyệt thông thường. Lệnh chạy tại thư mục bên ngoài vẫn cần phê duyệt.',
};
const VI_EFFECT: Record<PermissionRuleEffect, string> = {
  allow: 'Cho phép',
  ask: 'Hỏi',
  deny: 'Từ chối',
};
const VI_SCOPE: Record<PermissionSettingsScope, string> = {
  local: 'cục bộ',
  project: 'dự án',
  user: 'người dùng',
};
const EFFECT_BADGE: Record<PermissionRuleEffect, string> = {
  allow: 'Allow',
  ask: 'Ask',
  deny: 'Deny',
};
const FILTER_CYCLE: readonly RuleFilter[] = ['all', 'allow', 'ask', 'deny'];

export function PermissionRulesDialog(props: PermissionRulesDialogProps) {
  const client = useFutrynClient();
  const tr = useTranslateText();
  const modeLabel = (mode: PermissionMode) => tr(PERMISSION_MODE_LABELS[mode], VI_MODE_LABEL[mode]);
  const modeHint = (mode: PermissionMode) => tr(PERMISSION_MODE_HINTS[mode], VI_MODE_HINTS[mode]);
  const scopeLabel = (scope: PermissionSettingsScope) => tr(scope, VI_SCOPE[scope]);
  const effectLabel = (effect: PermissionRuleEffect) => tr(EFFECT_BADGE[effect], VI_EFFECT[effect]);
  const outcomeLabel = (status: string) => {
    if (status === 'denied') return tr(status, 'bị từ chối');
    if (status === 'expired') return tr(status, 'đã hết hạn');
    if (status === 'dismissed') return tr(status, 'đã đóng');
    return status;
  };
  const state = useClientState();
  const router = useOverlay();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const terminal = useTerminalSize();
  const {color} = useTheme();
  const [tab, setTab] = createSignal<RuleTab>('Rules');
  const [ruleFilter, setRuleFilter] = createSignal<RuleFilter>('all');
  const [highlight, setHighlight] = createSignal('add');
  const narrow = () => size.width < 64;
  const innerWidth = () => Math.max(20, size.width - 4);
  const effectiveRows = () => dialogRows() ?? terminal().rows ?? 24;
  const compactRows = () => effectiveRows() <= 16;
  const [adding, setAdding] = createSignal<'effect' | 'scope' | PermissionSettingsScope | false>(false);
  const [addingEffect, setAddingEffect] = createSignal<PermissionRuleEffect>('allow');
  const [remove, setRemove] = createSignal<{
    effect: PermissionRuleEffect;
    scope: PermissionSettingsScope;
    rule: string;
  } | null>(null);
  const canMainSplit = () => !adding() && !remove() && canSplitMasterDetail(innerWidth(), effectiveRows(), 92, 18);

  const snapshot = createMemo(() => {
    state.revision();
    return client.permissionSettings();
  });
  const permissionMode = createMemo(() => {
    state.revision();
    return client.permissionMode();
  });
  const blocked = createMemo(() => {
    state.revision();
    return client
      .listPermissions()
      .filter(request => request.status !== 'pending' && !request.status.startsWith('approved'))
      .slice(0, 30);
  });
  const statusInfo = createMemo(() => {
    state.revision();
    return client.status();
  });
  const sessionGrantCount = createMemo(() => {
    state.revision();
    return client.listToolGrants().length;
  });
  const ruleCounts = createMemo(() => {
    const counts = {allow: 0, ask: 0, deny: 0};
    for (const file of snapshot().files) {
      counts.allow += file.rules.allow.length;
      counts.ask += file.rules.ask.length;
      counts.deny += file.rules.deny.length;
    }
    return counts;
  });
  const totalRuleCount = createMemo(() => {
    const c = ruleCounts();
    return c.allow + c.ask + c.deny;
  });

  const cycleRuleFilter = () => {
    setRuleFilter(cur => FILTER_CYCLE[(FILTER_CYCLE.indexOf(cur) + 1) % FILTER_CYCLE.length]!);
  };
  const startAddFlow = () => {
    const active = ruleFilter();
    if (active === 'all') {
      setAdding('effect');
    } else {
      setAddingEffect(active);
      setAdding('scope');
    }
  };
  const selectItemById = (id: string) => {
    if (!id) return;
    void task.run(async () => {
      if (tab() === 'Rules') {
        if (id === 'add') startAddFlow();
        else {
          const [ruleEffect, scope, rule] = id.split('\0') as [PermissionRuleEffect, PermissionSettingsScope, string];
          if (rule) setRemove({effect: ruleEffect, scope, rule});
        }
      } else if (id.startsWith('mode:')) {
        await callClient(client, 'setPermissionMode', id.slice(5) as PermissionMode);
      } else if (id.startsWith('trust-')) {
        const persist = id.startsWith('trust-always:');
        await callClient(client, 'approvePendingSettings', id.slice(id.indexOf(':') + 1), persist);
      }
    });
  };

  const mainInspectorActions = createMemo<InspectorActionItem[]>(() => {
    const activeTab = tab();
    const id = highlight();
    if (activeTab === 'Rules') {
      if (id === 'add') {
        return [
          {
            id: 'new-allow',
            label: tr('Add Allow rule (run without asking)', 'Thêm quy tắc Cho phép (chạy không hỏi)'),
            tone: 'success',
            onTrigger: () => {
              setAddingEffect('allow');
              setAdding('scope');
            },
          },
          {
            id: 'new-ask',
            label: tr('Add Ask rule (always prompt)', 'Thêm quy tắc Hỏi (luôn hỏi trước)'),
            tone: 'warning',
            onTrigger: () => {
              setAddingEffect('ask');
              setAdding('scope');
            },
          },
          {
            id: 'new-deny',
            label: tr('Add Deny rule (always block)', 'Thêm quy tắc Từ chối (luôn chặn)'),
            tone: 'error',
            onTrigger: () => {
              setAddingEffect('deny');
              setAdding('scope');
            },
          },
          {
            id: 'cycle-filter',
            label: tr(
              `Filter rule type (${ruleFilter()})`,
              `Lọc loại quy tắc (${ruleFilter() === 'all' ? 'tất cả' : effectLabel(ruleFilter() as PermissionRuleEffect)})`,
            ),
            hint: 'c',
            onTrigger: cycleRuleFilter,
          },
        ];
      }
      const [ruleEffect, scope, rule] = id.split('\0') as [PermissionRuleEffect, PermissionSettingsScope, string];
      if (rule) {
        return [
          {
            id: 'remove',
            label: tr(`Remove ${ruleEffect} rule…`, `Xóa quy tắc ${effectLabel(ruleEffect)}…`),
            tone: 'error',
            hint: 'Enter',
            onTrigger: () => {
              setRemove({effect: ruleEffect, scope, rule});
            },
          },
        ];
      }
      return [];
    }
    if (activeTab === 'Mode & Trust') {
      if (id.startsWith('mode:')) {
        const mode = id.slice(5) as PermissionMode;
        return [
          {
            id: 'apply-mode',
            label:
              permissionMode() === mode
                ? tr(`${modeLabel(mode)} (active)`, `${modeLabel(mode)} (đang dùng)`)
                : tr(`Switch to ${modeLabel(mode)}`, `Chuyển sang ${modeLabel(mode)}`),
            tone: 'accent',
            hint: 'Enter',
            onTrigger: () => {
              void task.run(async () => {
                await callClient(client, 'setPermissionMode', mode);
              });
            },
          },
        ];
      }
      if (id.startsWith('trust-')) {
        const persist = id.startsWith('trust-always:');
        const path = id.slice(id.indexOf(':') + 1);
        return [
          {
            id: 'trust',
            label: persist
              ? tr('Always trust this file content', 'Luôn tin cậy nội dung tệp này')
              : tr('Trust for this session', 'Tin cậy trong phiên này'),
            tone: 'warning',
            hint: 'Enter',
            onTrigger: () => {
              void task.run(() => callClient(client, 'approvePendingSettings', path, persist));
            },
          },
        ];
      }
      return [];
    }
    return [];
  });

  const focus = useMasterDetailFocus({
    enabled: canMainSplit,
    actions: mainInspectorActions,
    isInputBusy: () => task.busy(),
  });
  const selectTab = (next: RuleTab) => {
    batch(() => {
      focus.focusMaster();
      setTab(next);
      setHighlight(
        next === 'Rules' ? 'add' : next === 'Mode & Trust' ? 'mode:default' : next === 'Workspace' ? 'ws:root' : '',
      );
    });
  };
  const turnTab = (step: 1 | -1) => {
    const next = RULE_TABS[(RULE_TABS.indexOf(tab()) + (step < 0 ? RULE_TABS.length - 1 : 1)) % RULE_TABS.length]!;
    selectTab(next);
  };
  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release') return;
        if (key.ctrl && input === 'x') {
          void task.run(async () => {
            await callClient(client, 'revokeToolGrants');
          });
          return;
        }
      },
    },
  );
  useKeybindings(
    {
      Select: {
        'select:cancel': () => {
          if (remove()) setRemove(null);
          else if (adding()) setAdding(false);
        },
      },
    },
    {isActive: () => Boolean(adding() || remove())},
  );
  useKeybindings(
    {
      Tabs: {
        'tabs:next': () => {
          turnTab(1);
        },
        'tabs:previous': () => {
          turnTab(-1);
        },
      },
    },
    {isActive: () => !adding() && !remove() && !focus.detailFocused()},
  );

  const studioTabs = createMemo<readonly StudioTabItem<RuleTab>[]>(() => {
    const snap = snapshot();
    const untrustedCount = snap.pendingTrust.length;
    return [
      {id: 'Rules', label: tr('Rules', 'Quy tắc'), count: totalRuleCount()},
      {
        id: 'Mode & Trust',
        label: tr('Mode & Trust', 'Chế độ và tin cậy'),
        compactLabel: tr('Mode', 'Chế độ'),
        count: untrustedCount > 0 ? untrustedCount : undefined,
        attention: untrustedCount > 0 || permissionMode() === 'bypassPermissions',
      },
      {id: 'Blocked', label: tr('Blocked', 'Bị chặn'), count: blocked().length},
      {
        id: 'Workspace',
        label: tr('Workspace', 'Thư mục'),
        compactLabel: tr('Dirs', 'Thư mục'),
        count: 1 + snap.additionalDirectories.length,
      },
    ];
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const snap = snapshot();
    const segments: StudioOverviewSegment[] = [
      {label: tr(`${totalRuleCount()} rules`, `${totalRuleCount()} quy tắc`), tone: 'info'},
      {
        label: `Sandbox ${snap.sandbox.enabled ? tr('on', 'bật') : tr('OFF', 'TẮT')}`,
        tone: snap.sandbox.enabled ? 'success' : 'warning',
      },
    ];
    if (snap.pendingTrust.length > 0) {
      segments.push({
        label: tr(`${snap.pendingTrust.length} untrusted`, `${snap.pendingTrust.length} chưa tin cậy`),
        tone: 'warning',
      });
    }
    return segments;
  });

  const untrustedExplanation = createMemo(() => {
    const pending = snapshot().pendingTrust;
    if (!pending.length) return '';
    const scopes = pending.map(item => scopeLabel(item.scope)).join(', ');
    return tr(
      `${pending.length} repository settings ${pending.length === 1 ? 'file' : 'files'} (${scopes}) ignored until you approve its exact SHA-256 content.`,
      `Cosmew bỏ qua ${pending.length} tệp cấu hình kho mã (${scopes}) cho đến khi bạn duyệt đúng nội dung theo mã SHA-256.`,
    );
  });

  const filterBar = createMemo(() => {
    const activeFilter = ruleFilter();
    const counts = ruleCounts();
    const fmtFilter = (value: RuleFilter, label: string) => (activeFilter === value ? `[${label}]` : label);
    return narrow()
      ? `${fmtFilter('all', tr('All', 'Tất cả'))} ${fmtFilter('allow', `${effectLabel('allow')}(${counts.allow})`)} ${fmtFilter('ask', `${effectLabel('ask')}(${counts.ask})`)} ${fmtFilter('deny', `${effectLabel('deny')}(${counts.deny})`)}`
      : `${tr('Filter', 'Bộ lọc')}: ${fmtFilter('all', tr('All', 'Tất cả'))} · ${fmtFilter('allow', `${effectLabel('allow')} (${counts.allow})`)} · ${fmtFilter('ask', `${effectLabel('ask')} (${counts.ask})`)} · ${fmtFilter('deny', `${effectLabel('deny')} (${counts.deny})`)}  ${tr('(c cycle)', '(c để đổi)')}`;
  });

  const buildItems = createMemo(() => {
    const snap = snapshot();
    const activeTab = tab();
    const isSplit = canMainSplit();
    if (activeTab === 'Mode & Trust') {
      const modes: PermissionMode[] = [
        'default',
        'acceptEdits',
        'plan',
        ...(statusInfo().bypassAvailable ? (['bypassPermissions'] as const) : []),
      ];
      return [
        ...modes.map(mode => ({
          id: `mode:${mode}`,
          label: modeLabel(mode),
          current: permissionMode() === mode,
          description: isSplit ? undefined : modeHint(mode),
          keywords: PERMISSION_MODE_HINTS[mode],
        })),
        ...snap.pendingTrust.flatMap(pending => [
          {
            id: `trust-session:${pending.path}`,
            label: tr(
              `Trust ${pending.scope} settings for this session`,
              `Tin cậy cấu hình ${scopeLabel(pending.scope)} trong phiên này`,
            ),
            description: isSplit ? undefined : pending.grants.join('; ').slice(0, 200),
            keywords: pending.grants.join('; ').slice(0, 200),
          },
          {
            id: `trust-always:${pending.path}`,
            label: tr(
              `Always trust this content of ${pending.scope} settings`,
              `Luôn tin cậy nội dung cấu hình ${scopeLabel(pending.scope)} này`,
            ),
            description: isSplit ? undefined : pending.path,
            keywords: pending.path,
          },
        ]),
      ];
    }
    if (activeTab === 'Blocked') {
      return blocked().map(request => ({
        id: request.approvalId,
        label: `${request.action} ${request.target}`.slice(0, 80),
        description: outcomeLabel(request.status),
      }));
    }
    if (activeTab === 'Workspace') {
      return [
        {id: 'ws:root', label: statusInfo().workspace, description: tr('Working directory', 'Thư mục làm việc')},
        ...snap.additionalDirectories.map(dir => ({
          id: `ws:${dir}`,
          label: dir,
          description: tr('Additional directory', 'Thư mục bổ sung'),
        })),
      ];
    }
    const activeFilter = ruleFilter();
    const visibleEffects: readonly PermissionRuleEffect[] =
      activeFilter === 'all' ? (['allow', 'ask', 'deny'] as const) : [activeFilter];
    return [
      {id: 'add', label: tr('Add a new rule…', 'Thêm quy tắc mới…')},
      ...visibleEffects.flatMap(ruleEffect =>
        snap.files.flatMap(file =>
          file.rules[ruleEffect].map(rule => ({
            id: `${ruleEffect}\0${file.scope}\0${rule}`,
            label: `[${effectLabel(ruleEffect)}] ${rule}`,
            description: `${scopeLabel(file.scope)}${file.trusted ? '' : tr(', untrusted', ', chưa tin cậy')}`,
          })),
        ),
      ),
    ];
  });

  const footerItems = createMemo<FooterActionItem[]>(() => {
    const busy = task.busy();
    if (canMainSplit() && focus.detailFocused()) {
      return [
        {id: 'action', keys: '↑/↓', label: tr('action', 'thao tác')},
        {
          id: 'apply',
          keys: 'Enter',
          label: tr('apply', 'áp dụng'),
          disabled: busy || mainInspectorActions().length === 0,
          onTrigger: () => {
            focus.invokeAction(focus.actionCursor());
          },
        },
        {
          id: 'back',
          keys: 'Alt+←/Esc',
          label: tr('back to list', 'về danh sách'),
          onTrigger: () => {
            focus.focusMaster();
          },
        },
      ];
    }
    const activeTab = tab();
    const compact = narrow();
    const navItems: FooterActionItem[] = [
      {
        id: 'tab',
        keys: 'Tab',
        label: tr('switch', 'đổi tab'),
        onTrigger: () => {
          turnTab(1);
        },
      },
      {
        id: 'close',
        keys: 'Esc',
        label: tr('close', 'đóng'),
        onTrigger: () => {
          router.close();
        },
      },
    ];
    if (activeTab === 'Rules') {
      const id = highlight();
      return [
        {
          id: 'enter',
          keys: 'Enter',
          label: id === 'add' ? tr('add rule', 'thêm quy tắc') : tr('remove rule', 'xóa quy tắc'),
          disabled: busy,
          onTrigger: () => {
            selectItemById(id);
          },
        },
        {
          id: 'filter',
          keys: 'c',
          label: compact ? tr('type', 'loại') : tr('filter type', 'lọc theo loại'),
          onTrigger: cycleRuleFilter,
        },
        {
          id: 'new',
          keys: 'n',
          label: tr('new', 'thêm'),
          disabled: busy,
          onTrigger: startAddFlow,
        },
        ...navItems,
      ];
    }
    if (activeTab === 'Mode & Trust') {
      const id = highlight();
      return [
        {
          id: 'enter',
          keys: 'Enter',
          label: compact ? tr('select', 'chọn') : tr('select mode/trust', 'chọn chế độ / tin cậy'),
          disabled: busy,
          onTrigger: () => {
            selectItemById(id);
          },
        },
        ...navItems,
      ];
    }
    return [{id: 'move', keys: '↑/↓', label: tr('move', 'di chuyển')}, ...navItems];
  });

  const pickerRows = () => {
    if (compactRows()) return Math.max(3, Math.min(size.visibleRows, 6));
    if (fullScreen()) {
      const activeTab = tab();
      const filterable = activeTab !== 'Workspace' && activeTab !== 'Mode & Trust';
      const headerChrome =
        2 +
        (1 + (!narrow() ? 1 : 0)) +
        (narrow() ? 2 : 1) +
        1 +
        (permissionMode() === 'bypassPermissions' ? 2 : 0) +
        (activeTab === 'Mode & Trust' ? (narrow() ? 1 : 2) : 0) +
        Math.min(2, snapshot().diagnostics.length) +
        (!narrow() ? 1 : 0);
      const searchChrome = filterable ? 3 : 0;
      const footerChrome = (effectiveRows() >= 18 ? 1 : 0) + (narrow() ? 2 : 1) + (task.message() ? 1 : 0);
      const computed = Math.max(4, effectiveRows() - headerChrome - searchChrome - footerChrome - 2);
      return props.visibleRows !== undefined ? Math.min(size.visibleRows, computed) : computed;
    }
    return size.visibleRows;
  };
  const muted = () => color('foregroundMuted');

  const renderInspector = (detailWidth: number) => {
    const id = highlight();
    const activeTab = tab();
    const snap = snapshot();
    const counts = ruleCounts();
    const cardWidth = Math.max(16, detailWidth - 2);
    const spacious = effectiveRows() >= 34;
    const sectionGap = spacious ? 1 : 0;
    const maxPendingGrants = effectiveRows() >= 30 ? 10 : effectiveRows() >= 22 ? 6 : 3;
    const maxModePendingGrants = effectiveRows() >= 30 ? 8 : 3;
    const renderUntrustedCard = () => (
      <Show when={snap.pendingTrust.length > 0}>
        <Box marginTop={sectionGap} flexDirection="column" minWidth={0}>
          <StudioProblemCard
            title={tr('Untrusted repository settings', 'Cấu hình kho mã chưa được tin cậy')}
            explanation={untrustedExplanation()}
            quickFixLabel={tr('open Mode & Trust', 'mở Chế độ và tin cậy')}
            onQuickFix={() => {
              selectTab('Mode & Trust');
            }}
            isActive={!adding() && !remove() && !task.busy()}
            width={cardWidth}
          />
        </Box>
      </Show>
    );
    if (activeTab === 'Rules') {
      const parts = id.split('\0');
      if (id === 'add' || parts.length < 3) {
        const overviewRows: StudioMetaRow[] = [
          {
            label: tr('Precedence', 'Thứ tự ưu tiên'),
            value: tr('Deny > Ask > Allow > Mode', 'Từ chối > Hỏi > Cho phép > Chế độ'),
          },
          {
            label: tr('Allow / Ask / Deny', 'Cho phép / Hỏi / Từ chối'),
            value: tr(
              `${counts.allow} allow · ${counts.ask} ask · ${counts.deny} deny`,
              `${counts.allow} cho phép · ${counts.ask} hỏi · ${counts.deny} từ chối`,
            ),
            tone: 'info',
          },
          {label: tr('Layers', 'Mức cấu hình'), value: tr('local > project > user', 'cục bộ > dự án > người dùng')},
        ];
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={color('accent')} wrap="truncate-end">
              {tr('Create a permission rule', 'Tạo quy tắc quyền')}
            </Text>
            <StudioSection
              title={tr('Rule overview', 'Tổng quan quy tắc')}
              width={detailWidth}
              divider
              marginTop={sectionGap}
            >
              <StudioMetaGrid width={detailWidth} rows={overviewRows} />
            </StudioSection>
            <StudioSection title={tr('Pattern syntax', 'Cú pháp mẫu')} width={detailWidth} marginTop={sectionGap}>
              <Show
                when={spacious}
                fallback={
                  <>
                    <TextLine>Bash(npm test:*) · Read(./src/**)</TextLine>
                    <TextLine>Edit(./src/**) · WebFetch(domain:x)</TextLine>
                    <TextLine>WebSearch · mcp__server__tool</TextLine>
                  </>
                }
              >
                <TextLine>
                  {tr('Bash(npm test:*) — prefix match shell commands', 'Bash(npm test:*) — khớp tiền tố lệnh shell')}
                </TextLine>
                <TextLine>
                  {tr('Read(./src/**) — read files matching glob', 'Read(./src/**) — đọc tệp khớp mẫu glob')}
                </TextLine>
                <TextLine>
                  {tr('Edit(./src/**) — edit/write files matching glob', 'Edit(./src/**) — sửa/ghi tệp khớp mẫu glob')}
                </TextLine>
                <TextLine>
                  {tr('WebFetch(domain:x) — specific web domain', 'WebFetch(domain:x) — tên miền cụ thể')}
                </TextLine>
                <TextLine>{tr('WebSearch — web search queries', 'WebSearch — truy vấn tìm kiếm trên web')}</TextLine>
                <TextLine>
                  {tr(
                    'mcp__server__tool — MCP tool or whole server',
                    'mcp__server__tool — công cụ MCP hoặc cả máy chủ',
                  )}
                </TextLine>
              </Show>
            </StudioSection>
            {renderUntrustedCard()}
            <InspectorActions
              actions={mainInspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }
      const [ruleEffect, ruleScope, rulePattern] = parts as [PermissionRuleEffect, PermissionSettingsScope, string];
      const file = snap.files.find(f => f.scope === ruleScope);
      const effectTone: StudioOverviewTone =
        ruleEffect === 'deny' ? 'error' : ruleEffect === 'ask' ? 'warning' : 'success';
      const detailRows: StudioMetaRow[] = [
        {
          label: tr('Effect', 'Hiệu lực'),
          value: safeText(effectLabel(ruleEffect) ?? ruleEffect ?? ''),
          tone: effectTone,
        },
        {label: tr('Pattern', 'Mẫu'), value: safeText(rulePattern || id || '')},
        {label: tr('Layer', 'Mức cấu hình'), value: safeText(ruleScope ? scopeLabel(ruleScope) : '')},
        {
          label: tr('Trust', 'Tin cậy'),
          value: file
            ? file.trusted
              ? tr('Trusted settings layer', 'Cấu hình được tin cậy')
              : tr('Untrusted repository layer (ignored)', 'Cấu hình trong kho mã chưa được tin cậy (bị bỏ qua)')
            : tr('Unknown', 'Chưa rõ'),
          tone: file ? (file.trusted ? 'success' : 'warning') : 'foregroundMuted',
        },
        ...(file?.path
          ? [{label: tr('File', 'Tệp'), value: truncatePath(safeText(file.path), Math.max(12, detailWidth - 12))}]
          : []),
      ];
      return (
        <Box flexDirection="column" width={detailWidth} minWidth={0}>
          <Text bold color={color(effectTone)} wrap="truncate-end">
            {tr(`[${effectLabel(ruleEffect) ?? ruleEffect}] Rule`, `Quy tắc ${effectLabel(ruleEffect) ?? ruleEffect}`)}
          </Text>
          <StudioSection
            title={tr('Rule details', 'Chi tiết quy tắc')}
            width={detailWidth}
            divider
            marginTop={sectionGap}
          >
            <StudioMetaGrid width={detailWidth} rows={detailRows} />
          </StudioSection>
          <Show when={file && !file.trusted && snap.pendingTrust.length === 0}>
            <Box marginTop={sectionGap} flexDirection="column" minWidth={0}>
              <StudioProblemCard
                title={tr(`Untrusted ${ruleScope} settings`, `Cấu hình ${scopeLabel(ruleScope)} chưa được tin cậy`)}
                explanation={tr(
                  'Repository settings layer is ignored until you explicitly approve its exact SHA-256 content.',
                  'Cosmew bỏ qua cấu hình kho mã cho đến khi bạn duyệt đúng nội dung theo mã SHA-256.',
                )}
                quickFixLabel={tr('open Mode & Trust', 'mở Chế độ và tin cậy')}
                onQuickFix={() => {
                  selectTab('Mode & Trust');
                }}
                isActive={!adding() && !remove() && !task.busy()}
                width={cardWidth}
              />
            </Box>
          </Show>
          {renderUntrustedCard()}
          <InspectorActions
            actions={mainInspectorActions()}
            focused={focus.detailFocused()}
            cursor={focus.actionCursor()}
            onInvoke={idx => focus.invokeAction(idx)}
            arrowHint={false}
          />
        </Box>
      );
    }
    if (activeTab === 'Mode & Trust') {
      const modeProtectionRows: StudioMetaRow[] = [
        {
          label: tr('Active mode', 'Chế độ hiện tại'),
          value: modeLabel(permissionMode()),
          tone: permissionMode() === 'bypassPermissions' ? 'error' : 'accent',
        },
        {
          label: 'Sandbox',
          value: snap.sandbox.enabled ? tr('Enabled', 'Bật') : tr('Disabled', 'Tắt'),
          tone: snap.sandbox.enabled ? 'success' : 'warning',
        },
        {
          label: tr('Auto-allow Bash', 'Tự cho phép Bash'),
          value: snap.sandbox.autoAllowBashIfSandboxed ? tr('Enabled', 'Bật') : tr('Disabled', 'Tắt'),
          tone: snap.sandbox.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
        },
        {
          label: tr('Allowed domains', 'Tên miền được phép'),
          value: String(snap.sandbox.allowedDomains.length),
          tone: 'info',
        },
        {
          label: tr('Session grants', 'Quyền trong phiên'),
          value: tr(
            `${sessionGrantCount()} active (Ctrl+X revoke)`,
            `${sessionGrantCount()} đang dùng (Ctrl+X để thu hồi)`,
          ),
          tone: sessionGrantCount() > 0 ? 'info' : 'foregroundMuted',
        },
      ];
      if (id.startsWith('mode:')) {
        const mode = id.slice(5) as PermissionMode;
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={color('accent')} wrap="truncate-end">
              {modeLabel(mode)}
            </Text>
            <StudioSection
              title={tr('Mode & protection', 'Chế độ và bảo vệ')}
              width={detailWidth}
              divider
              marginTop={sectionGap}
            >
              <StudioMetaGrid width={detailWidth} rows={modeProtectionRows} />
            </StudioSection>
            <StudioSection title={tr('Selected mode', 'Chế độ đã chọn')} width={detailWidth} marginTop={sectionGap}>
              <For each={wrapText(modeHint(mode), cardWidth)}>{line => <TextLine>{line}</TextLine>}</For>
            </StudioSection>
            <Show when={snap.pendingTrust.length > 0}>
              <StudioSection
                title={tr('Pending repository trust', 'Cấu hình đang chờ phê duyệt')}
                width={detailWidth}
                marginTop={sectionGap}
                tone="warning"
              >
                <For each={snap.pendingTrust.slice(0, effectiveRows() >= 30 ? 4 : 2)}>
                  {p => (
                    <>
                      <TextLine color={muted()}>{`${scopeLabel(p.scope)}: ${safeText(p.path)}`}</TextLine>
                      <For each={p.grants.slice(0, maxModePendingGrants)}>
                        {g => <TextLine>{`  • ${safeText(g)}`}</TextLine>}
                      </For>
                      <Show when={p.grants.length > maxModePendingGrants}>
                        <TextLine color={muted()}>
                          {tr(
                            `  … +${p.grants.length - maxModePendingGrants} more grants`,
                            `  … còn ${p.grants.length - maxModePendingGrants} quyền`,
                          )}
                        </TextLine>
                      </Show>
                    </>
                  )}
                </For>
              </StudioSection>
            </Show>
            <InspectorActions
              actions={mainInspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }
      const pendingItem = snap.pendingTrust.find(p => id.endsWith(`:${p.path}`));
      if (pendingItem) {
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <StudioProblemCard
              title={tr(
                `Untrusted ${pendingItem.scope} settings (SHA-256)`,
                `Cấu hình ${scopeLabel(pendingItem.scope)} chưa được tin cậy (SHA-256)`,
              )}
              explanation={tr(
                'Settings inside this repository are ignored until you explicitly approve this exact SHA-256 content.',
                'Cosmew bỏ qua cấu hình trong kho mã này cho đến khi bạn duyệt đúng nội dung theo mã SHA-256.',
              )}
              width={cardWidth}
            />
            <TextLine color={muted()}>{safeText(pendingItem.path)}</TextLine>
            <StudioSection
              title={tr('Mode & protection', 'Chế độ và bảo vệ')}
              width={detailWidth}
              divider
              marginTop={sectionGap}
            >
              <StudioMetaGrid width={detailWidth} rows={modeProtectionRows} />
            </StudioSection>
            <StudioSection
              title={tr('Pending repository trust', 'Cấu hình đang chờ phê duyệt')}
              width={detailWidth}
              marginTop={sectionGap}
              tone="warning"
            >
              <TextLine color={color('warning')}>
                {tr('What this file would grant if trusted:', 'Quyền tệp sẽ cấp nếu được tin cậy:')}
              </TextLine>
              <For each={pendingItem.grants.slice(0, maxPendingGrants)}>
                {grant => <TextLine>{`  • ${safeText(grant)}`}</TextLine>}
              </For>
              <Show when={pendingItem.grants.length > maxPendingGrants}>
                <TextLine color={muted()}>
                  {tr(
                    `  … +${pendingItem.grants.length - maxPendingGrants} more grants`,
                    `  … còn ${pendingItem.grants.length - maxPendingGrants} quyền`,
                  )}
                </TextLine>
              </Show>
            </StudioSection>
            <InspectorActions
              actions={mainInspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }
    }
    if (activeTab === 'Blocked') {
      const req = blocked().find(b => b.approvalId === id);
      return (
        <Box flexDirection="column" width={detailWidth} minWidth={0}>
          <StudioSection
            title={tr('Blocked request details', 'Chi tiết yêu cầu bị chặn')}
            width={detailWidth}
            divider
            tone="accent"
          >
            <Show
              when={req}
              fallback={
                <Box marginTop={1} minWidth={0}>
                  <TextLine color={muted()}>
                    {tr(
                      'No denied, dismissed, or expired tool requests in this session.',
                      'Phiên này chưa có yêu cầu công cụ bị từ chối, đóng hoặc hết hạn.',
                    )}
                  </TextLine>
                </Box>
              }
            >
              {r => (
                <StudioMetaGrid
                  width={detailWidth}
                  marginTop={1}
                  rows={[
                    {label: tr('Action', 'Thao tác'), value: safeText(r().action)},
                    {label: tr('Target', 'Đích'), value: safeText(r().target)},
                    {
                      label: tr('Outcome', 'Kết quả'),
                      value: safeText(outcomeLabel(r().status)),
                      tone: r().status === 'denied' ? 'error' : 'warning',
                    },
                    ...(r().reason ? [{label: tr('Reason', 'Lý do'), value: safeText(r().reason)}] : []),
                  ]}
                />
              )}
            </Show>
          </StudioSection>
        </Box>
      );
    }
    const dirValue = id.replace(/^ws:/, '') === 'root' || !id ? statusInfo().workspace : id.replace(/^ws:/, '');
    const dirScope =
      id === 'ws:root' || !id
        ? tr('Working directory (project root)', 'Thư mục làm việc (gốc dự án)')
        : tr('Additional trusted directory', 'Thư mục bổ sung đã tin cậy');
    return (
      <Box flexDirection="column" width={detailWidth} minWidth={0}>
        <StudioSection
          title={tr('Working directories & hard guards', 'Thư mục làm việc và bảo vệ bắt buộc')}
          width={detailWidth}
          divider
          tone="accent"
        >
          <StudioMetaGrid
            width={detailWidth}
            marginTop={1}
            rows={[
              {label: tr('Directory', 'Thư mục'), value: safeText(dirValue)},
              {label: tr('Scope', 'Phạm vi'), value: dirScope, tone: 'info'},
              {
                label: tr('Hard guards', 'Bảo vệ bắt buộc'),
                value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain',
                tone: 'warning',
              },
            ]}
          />
        </StudioSection>
        <StudioSection title={tr('Access boundary', 'Phạm vi truy cập')} width={detailWidth} marginTop={1}>
          <For
            each={wrapText(
              tr(
                'Read/Edit/Write/LSP tools allow files in these directories. Paths outside ask permission per operation.',
                'Các công cụ Read/Edit/Write/LSP dùng được trong các thư mục này. Cosmew hỏi quyền cho từng thao tác với đường dẫn bên ngoài.',
              ),
              cardWidth,
            )}
          >
            {line => <TextLine color={muted()}>{line}</TextLine>}
          </For>
          <For
            each={wrapText(
              tr(
                '.git, .cosmew, ~/.ssh, ~/.aws, keychain, and secret credential paths always remain protected.',
                '.git, .cosmew, ~/.ssh, ~/.aws, keychain và đường dẫn chứa thông tin xác thực luôn được bảo vệ.',
              ),
              cardWidth,
            )}
          >
            {line => <TextLine color={muted()}>{line}</TextLine>}
          </For>
        </StudioSection>
      </Box>
    );
  };

  return (
    <Switch
      fallback={
        <ListDetailStudio
          width={size.width}
          chromeWidth={innerWidth()}
          title={tr('Permissions', 'Quyền')}
          onClose={() => router.close()}
          message={task.message()}
          footer={footerItems()}
          footerActive={!adding() && !remove() && !task.busy()}
          tabs={{
            items: studioTabs(),
            selected: tab(),
            onSelect: selectTab,
            isActive: !adding() && !remove() && !focus.detailFocused(),
            showHint: !narrow() && !compactRows(),
            hint: tr('Tab/Shift+Tab/←/→ switch · Click any tab', 'Tab/Shift+Tab/←/→ để đổi tab · Có thể bấm vào tab'),
          }}
          overview={{total: `${tr('Mode', 'Chế độ')}: ${modeLabel(permissionMode())}`, segments: overviewSegments()}}
          intro={
            <>
              <Show when={tab() === 'Rules'} fallback={<TextLine>{tr(TAB_NOTE[tab()], VI_TAB_NOTE[tab()])}</TextLine>}>
                <TextLine color={muted()}>{filterBar()}</TextLine>
              </Show>
              <Show when={permissionMode() === 'bypassPermissions'}>
                <TextLine color={color('error')}>
                  {tr(
                    BYPASS_PERMISSIONS_WARNING,
                    'CẢNH BÁO: Chế độ bỏ qua hỏi quyền tự duyệt thao tác sửa tệp, câu lệnh và truy cập mạng thông thường qua sandbox. Lệnh chạy tại thư mục bên ngoài vẫn cần phê duyệt. Sandbox (nếu bật), quy tắc từ chối và nhật ký kiểm toán vẫn có hiệu lực. Chỉ dùng trong môi trường có thể bỏ đi.',
                  )}
                </TextLine>
              </Show>
              <Show when={tab() === 'Mode & Trust'}>
                <Show
                  when={!narrow()}
                  fallback={
                    <TextLine color={muted()}>
                      {tr(
                        `Sandbox ${snapshot().sandbox.enabled ? 'on' : 'OFF'} · session grants ${sessionGrantCount()}`,
                        `Sandbox ${snapshot().sandbox.enabled ? 'bật' : 'TẮT'} · ${sessionGrantCount()} quyền trong phiên`,
                      )}
                    </TextLine>
                  }
                >
                  <>
                    <TextLine color={muted()}>
                      {tr(
                        `Sandbox: ${snapshot().sandbox.enabled ? 'on' : 'OFF'} · Auto-allow sandboxed Bash: ${snapshot().sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · Allowed domains: ${snapshot().sandbox.allowedDomains.length}`,
                        `Sandbox: ${snapshot().sandbox.enabled ? 'bật' : 'TẮT'} · Tự cho phép Bash trong sandbox: ${snapshot().sandbox.autoAllowBashIfSandboxed ? 'bật' : 'tắt'} · Số tên miền được phép: ${snapshot().sandbox.allowedDomains.length}`,
                      )}
                    </TextLine>
                    <TextLine color={muted()}>
                      {tr(
                        `Active grants: session grants ${sessionGrantCount()} · Ctrl+X revoke`,
                        `${sessionGrantCount()} quyền đang dùng trong phiên · Ctrl+X để thu hồi`,
                      )}
                    </TextLine>
                  </>
                </Show>
              </Show>
              <For each={snapshot().diagnostics.slice(0, 2)}>{line => <TextLine color={muted()}>{line}</TextLine>}</For>
              <Show when={!narrow() && !compactRows()}>
                <Box height={1} />
              </Show>
            </>
          }
        >
          <MasterDetailPane
            width={innerWidth()}
            rows={effectiveRows()}
            minSplitWidth={92}
            masterRatio={0.52}
            masterMin={48}
            arrowFocus={false}
            focus={focus}
            actions={mainInspectorActions()}
            master={(_masterWidth, isSplit) => (
              <Show when={tab()} keyed>
                {activeTab => (
                  <ListPicker
                    items={buildItems()}
                    isActive={!adding() && !remove() && (!isSplit || !focus.detailFocused())}
                    empty={
                      activeTab === 'Blocked'
                        ? tr('No blocked requests in this session.', 'Phiên này chưa có yêu cầu bị chặn.')
                        : activeTab === 'Rules'
                          ? tr('No rules', 'Chưa có quy tắc')
                          : undefined
                    }
                    onHighlight={item => setHighlight(item.id)}
                    visibleRows={pickerRows()}
                    placeholder={tr('Search…', 'Tìm kiếm…')}
                    filterable={activeTab !== 'Workspace' && activeTab !== 'Mode & Trust'}
                    hint={false}
                    onTextKey={(key, query) => {
                      if (activeTab === 'Rules' && !query && key.toLowerCase() === 'c') {
                        cycleRuleFilter();
                        return true;
                      }
                      if (activeTab === 'Rules' && !query && key.toLowerCase() === 'n') {
                        startAddFlow();
                        return true;
                      }
                      return false;
                    }}
                    onSelect={item => selectItemById(item.id)}
                  />
                )}
              </Show>
            )}
            detail={renderInspector}
          />
        </ListDetailStudio>
      }
    >
      <Match when={adding() === 'effect'}>
        <PickerDialog
          title={tr('Add rule: choose rule type', 'Thêm quy tắc: chọn loại')}
          {...size}
          message={task.message()}
          filterable={false}
          items={[
            {
              id: 'allow',
              label: effectLabel('allow'),
              description: tr('Run matching tools without asking', 'Chạy công cụ khớp quy tắc và bỏ qua bước hỏi'),
            },
            {
              id: 'ask',
              label: effectLabel('ask'),
              description: tr('Always prompt before running', 'Luôn hỏi trước khi chạy'),
            },
            {
              id: 'deny',
              label: effectLabel('deny'),
              description: tr('Always block matching tools', 'Luôn chặn công cụ khớp quy tắc'),
            },
          ]}
          onSelect={item => {
            setAddingEffect(item.id as PermissionRuleEffect);
            setAdding('scope');
          }}
        >
          <BreadcrumbBar
            backLabel={tr('Permissions', 'Quyền')}
            current={tr('Add rule', 'Thêm quy tắc')}
            onBack={() => setAdding(false)}
            compact={narrow()}
            isActive={!task.busy()}
          />
        </PickerDialog>
      </Match>
      <Match when={adding() === 'scope'}>
        <PickerDialog
          title={tr(
            `Add ${addingEffect()} rule: which settings file?`,
            `Thêm quy tắc ${effectLabel(addingEffect())}: chọn tệp cấu hình`,
          )}
          {...size}
          message={task.message()}
          filterable={false}
          items={(['local', 'project', 'user'] as const).map(scope => ({
            id: scope,
            label: scopeLabel(scope),
            description:
              scope === 'local'
                ? tr(
                    '.cosmew/settings.local.json (this project, not shared)',
                    '.cosmew/settings.local.json (riêng cho bạn trong dự án này)',
                  )
                : scope === 'project'
                  ? tr(
                      '.cosmew/settings.json (this project, shared with the repository)',
                      '.cosmew/settings.json (dùng chung trong kho mã này)',
                    )
                  : tr('~/.cosmew/settings.json (all projects)', '~/.cosmew/settings.json (tất cả dự án)'),
          }))}
          onSelect={item => setAdding(item.id as PermissionSettingsScope)}
        >
          <BreadcrumbBar
            backLabel={tr('Permissions', 'Quyền')}
            current={tr(`Add ${addingEffect()} rule`, `Thêm quy tắc ${effectLabel(addingEffect())}`)}
            onBack={() => setAdding(false)}
            compact={narrow()}
            isActive={!task.busy()}
          />
        </PickerDialog>
      </Match>
      <Match when={adding() && adding() !== 'scope' && adding() !== 'effect'}>
        <Dialog
          title={tr(
            `Add ${addingEffect()} rule (${adding()})`,
            `Thêm quy tắc ${effectLabel(addingEffect())} (${scopeLabel(adding() as PermissionSettingsScope)})`,
          )}
          {...size}
          message={task.message()}
        >
          <BreadcrumbBar
            backLabel={tr('Permissions', 'Quyền')}
            current={tr(
              `Add ${addingEffect()} rule (${adding()})`,
              `Thêm quy tắc ${effectLabel(addingEffect())} (${scopeLabel(adding() as PermissionSettingsScope)})`,
            )}
            onBack={() => setAdding(false)}
            compact={narrow()}
            isActive={!task.busy()}
          />
          <TextEntry
            multiline
            label={tr('Rule pattern', 'Mẫu quy tắc')}
            placeholder="Bash(npm test:*)"
            examples={tr(
              'Examples: Bash(cmd:*) · Read(glob) · Edit(glob) · WebFetch(domain:x) · Tool(name)',
              'Ví dụ: Bash(cmd:*) · Read(glob) · Edit(glob) · WebFetch(domain:x) · Tool(name)',
            )}
            onCancel={() => setAdding(false)}
            onSubmit={rule =>
              void task.run(async () => {
                await callClient(
                  client,
                  'addPermissionRule',
                  addingEffect(),
                  rule,
                  adding() as PermissionSettingsScope,
                );
                setAdding(false);
              })
            }
          />
        </Dialog>
      </Match>
      <Match when={remove()}>
        {pendingRemove => (
          <PickerDialog
            title={tr(`Remove ${pendingRemove().effect} rule`, `Xóa quy tắc ${effectLabel(pendingRemove().effect)}`)}
            {...size}
            filterable={false}
            items={[
              {id: 'cancel', label: tr('Keep rule', 'Giữ quy tắc')},
              {
                id: 'remove',
                label: tr(
                  `Remove ${pendingRemove().rule} (${pendingRemove().scope})`,
                  `Xóa ${pendingRemove().rule} (${scopeLabel(pendingRemove().scope)})`,
                ),
              },
            ]}
            onSelect={item =>
              void task.run(async () => {
                if (item.id === 'remove')
                  await callClient(
                    client,
                    'removePermissionRule',
                    pendingRemove().effect,
                    pendingRemove().rule,
                    pendingRemove().scope,
                  );
                setRemove(null);
              })
            }
            message={task.message()}
          >
            <BreadcrumbBar
              backLabel={tr('Permissions', 'Quyền')}
              current={tr(
                `Remove ${pendingRemove().effect} rule`,
                `Xóa quy tắc ${effectLabel(pendingRemove().effect)}`,
              )}
              onBack={() => setRemove(null)}
              compact={narrow()}
              isActive={!task.busy()}
            />
          </PickerDialog>
        )}
      </Match>
    </Switch>
  );
}
