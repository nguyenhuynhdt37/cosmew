/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {PanelTabs} from '../../ui/panel-tabs';
import {Show, createMemo, createSignal, onCleanup} from 'solid-js';
import {Box, Text} from '../../ui';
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
import {useTerminalSize} from '../../contexts/terminal-size';
import {useOverlay} from '../../contexts/overlay';
import {
  DialogBody,
  DialogFrame,
  DiffView,
  KeyHint,
  ListPicker,
  Panel,
  TextLine,
  safeText,
  truncatePath,
  truncateText,
  useDialogRows,
  useUiTheme,
  wrapText,
} from '../../ui';
import {applyCursorEditKey, insertAtCursor, sliceCursorWindow, useInlinePaste} from '../question/text-cursor';
import {Dialog, PickerDialog, TextEntry, useDialogSize, useDialogTask, usePicker, type DialogProps} from '../picker';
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
  const pending = createMemo(() => {
    state.revision();
    return client.listPendingPermissions();
  });
  const request = createMemo(() => pending().find(r => !props.approvalId || r.approvalId === props.approvalId));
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
  useKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (key.eventType === 'release' || task.busy()) return;
        if (key.ctrl && input === 'x') {
          void task.run(async () => {
            await callClient(client, 'revokeToolGrants');
          });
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
  const justification = escalation
    ? safeText(
        request.review?.justification ??
          reason.split(" Model's reason: ")[1] ??
          (request.commandSandbox === 'excluded'
            ? 'sandbox.excludedCommands'
            : reason.startsWith('WITHOUT THE SANDBOX:')
              ? 'The model gave no reason.'
              : reason),
      )
    : undefined;
  const sandbox = () =>
    escalation
      ? 'NO SANDBOX · Full user permissions'
      : request.commandSandbox === 'disabled'
        ? 'Sandbox off · /sandbox to enable'
        : request.commandSandbox === 'sandboxed'
          ? 'Sandbox on'
          : undefined;
  const identity = kind === 'mcp.call' ? /^mcp__(.+?)__(.+)$/.exec(target) : null;
  const targetRows = createMemo(() => wrapText(target, width()).map(line => line.trimEnd()));
  const inlineCommand = () =>
    command && !veryShort() && targetRows().length > 1 && targetRows().length <= (compact() ? 2 : 5);
  const pathLabel = () => truncatePath(target.replace(/\n/g, ' '), width());
  const cwdLabel = () => truncatePath(safeText(cwd).replace(/\n/g, ' '), width() - 5);
  const justificationRows = createMemo(() =>
    justification === undefined || (veryShort() && justification === 'NO SANDBOX')
      ? []
      : wrapText(`Reason: ${justification}`, width()).map(line => line.trimEnd()),
  );
  const argumentsRaw = () => (request.review?.arguments === undefined ? undefined : safeText(request.review.arguments));
  const argumentLabel = trust ? 'Grants' : kind === 'network.search' ? 'Query' : 'Arguments';
  const argumentPreview = () => {
    const raw = argumentsRaw();
    if (raw === undefined) return undefined;
    const lines = raw.split('\n');
    return raw.startsWith('{\n') ? lines[1]?.trim() || raw : lines[0]!;
  };
  const firstArgument = () => {
    const preview = argumentPreview();
    if (preview === undefined) return undefined;
    return truncateText(`${argumentLabel}: ${preview}`, width());
  };
  const extraArguments = () => {
    const raw = argumentsRaw();
    const preview = argumentPreview();
    const shown = firstArgument();
    if (raw === undefined || preview === undefined || shown === undefined) return undefined;
    const fullPreview = `${argumentLabel}: ${preview}`;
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
    if (!previewFullyShown) return `${argumentLabel}: ${raw}`;
    if (lines.length <= 1) return undefined;
    return lines.slice(1).join('\n');
  };
  const alwaysRule = items.find(item => item.id === 'always')?.description;
  const compactRule = () =>
    !terse() || !alwaysRule
      ? undefined
      : request.alwaysRule?.startsWith('domain:')
        ? truncateText(`Allow domain: ${request.alwaysRule.slice(7)}`, width(), 'middle')
        : truncateText(safeText(alwaysRule), width(), 'middle');
  const extraTarget = () =>
    path ? (pathLabel() === target ? '' : target) : identity || inlineCommand() ? '' : targetRows().slice(1).join('\n');
  const optionItems = createMemo<OptionItem[]>(() =>
    items.map(item => ({
      id: item.id,
      label: permissionChoiceLabel(item, request, terse()),
      content:
        item.id === 'acceptEdits' && !terse()
          ? () => (
              <>
                {'Yes, and switch to '}
                <Text bold>accept edits (auto-approve file edits and common file commands)</Text>
                {' for this session '}
                <Text bold>(shift+tab)</Text>
              </>
            )
          : undefined,
    })),
  );
  const frameAccent = escalation ? color('error') : outside || highRisk ? color('warning') : ui.color('rule');
  const headerStatus = () =>
    outside
      ? {role: (escalation ? 'error' : 'warning') as 'error' | 'warning', label: 'Outside working directories'}
      : highRisk && !escalation
        ? {role: 'warning' as const, label: 'High risk'}
        : undefined;
  return (
    <DialogFrame
      width={size.width}
      accent={frameAccent}
      ruleGlyph={veryShort() ? false : undefined}
      header={{
        title,
        subtitle: queueCount() > 1 ? `(1 of ${queueCount()} pending)` : undefined,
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
              <TextLine wrap="truncate-middle">{`Server: ${identity[1]}`}</TextLine>
              <TextLine wrap="truncate-middle">{`Tool: ${identity[2]}`}</TextLine>
            </>
          ) : inlineCommand() ? (
            <TextLine bold color={ui.color('command')}>
              {targetRows().join('\n')}
            </TextLine>
          ) : (
            <TextLine bold color={command ? ui.color('command') : path ? ui.color('path') : undefined}>
              {path ? pathLabel() : targetRows()[0] || '(empty)'}
            </TextLine>
          )}
          {command ? <TextLine color={ui.color('path')}>{`Cwd: ${cwdLabel()}`}</TextLine> : null}
          {justificationRows().length ? <TextLine bold>{justificationRows()[0]!}</TextLine> : null}
          {firstArgument() ? <TextLine>{firstArgument()!}</TextLine> : null}
          {trust ? <TextLine bold>Trust only this settings content.</TextLine> : null}
          {compactRule() ? <TextLine color={muted}>{compactRule()!}</TextLine> : null}
        </>
      }
      body={
        <DialogBody maxRows={Math.max(3, size.visibleRows + 1)} wheelStep={edit ? 3 : 1} active={!task.busy()}>
          {edit && request.diffPreview ? (
            <DiffView diff={request.diffPreview} width={width()} variant={createsFile(request) ? 'new' : 'update'} />
          ) : null}
          {extraTarget() ? <TextLine>{extraTarget()}</TextLine> : null}
          {command && cwdLabel() !== cwd ? <TextLine>{`Cwd: ${safeText(cwd)}`}</TextLine> : null}
          {justificationRows().length > 1 ? <TextLine>{justificationRows().slice(1).join('\n')}</TextLine> : null}
          {extraArguments() ? <TextLine>{extraArguments()!}</TextLine> : null}
          {identity ? <TextLine color={muted}>{target}</TextLine> : null}
          {request.subagent ? (
            <TextLine
              color={muted}
            >{`Subagent: ${request.subagent.agentType} · ${request.subagent.description}`}</TextLine>
          ) : null}
          {trust && reason && !argumentsRaw() ? <TextLine color={muted}>{reason}</TextLine> : null}
          {alwaysRule && compactRule() !== alwaysRule ? <TextLine color={muted}>{alwaysRule}</TextLine> : null}
          {!trust && reason && justification !== reason && reason !== argumentsRaw() ? (
            <TextLine color={muted}>{reason}</TextLine>
          ) : null}
        </DialogBody>
      }
      options={
        amending() ? (
          <>
            <TextLine color={muted}>Tell Cosmew what to do differently (optional)</TextLine>
            <TextLine wrap="truncate-end">
              {`❯ ${sliceCursorWindow(amendText(), amendCursor(), Math.max(4, width() - 2))}`}
            </TextLine>
            <KeyHint keys="Enter" label="submit · Esc back" essential />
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
          {!amending() ? (
            <KeyHint keys="Esc" label={canAmend ? 'to cancel · Tab to amend' : 'to cancel'} essential />
          ) : null}
          {client.listToolGrants().length && !amending() && !compact() ? (
            <KeyHint keys="Ctrl+X" label="revoke grants" />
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
const EFFECT_BADGE: Record<PermissionRuleEffect, string> = {
  allow: 'Allow',
  ask: 'Ask',
  deny: 'Deny',
};
const FILTER_CYCLE: readonly RuleFilter[] = ['all', 'allow', 'ask', 'deny'];

export function PermissionRulesDialog(props: PermissionRulesDialogProps) {
  const client = useFutrynClient();
  const state = useClientState();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const dialogRows = useDialogRows();
  const {color} = useTheme();
  const [tab, setTab] = createSignal<RuleTab>('Rules');
  const [ruleFilter, setRuleFilter] = createSignal<RuleFilter>('all');
  const [highlight, setHighlight] = createSignal('add');
  const narrow = () => size.width < 64;
  const compactRows = () => (dialogRows() ?? 24) <= 16;
  const [adding, setAdding] = createSignal<'effect' | 'scope' | PermissionSettingsScope | false>(false);
  const [addingEffect, setAddingEffect] = createSignal<PermissionRuleEffect>('allow');
  const [remove, setRemove] = createSignal<{
    effect: PermissionRuleEffect;
    scope: PermissionSettingsScope;
    rule: string;
  } | null>(null);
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
  const turnTab = (step: 1 | -1) =>
    void setTab(t => RULE_TABS[(RULE_TABS.indexOf(t) + (step < 0 ? RULE_TABS.length - 1 : 1)) % RULE_TABS.length]!);
  useKeybindings(
    {Tabs: {'tabs:next': () => turnTab(1), 'tabs:previous': () => turnTab(-1)}},
    {isActive: () => !adding() && !remove()},
  );
  const render = () => {
    state.revision();
    const snapshot = client.permissionSettings();
    const startAddFlow = () => {
      const active = ruleFilter();
      if (active === 'all') {
        setAdding('effect');
      } else {
        setAddingEffect(active);
        setAdding('scope');
      }
    };
    if (adding() === 'effect')
      return (
        <PickerDialog
          title="Add rule: choose rule type"
          {...size}
          message={task.message()}
          filterable={false}
          items={[
            {id: 'allow', label: 'Allow', description: 'Run matching tools without asking'},
            {id: 'ask', label: 'Ask', description: 'Always prompt before running'},
            {id: 'deny', label: 'Deny', description: 'Always block matching tools'},
          ]}
          onSelect={item => {
            setAddingEffect(item.id as PermissionRuleEffect);
            setAdding('scope');
          }}
        />
      );
    if (adding() === 'scope')
      return (
        <PickerDialog
          title={`Add ${addingEffect()} rule: which settings file?`}
          {...size}
          message={task.message()}
          filterable={false}
          items={(['local', 'project', 'user'] as const).map(scope => ({
            id: scope,
            label: scope,
            description:
              scope === 'local'
                ? '.cosmew/settings.local.json (this project, not shared)'
                : scope === 'project'
                  ? '.cosmew/settings.json (this project, shared with the repository)'
                  : '~/.cosmew/settings.json (all projects)',
          }))}
          onSelect={item => setAdding(item.id as PermissionSettingsScope)}
        />
      );
    if (adding() && adding() !== 'scope' && adding() !== 'effect')
      return (
        <Dialog title={`Add ${addingEffect()} rule (${adding()})`} {...size} message={task.message()}>
          <TextEntry
            multiline
            label="Rule pattern"
            placeholder="Bash(npm test:*)"
            examples="Examples: Bash(cmd:*) · Read(glob) · Edit(glob) · WebFetch(domain:x) · Tool(name)"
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
      );
    if (remove())
      return (
        <PickerDialog
          title={`Remove ${remove()!.effect} rule`}
          {...size}
          filterable={false}
          items={[
            {id: 'cancel', label: 'Keep rule'},
            {id: 'remove', label: `Remove ${remove()!.rule} (${remove()!.scope})`},
          ]}
          onSelect={item =>
            void task.run(async () => {
              if (item.id === 'remove')
                await callClient(client, 'removePermissionRule', remove()!.effect, remove()!.rule, remove()!.scope);
              setRemove(null);
            })
          }
          message={task.message()}
        />
      );
    const modes: PermissionMode[] = [
      'default',
      'acceptEdits',
      'plan',
      ...(client.status().bypassAvailable ? (['bypassPermissions'] as const) : []),
    ];
    const blocked = client
      .listPermissions()
      .filter(request => request.status !== 'pending' && !request.status.startsWith('approved'))
      .slice(0, 30);
    const counts = {allow: 0, ask: 0, deny: 0};
    for (const file of snapshot.files) {
      counts.allow += file.rules.allow.length;
      counts.ask += file.rules.ask.length;
      counts.deny += file.rules.deny.length;
    }
    const activeFilter = ruleFilter();
    const visibleEffects: readonly PermissionRuleEffect[] =
      activeFilter === 'all' ? (['allow', 'ask', 'deny'] as const) : [activeFilter];
    const items =
      tab() === 'Mode & Trust'
        ? [
            ...modes.map(mode => ({
              id: `mode:${mode}`,
              label: PERMISSION_MODE_LABELS[mode],
              current: client.permissionMode() === mode,
              description: PERMISSION_MODE_HINTS[mode],
            })),
            ...snapshot.pendingTrust.flatMap(pending => [
              {
                id: `trust-session:${pending.path}`,
                label: `Trust ${pending.scope} settings for this session`,
                description: pending.grants.join('; ').slice(0, 200),
              },
              {
                id: `trust-always:${pending.path}`,
                label: `Always trust this content of ${pending.scope} settings`,
                description: pending.path,
              },
            ]),
          ]
        : tab() === 'Blocked'
          ? blocked.map(request => ({
              id: request.approvalId,
              label: `${request.action} ${request.target}`.slice(0, 80),
              description: request.status,
            }))
          : tab() === 'Workspace'
            ? [
                {id: 'ws:root', label: client.status().workspace, description: 'Working directory'},
                ...snapshot.additionalDirectories.map(dir => ({
                  id: `ws:${dir}`,
                  label: dir,
                  description: 'Additional directory',
                })),
              ]
            : [
                {id: 'add', label: 'Add a new rule…'},
                ...visibleEffects.flatMap(ruleEffect =>
                  snapshot.files.flatMap(file =>
                    file.rules[ruleEffect].map(rule => ({
                      id: `${ruleEffect}\0${file.scope}\0${rule}`,
                      label: `[${EFFECT_BADGE[ruleEffect]}] ${rule}`,
                      description: `${file.scope}${file.trusted ? '' : ', untrusted'}`,
                    })),
                  ),
                ),
              ];
    const muted = color('foregroundMuted');
    const fmtFilter = (value: RuleFilter, label: string) => (activeFilter === value ? `[${label}]` : label);
    const filterBar = narrow()
      ? `${fmtFilter('all', 'All')} ${fmtFilter('allow', `Allow(${counts.allow})`)} ${fmtFilter('ask', `Ask(${counts.ask})`)} ${fmtFilter('deny', `Deny(${counts.deny})`)}`
      : `Filter: ${fmtFilter('all', 'All')} · ${fmtFilter('allow', `Allow (${counts.allow})`)} · ${fmtFilter('ask', `Ask (${counts.ask})`)} · ${fmtFilter('deny', `Deny (${counts.deny})`)}  (c cycle)`;
    const pickerRows = compactRows() ? Math.max(3, Math.min(size.visibleRows, 6)) : size.visibleRows;
    return (
      <Panel width={size.width} title="Permissions">
        <PanelTabs
          compact={narrow()}
          labels={narrow() ? {'Mode & Trust': 'Mode', Workspace: 'Dirs'} : undefined}
          tabs={RULE_TABS}
          selected={tab()}
          onSelect={value => setTab(value as RuleTab)}
          isActive={!adding() && !remove()}
        />
        {!narrow() ? <Box height={1} /> : null}
        {tab() === 'Rules' ? <TextLine color={muted}>{filterBar}</TextLine> : <TextLine>{TAB_NOTE[tab()]}</TextLine>}
        {client.permissionMode() === 'bypassPermissions' ? (
          <TextLine color={color('error')}>{BYPASS_PERMISSIONS_WARNING}</TextLine>
        ) : null}
        {tab() === 'Mode & Trust' ? (
          narrow() ? (
            <TextLine
              color={muted}
            >{`Sandbox ${snapshot.sandbox.enabled ? 'on' : 'OFF'} · session grants ${client.listToolGrants().length}`}</TextLine>
          ) : (
            <>
              <TextLine
                color={muted}
              >{`Sandbox: ${snapshot.sandbox.enabled ? 'on' : 'OFF'} · Auto-allow sandboxed Bash: ${snapshot.sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · Allowed domains: ${snapshot.sandbox.allowedDomains.length}`}</TextLine>
              <TextLine
                color={muted}
              >{`Active grants: session grants ${client.listToolGrants().length} · Ctrl+X revoke`}</TextLine>
            </>
          )
        ) : null}
        {snapshot.diagnostics.slice(0, 2).map(line => (
          <TextLine color={muted}>{line}</TextLine>
        ))}
        {!narrow() ? <Box height={1} /> : null}
        <ListPicker
          items={items}
          empty={
            tab() === 'Blocked' ? 'No blocked requests in this session.' : tab() === 'Rules' ? 'No rules' : undefined
          }
          onHighlight={item => setHighlight(item.id)}
          visibleRows={pickerRows}
          placeholder="Search…"
          filterable={tab() !== 'Workspace' && tab() !== 'Mode & Trust'}
          hint={false}
          onTextKey={(key, query) => {
            if (tab() === 'Rules' && !query && key.toLowerCase() === 'c') {
              setRuleFilter(cur => FILTER_CYCLE[(FILTER_CYCLE.indexOf(cur) + 1) % FILTER_CYCLE.length]!);
              return true;
            }
            if (tab() === 'Rules' && !query && key.toLowerCase() === 'n') {
              startAddFlow();
              return true;
            }
            return false;
          }}
          onSelect={item =>
            void task.run(async () => {
              if (tab() === 'Rules') {
                if (item.id === 'add') startAddFlow();
                else {
                  const [ruleEffect, scope, rule] = item.id.split('\0') as [
                    PermissionRuleEffect,
                    PermissionSettingsScope,
                    string,
                  ];
                  setRemove({effect: ruleEffect, scope, rule});
                }
              } else if (item.id.startsWith('mode:')) {
                await callClient(client, 'setPermissionMode', item.id.slice(5) as PermissionMode);
              } else if (item.id.startsWith('trust-')) {
                const persist = item.id.startsWith('trust-always:');
                await callClient(client, 'approvePendingSettings', item.id.slice(item.id.indexOf(':') + 1), persist);
              }
            })
          }
        />
        {task.message() ? <TextLine color={color('warning')}>{task.message()}</TextLine> : null}
        {tab() === 'Rules' || tab() === 'Mode & Trust' ? (
          <KeyHint
            keys="Enter"
            label={
              tab() === 'Rules'
                ? `${highlight() === 'add' ? 'add rule' : 'remove rule'}${narrow() ? ' · c type' : ' · c filter type · n new'}`
                : 'select mode or trust'
            }
          />
        ) : null}
        <KeyHint keys="↑/↓" label={narrow() ? 'move · Tab switch · Esc close' : 'move · Tab/←/→ switch · Esc close'} />
      </Panel>
    );
  };
  return <>{render()}</>;
}
