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
import {Dialog, PickerDialog, TextEntry, useDialogSize, useDialogTask, usePicker, type DialogProps} from '../picker';
import {
  createsFile,
  COMPACT_LABELS,
  permissionChoices,
  isEscalation,
  permissionTitle,
  type PermissionChoiceId,
} from '../../../core/features/permissions/logic';
export {permissionChoices, isEscalation, permissionTitle} from '../../../core/features/permissions/logic';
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
  /** SDK has no denial-reason field. Host may deliver this text as user feedback after denying. */
  onDenied?: (reason: string, request: PermissionPromptRequest) => void;
}
export function PermissionsDialog(props: PermissionsDialogProps) {
  const client = useFutrynClient();
  const state = useClientState();
  const request = createMemo(() => {
    state.revision();
    return client.listPendingPermissions().find(r => !props.approvalId || r.approvalId === props.approvalId);
  });
  return (
    <Show when={request()?.approvalId} keyed fallback={<PermissionRulesDialog {...props} />}>
      {_id => <PermissionRequestDialog {...props} request={request()!} />}
    </Show>
  );
}
export function PermissionRequestDialog({
  request,
  toolName,
  onDenied,
  dismissOnUnmount = true,
  ...props
}: PermissionsDialogProps & {request: PermissionPromptRequest; dismissOnUnmount?: boolean}) {
  const client = useFutrynClient();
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
  const safeFirst = escalation || request.capability === 'settings.trust';
  const [cursor, setCursor] = createSignal(safeFirst ? items.length - 1 : 0);
  const [amending, setAmending] = createSignal(false);
  onCleanup(() => {
    if (dismissOnUnmount && client.listPendingPermissions().some(r => r.approvalId === request.approvalId))
      void callClient(client, 'dismissPermissionDialog', request.approvalId).catch(() => {});
  });
  const resolve = (decision: PermissionResolutionScope, reason = '') =>
    void task.run(async () => {
      await callClient(client, 'resolvePermission', request.approvalId, request.scopeHash, decision);
      if (decision === 'deny') onDenied?.(reason, request);
      if (!client.listPendingPermissions().length) close();
    });
  const choose = (id: PermissionChoiceId) => {
    if (id !== 'acceptEdits') return resolve(id);
    void task.run(async () => {
      await callClient(client, 'resolvePermission', request.approvalId, request.scopeHash, 'once');
      await callClient(client, 'setPermissionMode', 'acceptEdits');
      if (!client.listPendingPermissions().length) close();
    });
  };
  const move = (delta: number) => void setCursor(current => (current + delta + items.length) % items.length);
  // Confirmation keys: Enter confirms the selection, ↑/↓ choose, Tab opens/closes the comment field, Shift+Tab takes the
  // "accept edits for the session" choice (or closes the comment field). Esc is the shell's `confirm:no` (deny).
  useKeybindings(
    {
      Confirmation: {
        'confirm:no': () => resolve('deny'),
        'confirm:previous': () => (amending() ? false : move(-1)),
        'confirm:next': () => (amending() ? false : move(1)),
        'confirm:yes': () => (amending() ? false : choose(items[cursor()]!.id)),
        'confirm:amend': () => setAmending(value => !value),
        'confirm:cycleMode': () => {
          if (amending()) return setAmending(false);
          const accept = items.find(item => item.id === 'acceptEdits');
          if (accept) choose(accept.id);
        },
      },
    },
    {isActive: () => !task.busy()},
  );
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
        if (amending() || task.busy()) return;
        if (key.ctrl || key.meta || key.tab) return;
        const at = items.findIndex(item => item.key === input);
        if (at >= 0) choose(items[at]!.id);
      },
    },
  );
  const muted = color('foregroundMuted');
  const kind = request.capability;
  const edit = kind === 'fs.write';
  const command = kind === 'process.execute';
  const trust = kind === 'settings.trust';
  const path = edit || kind === 'fs.read' || trust;
  const outside =
    request.review?.outsideWorkspace ??
    /outside (?:the )?working directories/i.test(`${request.action} ${request.reason}`);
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
  const pathLabel = () => truncatePath(target.replace(/\n/g, ' '), width());
  const cwdLabel = () => truncatePath(safeText(cwd).replace(/\n/g, ' '), width() - 5);
  const justificationRows = createMemo(() =>
    justification === undefined || (veryShort() && justification === 'NO SANDBOX')
      ? []
      : wrapText(`Reason: ${justification}`, width()).map(line => line.trimEnd()),
  );
  const argumentsRows = () => request.review?.arguments?.split('\n');
  const argumentLabel = trust ? 'Grants' : kind === 'network.search' ? 'Query' : 'Arguments';
  const firstArgument = () => {
    const raw = request.review?.arguments;
    if (raw === undefined) return undefined;
    const preview = raw.startsWith('{\n') ? raw.split('\n')[1]?.trim() || raw : raw.split('\n')[0];
    return truncateText(`${argumentLabel}: ${preview}`, width());
  };
  const alwaysRule = items.find(item => item.id === 'always')?.description;
  const compactRule = () =>
    !terse() || !alwaysRule
      ? undefined
      : request.alwaysRule?.startsWith('domain:')
        ? truncateText(`Allow domain: ${request.alwaysRule.slice(7)}`, width(), 'middle')
        : truncateText(safeText(alwaysRule), width(), 'middle');
  const extraTarget = () =>
    path ? (pathLabel() === target ? '' : target) : identity ? '' : targetRows().slice(1).join('\n');
  const optionItems = createMemo<OptionItem[]>(() =>
    items.map(item => ({
      id: item.id,
      label: terse()
        ? trust && item.id === 'session'
          ? 'Yes, trust for this session'
          : trust && item.id === 'always'
            ? 'Yes, always trust this content'
            : request.alwaysRule?.startsWith('domain:') && item.id === 'always'
              ? 'Yes, always allow this domain'
              : (COMPACT_LABELS[item.id] ?? item.label)
        : item.label,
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
  return (
    <DialogFrame
      width={size.width}
      accent={ui.color('rule')}
      ruleGlyph={veryShort() ? false : undefined}
      header={{title, status: outside ? {role: 'warning', label: 'Outside working directories'} : undefined}}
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
        <DialogBody
          maxRows={Math.max(3, size.visibleRows + 1)}
          wheelStep={edit ? 3 : 1}
          active={!task.busy() && !amending()}
        >
          {edit && request.diffPreview ? (
            <DiffView diff={request.diffPreview} width={width()} variant={createsFile(request) ? 'new' : 'update'} />
          ) : null}
          {extraTarget() ? <TextLine>{extraTarget()}</TextLine> : null}
          {command && cwdLabel() !== cwd ? <TextLine>{`Cwd: ${safeText(cwd)}`}</TextLine> : null}
          {justificationRows().length > 1 ? <TextLine>{justificationRows().slice(1).join('\n')}</TextLine> : null}
          {argumentsRows() &&
          (argumentsRows()!.length > 1 || firstArgument() !== `${argumentLabel}: ${request.review?.arguments}`) ? (
            <TextLine>{`${argumentLabel}: ${request.review?.arguments}`}</TextLine>
          ) : null}
          {identity ? <TextLine color={muted}>{target}</TextLine> : null}
          {request.subagent ? (
            <TextLine
              color={muted}
            >{`Subagent: ${request.subagent.agentType} · ${request.subagent.description}`}</TextLine>
          ) : null}
          {trust && reason && !request.review?.arguments ? <TextLine color={muted}>{reason}</TextLine> : null}
          {alwaysRule && compactRule() !== alwaysRule ? <TextLine color={muted}>{alwaysRule}</TextLine> : null}
          {!trust && reason && justification !== reason ? (
            <TextLine color={muted}>
              {request.riskLevel === 'high' && !outside && !escalation ? `High risk · ${reason}` : reason}
            </TextLine>
          ) : null}
        </DialogBody>
      }
      options={
        amending() ? (
          <TextEntry
            label="Tell Cosmew what to do differently (optional)"
            allowEmpty
            onSubmit={reason => resolve('deny', reason)}
          />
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
          {!amending() ? <KeyHint keys="Esc" label="to cancel · Tab to amend" essential /> : null}
          {client.listToolGrants().length && !amending() && !compact() ? (
            <KeyHint keys="Ctrl+X" label="revoke grants" />
          ) : null}
        </>
      }
    />
  );
}
export type PermissionRulesDialogProps = DialogProps;
const RULE_TABS = ['Recently blocked', 'Allow', 'Ask', 'Deny', 'Mode', 'Workspace'] as const;
type RuleTab = (typeof RULE_TABS)[number];
const TAB_NOTE: Record<RuleTab, string> = {
  'Recently blocked': 'Requests that were denied, expired or dismissed in this session.',
  Allow: "Cosmew won't ask before using allowed tools.",
  Ask: 'Cosmew will always ask for confirmation before using these tools.',
  Deny: 'Cosmew will always reject requests to use denied tools.',
  Mode: 'Session permission mode. Shift+Tab cycles it.',
  Workspace: 'Directories Cosmew can read and write.',
};
export function PermissionRulesDialog(props: PermissionRulesDialogProps) {
  const client = useFutrynClient();
  const state = useClientState();
  const task = useDialogTask();
  const size = useDialogSize(props);
  const {color} = useTheme();
  const [tab, setTab] = createSignal<RuleTab>('Allow');
  const [highlight, setHighlight] = createSignal('add');
  const narrow = () => size.width < 64;
  const [adding, setAdding] = createSignal<PermissionSettingsScope | 'scope' | false>(false);
  const [remove, setRemove] = createSignal<{scope: PermissionSettingsScope; rule: string} | null>(null);
  const effect = () =>
    (tab() === 'Allow' || tab() === 'Ask' || tab() === 'Deny'
      ? tab().toLowerCase()
      : null) as PermissionRuleEffect | null;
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
  const turnTab = (step: 1 | -1) =>
    void setTab(t => RULE_TABS[(RULE_TABS.indexOf(t) + (step < 0 ? RULE_TABS.length - 1 : 1)) % RULE_TABS.length]!);
  useKeybindings(
    {Tabs: {'tabs:next': () => turnTab(1), 'tabs:previous': () => turnTab(-1)}},
    {isActive: () => !adding() && !remove()},
  );
  const render = () => {
    state.revision();
    const snapshot = client.permissionSettings();
    if (adding() === 'scope' && effect())
      return (
        <PickerDialog
          title={`Add ${effect()} rule: which settings file?`}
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
    if (adding() && adding() !== 'scope' && effect())
      return (
        <Dialog title={`Add ${effect()} rule (${adding()})`} {...size} message={task.message()}>
          <TextEntry
            label="Bash(cmd:*) / Read(glob) / Edit(glob) / WebFetch(domain:x) / WebSearch / mcp__server__tool / Tool(name)"
            onSubmit={rule =>
              void task.run(async () => {
                await callClient(client, 'addPermissionRule', effect()!, rule, adding() as PermissionSettingsScope);
                setAdding(false);
              })
            }
          />
        </Dialog>
      );
    if (remove() && effect())
      return (
        <PickerDialog
          title={`Remove ${effect()} rule`}
          {...size}
          filterable={false}
          items={[
            {id: 'cancel', label: 'Keep rule'},
            {id: 'remove', label: `Remove ${remove()!.rule} (${remove()!.scope})`},
          ]}
          onSelect={item =>
            void task.run(async () => {
              if (item.id === 'remove')
                await callClient(client, 'removePermissionRule', effect()!, remove()!.rule, remove()!.scope);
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
    const items =
      tab() === 'Mode'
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
        : tab() === 'Recently blocked'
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
                {id: 'add', label: `Add a new rule…`},
                ...snapshot.files.flatMap(file =>
                  file.rules[effect()!].map(rule => ({
                    id: `${file.scope}\0${rule}`,
                    label: rule,
                    description: `${file.scope}${file.trusted ? '' : ', untrusted'}`,
                  })),
                ),
              ];
    const muted = color('foregroundMuted');
    return (
      <Panel width={size.width} title="Permissions">
        <PanelTabs
          compact={narrow()}
          labels={narrow() ? {'Recently blocked': 'Blocked', Workspace: 'Dirs'} : undefined}
          tabs={RULE_TABS}
          selected={tab()}
          onSelect={value => setTab(value as RuleTab)}
          isActive={!adding() && !remove()}
        />
        {!narrow() ? <Box height={1} /> : null}
        <TextLine>{TAB_NOTE[tab()]}</TextLine>
        {client.permissionMode() === 'bypassPermissions' ? (
          <TextLine color={color('error')}>{BYPASS_PERMISSIONS_WARNING}</TextLine>
        ) : null}
        {tab() === 'Mode' ? (
          <TextLine
            color={muted}
          >{`sandbox ${snapshot.sandbox.enabled ? 'on' : 'OFF'} · auto-allow sandboxed commands ${snapshot.sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · allowed domains ${snapshot.sandbox.allowedDomains.length} · session grants ${client.listToolGrants().length} · Ctrl+X revoke`}</TextLine>
        ) : null}
        {snapshot.diagnostics.slice(0, 2).map(line => (
          <TextLine color={muted}>{line}</TextLine>
        ))}
        {!narrow() ? <Box height={1} /> : null}
        <ListPicker
          items={items}
          empty={effect() ? 'No rules' : undefined}
          onHighlight={item => setHighlight(item.id)}
          visibleRows={size.visibleRows}
          placeholder="Search…"
          filterable={tab() !== 'Workspace' && tab() !== 'Mode'}
          hint={false}
          onSelect={item =>
            void task.run(async () => {
              if (effect()) {
                if (item.id === 'add') setAdding('scope');
                else {
                  const [scope, rule] = item.id.split('\0') as [PermissionSettingsScope, string];
                  setRemove({scope, rule});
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
        {effect() || tab() === 'Mode' ? (
          <KeyHint
            keys="Enter"
            label={effect() ? (highlight() === 'add' ? 'add rule' : 'remove rule') : 'select mode or trust'}
          />
        ) : null}
        <KeyHint keys="↑/↓" label="move · ←/→ switch · Esc close" />
      </Panel>
    );
  };
  return <>{render()}</>;
}
