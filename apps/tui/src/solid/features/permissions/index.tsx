/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {OptionList, type OptionItem} from '../../ui/option-list';
import {For, Match, Show, Switch, batch, createEffect, createMemo, createSignal, onCleanup} from 'solid-js';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  MasterDetailPane,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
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
import {useTerminalSize} from '../../contexts/terminal-size';
import {useOverlay} from '../../contexts/overlay';
import {
  DialogBody,
  DialogFrame,
  DiffView,
  ListPicker,
  Panel,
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
    {id: 'submit', keys: 'Enter', label: 'submit', onTrigger: () => resolve('deny', amendText())},
    {id: 'back', keys: 'Esc', label: 'back', onTrigger: pauseAmend},
  ]);
  const mainFooterItems = createMemo<FooterActionItem[]>(() => [
    {id: 'cancel', keys: 'Esc', label: 'to cancel', onTrigger: () => resolve('deny')},
    ...(canAmend
      ? [
          {
            id: 'amend',
            keys: 'Tab',
            label: 'to amend',
            onTrigger: () => {
              if (!task.busy()) setAmending(true);
            },
          },
        ]
      : []),
  ]);
  const grantFooterItems: FooterActionItem[] = [
    {id: 'revoke', keys: 'Ctrl+X', label: 'revoke grants', onTrigger: revokeGrants},
  ];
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
            <ClickableFooterBar isActive={!task.busy()} items={grantFooterItems} />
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
            label: 'Add Allow rule (run without asking)',
            tone: 'success',
            onTrigger: () => {
              setAddingEffect('allow');
              setAdding('scope');
            },
          },
          {
            id: 'new-ask',
            label: 'Add Ask rule (always prompt)',
            tone: 'warning',
            onTrigger: () => {
              setAddingEffect('ask');
              setAdding('scope');
            },
          },
          {
            id: 'new-deny',
            label: 'Add Deny rule (always block)',
            tone: 'error',
            onTrigger: () => {
              setAddingEffect('deny');
              setAdding('scope');
            },
          },
          {
            id: 'cycle-filter',
            label: `Filter rule type (${ruleFilter()})`,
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
            label: `Remove ${ruleEffect} rule…`,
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
                ? `${PERMISSION_MODE_LABELS[mode]} (active)`
                : `Switch to ${PERMISSION_MODE_LABELS[mode]}`,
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
            label: persist ? 'Always trust this file content' : 'Trust for this session',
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
      {id: 'Rules', label: 'Rules', count: totalRuleCount()},
      {
        id: 'Mode & Trust',
        label: 'Mode & Trust',
        compactLabel: 'Mode',
        count: untrustedCount > 0 ? untrustedCount : undefined,
        attention: untrustedCount > 0 || permissionMode() === 'bypassPermissions',
      },
      {id: 'Blocked', label: 'Blocked', count: blocked().length},
      {
        id: 'Workspace',
        label: 'Workspace',
        compactLabel: 'Dirs',
        count: 1 + snap.additionalDirectories.length,
      },
    ];
  });

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const snap = snapshot();
    const segments: StudioOverviewSegment[] = [
      {label: `${totalRuleCount()} rules`, tone: 'info'},
      {
        label: `Sandbox ${snap.sandbox.enabled ? 'on' : 'OFF'}`,
        tone: snap.sandbox.enabled ? 'success' : 'warning',
      },
    ];
    if (snap.pendingTrust.length > 0) {
      segments.push({label: `${snap.pendingTrust.length} untrusted`, tone: 'warning'});
    }
    return segments;
  });

  const untrustedExplanation = createMemo(() => {
    const pending = snapshot().pendingTrust;
    if (!pending.length) return '';
    const scopes = pending.map(item => item.scope).join(', ');
    return `${pending.length} repository settings ${pending.length === 1 ? 'file' : 'files'} (${scopes}) ignored until you approve its exact SHA-256 content.`;
  });

  const filterBar = createMemo(() => {
    const activeFilter = ruleFilter();
    const counts = ruleCounts();
    const fmtFilter = (value: RuleFilter, label: string) => (activeFilter === value ? `[${label}]` : label);
    return narrow()
      ? `${fmtFilter('all', 'All')} ${fmtFilter('allow', `Allow(${counts.allow})`)} ${fmtFilter('ask', `Ask(${counts.ask})`)} ${fmtFilter('deny', `Deny(${counts.deny})`)}`
      : `Filter: ${fmtFilter('all', 'All')} · ${fmtFilter('allow', `Allow (${counts.allow})`)} · ${fmtFilter('ask', `Ask (${counts.ask})`)} · ${fmtFilter('deny', `Deny (${counts.deny})`)}  (c cycle)`;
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
          label: PERMISSION_MODE_LABELS[mode],
          current: permissionMode() === mode,
          description: isSplit ? undefined : PERMISSION_MODE_HINTS[mode],
          keywords: PERMISSION_MODE_HINTS[mode],
        })),
        ...snap.pendingTrust.flatMap(pending => [
          {
            id: `trust-session:${pending.path}`,
            label: `Trust ${pending.scope} settings for this session`,
            description: isSplit ? undefined : pending.grants.join('; ').slice(0, 200),
            keywords: pending.grants.join('; ').slice(0, 200),
          },
          {
            id: `trust-always:${pending.path}`,
            label: `Always trust this content of ${pending.scope} settings`,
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
        description: request.status,
      }));
    }
    if (activeTab === 'Workspace') {
      return [
        {id: 'ws:root', label: statusInfo().workspace, description: 'Working directory'},
        ...snap.additionalDirectories.map(dir => ({
          id: `ws:${dir}`,
          label: dir,
          description: 'Additional directory',
        })),
      ];
    }
    const activeFilter = ruleFilter();
    const visibleEffects: readonly PermissionRuleEffect[] =
      activeFilter === 'all' ? (['allow', 'ask', 'deny'] as const) : [activeFilter];
    return [
      {id: 'add', label: 'Add a new rule…'},
      ...visibleEffects.flatMap(ruleEffect =>
        snap.files.flatMap(file =>
          file.rules[ruleEffect].map(rule => ({
            id: `${ruleEffect}\0${file.scope}\0${rule}`,
            label: `[${EFFECT_BADGE[ruleEffect]}] ${rule}`,
            description: `${file.scope}${file.trusted ? '' : ', untrusted'}`,
          })),
        ),
      ),
    ];
  });

  const footerItems = createMemo<FooterActionItem[]>(() => {
    const busy = task.busy();
    if (canMainSplit() && focus.detailFocused()) {
      return [
        {id: 'action', keys: '↑/↓', label: 'action'},
        {
          id: 'apply',
          keys: 'Enter',
          label: 'apply',
          disabled: busy || mainInspectorActions().length === 0,
          onTrigger: () => {
            focus.invokeAction(focus.actionCursor());
          },
        },
        {
          id: 'back',
          keys: 'Alt+←/Esc',
          label: 'back to list',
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
        label: 'switch',
        onTrigger: () => {
          turnTab(1);
        },
      },
      {
        id: 'close',
        keys: 'Esc',
        label: 'close',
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
          label: id === 'add' ? 'add rule' : 'remove rule',
          disabled: busy,
          onTrigger: () => {
            selectItemById(id);
          },
        },
        {
          id: 'filter',
          keys: 'c',
          label: compact ? 'type' : 'filter type',
          onTrigger: cycleRuleFilter,
        },
        {
          id: 'new',
          keys: 'n',
          label: 'new',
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
          label: compact ? 'select' : 'select mode/trust',
          disabled: busy,
          onTrigger: () => {
            selectItemById(id);
          },
        },
        ...navItems,
      ];
    }
    return [{id: 'move', keys: '↑/↓', label: 'move'}, ...navItems];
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
            title="Untrusted repository settings"
            explanation={untrustedExplanation()}
            quickFixLabel="open Mode & Trust"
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
          {label: 'Precedence', value: 'Deny > Ask > Allow > Mode'},
          {
            label: 'Allow / Ask / Deny',
            value: `${counts.allow} allow · ${counts.ask} ask · ${counts.deny} deny`,
            tone: 'info',
          },
          {label: 'Layers', value: 'local > project > user'},
        ];
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={color('accent')} wrap="truncate-end">
              Create a permission rule
            </Text>
            <StudioSection title="Rule overview" width={detailWidth} divider marginTop={sectionGap}>
              <StudioMetaGrid width={detailWidth} rows={overviewRows} />
            </StudioSection>
            <StudioSection title="Pattern syntax" width={detailWidth} marginTop={sectionGap}>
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
                <TextLine>Bash(npm test:*) — prefix match shell commands</TextLine>
                <TextLine>Read(./src/**) — read files matching glob</TextLine>
                <TextLine>Edit(./src/**) — edit/write files matching glob</TextLine>
                <TextLine>WebFetch(domain:x) — specific web domain</TextLine>
                <TextLine>WebSearch — web search queries</TextLine>
                <TextLine>mcp__server__tool — MCP tool or whole server</TextLine>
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
        {label: 'Effect', value: safeText(EFFECT_BADGE[ruleEffect] ?? ruleEffect ?? ''), tone: effectTone},
        {label: 'Pattern', value: safeText(rulePattern || id || '')},
        {label: 'Layer', value: safeText(ruleScope ?? '')},
        {
          label: 'Trust',
          value: file ? (file.trusted ? 'Trusted settings layer' : 'Untrusted repository layer (ignored)') : 'Unknown',
          tone: file ? (file.trusted ? 'success' : 'warning') : 'foregroundMuted',
        },
        ...(file?.path
          ? [{label: 'File', value: truncatePath(safeText(file.path), Math.max(12, detailWidth - 12))}]
          : []),
      ];
      return (
        <Box flexDirection="column" width={detailWidth} minWidth={0}>
          <Text bold color={color(effectTone)} wrap="truncate-end">
            {`[${EFFECT_BADGE[ruleEffect] ?? ruleEffect}] Rule`}
          </Text>
          <StudioSection title="Rule details" width={detailWidth} divider marginTop={sectionGap}>
            <StudioMetaGrid width={detailWidth} rows={detailRows} />
          </StudioSection>
          <Show when={file && !file.trusted && snap.pendingTrust.length === 0}>
            <Box marginTop={sectionGap} flexDirection="column" minWidth={0}>
              <StudioProblemCard
                title={`Untrusted ${ruleScope} settings`}
                explanation="Repository settings layer is ignored until you explicitly approve its exact SHA-256 content."
                quickFixLabel="open Mode & Trust"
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
          label: 'Active mode',
          value: PERMISSION_MODE_LABELS[permissionMode()],
          tone: permissionMode() === 'bypassPermissions' ? 'error' : 'accent',
        },
        {
          label: 'Sandbox',
          value: snap.sandbox.enabled ? 'Enabled' : 'Disabled',
          tone: snap.sandbox.enabled ? 'success' : 'warning',
        },
        {
          label: 'Auto-allow Bash',
          value: snap.sandbox.autoAllowBashIfSandboxed ? 'Enabled' : 'Disabled',
          tone: snap.sandbox.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
        },
        {label: 'Allowed domains', value: String(snap.sandbox.allowedDomains.length), tone: 'info'},
        {
          label: 'Session grants',
          value: `${sessionGrantCount()} active (Ctrl+X revoke)`,
          tone: sessionGrantCount() > 0 ? 'info' : 'foregroundMuted',
        },
      ];
      if (id.startsWith('mode:')) {
        const mode = id.slice(5) as PermissionMode;
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={color('accent')} wrap="truncate-end">
              {PERMISSION_MODE_LABELS[mode]}
            </Text>
            <StudioSection title="Mode & protection" width={detailWidth} divider marginTop={sectionGap}>
              <StudioMetaGrid width={detailWidth} rows={modeProtectionRows} />
            </StudioSection>
            <StudioSection title="Selected mode" width={detailWidth} marginTop={sectionGap}>
              <For each={wrapText(PERMISSION_MODE_HINTS[mode], cardWidth)}>{line => <TextLine>{line}</TextLine>}</For>
            </StudioSection>
            <Show when={snap.pendingTrust.length > 0}>
              <StudioSection title="Pending repository trust" width={detailWidth} marginTop={sectionGap} tone="warning">
                <For each={snap.pendingTrust.slice(0, effectiveRows() >= 30 ? 4 : 2)}>
                  {p => (
                    <>
                      <TextLine color={muted()}>{`${p.scope}: ${safeText(p.path)}`}</TextLine>
                      <For each={p.grants.slice(0, maxModePendingGrants)}>
                        {g => <TextLine>{`  • ${safeText(g)}`}</TextLine>}
                      </For>
                      <Show when={p.grants.length > maxModePendingGrants}>
                        <TextLine color={muted()}>
                          {`  … +${p.grants.length - maxModePendingGrants} more grants`}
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
              title={`Untrusted ${pendingItem.scope} settings (SHA-256)`}
              explanation="Settings inside this repository are ignored until you explicitly approve this exact SHA-256 content."
              width={cardWidth}
            />
            <TextLine color={muted()}>{safeText(pendingItem.path)}</TextLine>
            <StudioSection title="Mode & protection" width={detailWidth} divider marginTop={sectionGap}>
              <StudioMetaGrid width={detailWidth} rows={modeProtectionRows} />
            </StudioSection>
            <StudioSection title="Pending repository trust" width={detailWidth} marginTop={sectionGap} tone="warning">
              <TextLine color={color('warning')}>What this file would grant if trusted:</TextLine>
              <For each={pendingItem.grants.slice(0, maxPendingGrants)}>
                {grant => <TextLine>{`  • ${safeText(grant)}`}</TextLine>}
              </For>
              <Show when={pendingItem.grants.length > maxPendingGrants}>
                <TextLine color={muted()}>
                  {`  … +${pendingItem.grants.length - maxPendingGrants} more grants`}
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
          <StudioSection title="Blocked request details" width={detailWidth} divider tone="accent">
            <Show
              when={req}
              fallback={
                <Box marginTop={1} minWidth={0}>
                  <TextLine color={muted()}>No denied, dismissed, or expired tool requests in this session.</TextLine>
                </Box>
              }
            >
              {r => (
                <StudioMetaGrid
                  width={detailWidth}
                  marginTop={1}
                  rows={[
                    {label: 'Action', value: safeText(r().action)},
                    {label: 'Target', value: safeText(r().target)},
                    {
                      label: 'Outcome',
                      value: safeText(r().status),
                      tone: r().status === 'denied' ? 'error' : 'warning',
                    },
                    ...(r().reason ? [{label: 'Reason', value: safeText(r().reason)}] : []),
                  ]}
                />
              )}
            </Show>
          </StudioSection>
        </Box>
      );
    }
    const dirValue = id.replace(/^ws:/, '') === 'root' || !id ? statusInfo().workspace : id.replace(/^ws:/, '');
    const dirScope = id === 'ws:root' || !id ? 'Working directory (project root)' : 'Additional trusted directory';
    return (
      <Box flexDirection="column" width={detailWidth} minWidth={0}>
        <StudioSection title="Working directories & hard guards" width={detailWidth} divider tone="accent">
          <StudioMetaGrid
            width={detailWidth}
            marginTop={1}
            rows={[
              {label: 'Directory', value: safeText(dirValue)},
              {label: 'Scope', value: dirScope, tone: 'info'},
              {label: 'Hard guards', value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain', tone: 'warning'},
            ]}
          />
        </StudioSection>
        <StudioSection title="Access boundary" width={detailWidth} marginTop={1}>
          <For
            each={wrapText(
              'Read/Edit/Write/LSP tools allow files in these directories. Paths outside ask permission per operation.',
              cardWidth,
            )}
          >
            {line => <TextLine color={muted()}>{line}</TextLine>}
          </For>
          <For
            each={wrapText(
              '.git, .cosmew, ~/.ssh, ~/.aws, keychain, and secret credential paths always remain protected.',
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
        <Panel
          width={size.width}
          title="Permissions"
          onClose={() => router.close()}
          footer={
            <>
              <Show when={task.message()}>{message => <TextLine color={color('warning')}>{message()}</TextLine>}</Show>
              <ClickableFooterBar wrap isActive={!adding() && !remove() && !task.busy()} items={footerItems()} />
            </>
          }
        >
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            flexGrow={fullScreen() ? 1 : undefined}
            minHeight={fullScreen() ? 0 : undefined}
          >
            <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
              <StudioTabs
                tabs={studioTabs()}
                selected={tab()}
                onSelect={selectTab}
                width={innerWidth()}
                isActive={!adding() && !remove() && !focus.detailFocused()}
                showHint={!narrow() && !compactRows()}
                hint="Tab/Shift+Tab/←/→ switch · Click any tab"
              />
              <StudioOverview
                total={`Mode: ${PERMISSION_MODE_LABELS[permissionMode()]}`}
                segments={overviewSegments()}
                width={innerWidth()}
              />
              <Show when={tab() === 'Rules'} fallback={<TextLine>{TAB_NOTE[tab()]}</TextLine>}>
                <TextLine color={muted()}>{filterBar()}</TextLine>
              </Show>
              <Show when={permissionMode() === 'bypassPermissions'}>
                <TextLine color={color('error')}>{BYPASS_PERMISSIONS_WARNING}</TextLine>
              </Show>
              <Show when={tab() === 'Mode & Trust'}>
                <Show
                  when={!narrow()}
                  fallback={
                    <TextLine
                      color={muted()}
                    >{`Sandbox ${snapshot().sandbox.enabled ? 'on' : 'OFF'} · session grants ${sessionGrantCount()}`}</TextLine>
                  }
                >
                  <>
                    <TextLine
                      color={muted()}
                    >{`Sandbox: ${snapshot().sandbox.enabled ? 'on' : 'OFF'} · Auto-allow sandboxed Bash: ${snapshot().sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · Allowed domains: ${snapshot().sandbox.allowedDomains.length}`}</TextLine>
                    <TextLine
                      color={muted()}
                    >{`Active grants: session grants ${sessionGrantCount()} · Ctrl+X revoke`}</TextLine>
                  </>
                </Show>
              </Show>
              <For each={snapshot().diagnostics.slice(0, 2)}>{line => <TextLine color={muted()}>{line}</TextLine>}</For>
              <Show when={!narrow() && !compactRows()}>
                <Box height={1} />
              </Show>
            </Box>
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
                          ? 'No blocked requests in this session.'
                          : activeTab === 'Rules'
                            ? 'No rules'
                            : undefined
                      }
                      onHighlight={item => setHighlight(item.id)}
                      visibleRows={pickerRows()}
                      placeholder="Search…"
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
          </Box>
        </Panel>
      }
    >
      <Match when={adding() === 'effect'}>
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
        >
          <BreadcrumbBar
            backLabel="Permissions"
            current="Add rule"
            onBack={() => setAdding(false)}
            compact={narrow()}
            isActive={!task.busy()}
          />
        </PickerDialog>
      </Match>
      <Match when={adding() === 'scope'}>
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
        >
          <BreadcrumbBar
            backLabel="Permissions"
            current={`Add ${addingEffect()} rule`}
            onBack={() => setAdding(false)}
            compact={narrow()}
            isActive={!task.busy()}
          />
        </PickerDialog>
      </Match>
      <Match when={adding() && adding() !== 'scope' && adding() !== 'effect'}>
        <Dialog title={`Add ${addingEffect()} rule (${adding()})`} {...size} message={task.message()}>
          <BreadcrumbBar
            backLabel="Permissions"
            current={`Add ${addingEffect()} rule (${adding()})`}
            onBack={() => setAdding(false)}
            compact={narrow()}
            isActive={!task.busy()}
          />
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
      </Match>
      <Match when={remove()}>
        {pendingRemove => (
          <PickerDialog
            title={`Remove ${pendingRemove().effect} rule`}
            {...size}
            filterable={false}
            items={[
              {id: 'cancel', label: 'Keep rule'},
              {id: 'remove', label: `Remove ${pendingRemove().rule} (${pendingRemove().scope})`},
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
              backLabel="Permissions"
              current={`Remove ${pendingRemove().effect} rule`}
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
