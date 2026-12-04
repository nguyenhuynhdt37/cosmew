/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Match, Show, Switch} from 'solid-js';
import type {RewindScope} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  DialogBody,
  DialogFrame,
  KeyHint,
  Panel,
  Text,
  TextLine,
  safeText,
  useDialogRows,
  useUiTheme,
  wrapText,
} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../../ui/picker-dialog';
import {McpManagerDialog} from '../mcp-manager';
import {mcpRowText, rewindRows} from './logic';

export * from './logic';

export function McpDialog(props: DialogProps & {initialAdd?: boolean}) {
  return <McpManagerDialog {...props} fallback={<LegacyMcpDialog {...props} />} />;
}

/** Read-only metadata: no endpoint, environment or header values cross the snapshot. */
function LegacyMcpDialog(props: DialogProps) {
  const client = useClient();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

  const report = createMemo(() => {
    revision();
    return client.mcpServers();
  });
  const servers = createMemo(() => [...report().servers].sort((a, b) => a.source.localeCompare(b.source)));
  const listRows = () => Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows() ?? 24) - 8) / 2)));
  const [cursor, setCursor] = createSignal(0);
  const [detail, setDetail] = createSignal(false);

  useKeymap({
    previous: () => {
      setCursor(n => Math.max(0, n - 1));
      setDetail(false);
    },
    next: () => {
      setCursor(n => Math.max(0, Math.min(report().servers.length - 1, n + 1)));
      setDetail(false);
    },
    submit: () => setDetail(v => !v),
  });

  const muted = () => theme.color('foregroundMuted');
  const first = () => Math.max(0, cursor() - listRows() + 1);
  const selected = () => servers()[cursor()];
  const visible = createMemo(() => servers().slice(first(), first() + listRows()));

  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        MCP servers
      </Text>
      <TextLine>{`${report().servers.length} servers`}</TextLine>
      <Show when={report().servers.length === 0}>
        <TextLine>No servers configured.</TextLine>
      </Show>
      <Box
        flexDirection="column"
        onMouseScroll={event => {
          if (servers().length > 0 && event.scroll) {
            const delta = event.scroll.direction === 'up' ? -1 : 1;
            setCursor(n => Math.max(0, Math.min(servers().length - 1, n + delta)));
            setDetail(false);
          }
        }}
      >
        <For each={visible()}>
          {(server, index) => (
            <Box
              flexDirection="column"
              onMouseOver={() => {
                setCursor(first() + index());
                setDetail(false);
              }}
            >
              <Show when={index() === 0 || servers()[first() + index() - 1]?.source !== server.source}>
                <TextLine color={muted()}>{server.source || 'Unknown source'}</TextLine>
              </Show>
              <OptionList
                width={size.width - 4}
                cursor={cursor() === first() + index() ? 0 : -1}
                items={[
                  {
                    id: server.name,
                    label: mcpRowText({name: server.name, state: server.status, tools: server.toolCount}),
                    numbered: false,
                  },
                ]}
              />
            </Box>
          )}
        </For>
      </Box>
      <Show when={detail() && selected() ? selected() : undefined}>
        {sel => <TextLine color={muted()}>{`Source: ${sel().source}`}</TextLine>}
      </Show>
      <TextLine color={muted()}>Project files are not started.</TextLine>
      <Show when={!report().supported.stdioManagement}>
        <TextLine color={muted()}>Stdio management: Not implemented</TextLine>
      </Show>
      <Show when={!report().supported.oauthManagement}>
        <TextLine color={muted()}>OAuth management: Not implemented</TextLine>
      </Show>
      <TextLine color={muted()}>↑/↓ to navigate · Enter to view · Esc to close</TextLine>
    </Panel>
  );
}

export function HooksDialog(props: DialogProps) {
  const client = useClient();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

  const snapshot = createMemo(() => {
    revision();
    return client.hooks();
  });
  const hooks = () => snapshot().hooks;
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const listRows = () => Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows() ?? 24) - 10) / 2)));
  const [cursor, setCursor] = createSignal(0);

  useKeymap({
    previous: () => setCursor(n => Math.max(0, n - 1)),
    next: () => setCursor(n => Math.max(0, Math.min(Math.max(0, hooks().length - 1), n + 1))),
  });

  const first = () => Math.max(0, cursor() - listRows() + 1);
  const visible = createMemo(() => hooks().slice(first(), first() + listRows()));

  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        Hooks
      </Text>
      <TextLine>
        {snapshot().supported
          ? `${hooks().length} active hook${hooks().length === 1 ? '' : 's'} · ${snapshot().enabled === false ? 'paused' : 'active'}`
          : 'Not implemented'}
      </TextLine>
      <Show when={!snapshot().supported}>
        <TextLine>No hooks configured.</TextLine>
        <TextLine color={muted()}>Hook execution is not supported by this backend.</TextLine>
      </Show>
      <Show when={snapshot().supported && snapshot().disabledReason ? snapshot().disabledReason : undefined}>
        {reason => <TextLine color={warn()}>{safeText(reason())}</TextLine>}
      </Show>
      <Show when={snapshot().supported && (snapshot().untrustedPendingCount ?? 0) > 0}>
        <TextLine color={warn()}>
          {`${snapshot().untrustedPendingCount} repository hook${snapshot().untrustedPendingCount === 1 ? '' : 's'} ignored until trusted in /permissions.`}
        </TextLine>
      </Show>
      <Show when={snapshot().supported && hooks().length === 0}>
        <TextLine color={muted()}>
          No active hooks configured. Configure hooks in ~/.cosmew/settings.json or .cosmew/settings.json.
        </TextLine>
      </Show>
      <Show when={hooks().length > 0}>
        <Box
          flexDirection="column"
          onMouseScroll={event => {
            if (hooks().length > 0 && event.scroll) {
              const delta = event.scroll.direction === 'up' ? -1 : 1;
              setCursor(n => Math.max(0, Math.min(Math.max(0, hooks().length - 1), n + delta)));
            }
          }}
        >
          <For each={visible()}>
            {(hook, index) => {
              const scopeLabel =
                hook.scope === 'plugin' && hook.pluginId ? `plugin:${safeText(hook.pluginId)}` : hook.scope;
              const typeTag =
                hook.handlerType === 'mcp_tool'
                  ? 'mcp'
                  : hook.handlerType === 'http'
                    ? 'http'
                    : hook.handlerType === 'prompt'
                      ? 'prompt'
                      : hook.handlerType === 'agent'
                        ? 'agent'
                        : '';
              const tags = [typeTag, hook.async ? 'async' : '', hook.onFailure === 'block' ? 'fail-closed' : ''].filter(
                Boolean,
              );
              const suffix = tags.length ? ` · ${tags.join(' · ')}` : '';
              const label = `[${scopeLabel}] ${hook.event}${hook.matcher ? ` (${hook.matcher})` : ''} · ${Math.round(hook.timeoutMs / 1000)}s${suffix}`;
              return (
                <Box flexDirection="column" onMouseOver={() => setCursor(first() + index())}>
                  <OptionList
                    width={size.width - 4}
                    cursor={cursor() === first() + index() ? 0 : -1}
                    items={[{id: String(first() + index()), label: safeText(label), numbered: false}]}
                  />
                  <TextLine color={muted()}>
                    {`  ${safeText(hook.command)}${hook.statusMessage ? ` (${safeText(hook.statusMessage)})` : ''}`}
                  </TextLine>
                </Box>
              );
            }}
          </For>
        </Box>
      </Show>
      <TextLine color={muted()}>
        {hooks().length > 0 ? '↑/↓ to navigate · Esc to close' : 'Hooks never grant permissions · Esc to close'}
      </TextLine>
    </Panel>
  );
}

export function PluginsDialog(props: DialogProps) {
  const client = useClient();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const availableRows = useDialogRows();

  const snapshot = createMemo(() => {
    revision();
    return client.plugins();
  });
  const plugins = () => snapshot().plugins;
  const muted = () => theme.color('foregroundMuted');
  const warn = () => theme.color('warning');
  const ok = () => theme.color('success');
  const listRows = () => Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows() ?? 24) - 12) / 2)));
  const [cursor, setCursor] = createSignal(0);
  const [feedback, setFeedback] = createSignal<string | null>(null);
  const clampedCursor = () => Math.min(cursor(), Math.max(0, plugins().length - 1));
  const selected = () => plugins()[clampedCursor()];

  const runAction = (action: Parameters<typeof client.managePlugin>[0]) => {
    void task.run(async signal => {
      try {
        const res = await client.managePlugin(action, signal);
        setFeedback(res.message);
      } catch (error) {
        setFeedback(error instanceof Error && error.message ? error.message : 'Plugin action failed.');
      }
    });
  };

  useKeymap({
    previous: () => setCursor(n => Math.max(0, n - 1)),
    next: () => setCursor(n => Math.max(0, Math.min(Math.max(0, plugins().length - 1), n + 1))),
  });

  createKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (
          task.busy() ||
          !snapshot().supported ||
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        const lower = input.toLowerCase();
        const sel = selected();
        if ((lower === 'e' || input === ' ') && sel) {
          runAction({type: sel.enabled ? 'disable' : 'enable', id: sel.id});
          return true;
        }
        if (lower === 't' && sel) {
          if (sel.trustState === 'trusted') runAction({type: 'revoke', id: sel.id});
          else if (sel.contentHash && (sel.trustState === 'untrusted' || sel.trustState === 'trust-changed'))
            runAction({type: 'trust', id: sel.id, hash: sel.contentHash});
          return true;
        }
        if (lower === 'x' && sel) {
          runAction({type: 'uninstall', id: sel.id});
          return true;
        }
        if (lower === 'r') {
          runAction({type: 'reload'});
          return true;
        }
      },
    },
  );

  const first = () => Math.max(0, clampedCursor() - listRows() + 1);
  const visible = createMemo(() => plugins().slice(first(), first() + listRows()));

  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        Plugins
      </Text>
      <TextLine>
        {snapshot().supported
          ? `${plugins().length} installed${snapshot().untrustedCount ? ` · ${snapshot().untrustedCount} awaiting SHA-256 trust` : ''}`
          : 'Not implemented'}
      </TextLine>
      <Show when={snapshot().supported && snapshot().directory ? snapshot().directory : undefined}>
        {dir => <TextLine color={muted()}>{safeText(dir())}</TextLine>}
      </Show>
      <Show when={feedback()}>{fb => <TextLine color={ok()}>{safeText(fb())}</TextLine>}</Show>
      <Show when={snapshot().supported && plugins().length === 0}>
        <TextLine color={muted()}>
          {'No plugins installed. Run /plugin install <path> or `cosmew plugin install <path>`.'}
        </TextLine>
      </Show>
      <Show when={plugins().length > 0}>
        <Box
          flexDirection="column"
          onMouseScroll={event => {
            if (plugins().length > 0 && event.scroll) {
              const delta = event.scroll.direction === 'up' ? -1 : 1;
              setCursor(n => Math.max(0, Math.min(Math.max(0, plugins().length - 1), n + delta)));
            }
          }}
        >
          <For each={visible()}>
            {(plugin, index) => {
              const trustLabel =
                plugin.trustState === 'no-exec'
                  ? 'text-only'
                  : plugin.trustState === 'trusted'
                    ? 'trusted'
                    : plugin.trustState === 'trust-changed'
                      ? 'TRUST-CHANGED'
                      : 'UNTRUSTED';
              const label = `${plugin.id}@${plugin.version} [${plugin.enabled ? 'on' : 'off'} · ${trustLabel}]`;
              const counts = [
                plugin.counts.skills ? `${plugin.counts.skills} skills` : '',
                plugin.counts.commands ? `${plugin.counts.commands} cmds` : '',
                plugin.counts.agents ? `${plugin.counts.agents} agents` : '',
                plugin.counts.hooks ? `${plugin.counts.hooks} hooks` : '',
                plugin.counts.mcpServers ? `${plugin.counts.mcpServers} mcp` : '',
              ]
                .filter(Boolean)
                .join(', ');
              return (
                <Box flexDirection="column" onMouseOver={() => setCursor(first() + index())}>
                  <OptionList
                    width={size.width - 4}
                    cursor={clampedCursor() === first() + index() ? 0 : -1}
                    items={[{id: plugin.id, label: safeText(label), numbered: false}]}
                  />
                  <TextLine color={muted()}>
                    {`  ${safeText(counts || 'empty')} · sha256:${plugin.contentHash ? plugin.contentHash.slice(0, 12) : 'invalid'}`}
                  </TextLine>
                </Box>
              );
            }}
          </For>
        </Box>
      </Show>
      <Show when={selected() && selected()!.grants.length > 0 ? selected() : undefined}>
        {sel => (
          <Box flexDirection="column">
            <TextLine color={sel().trustState === 'trusted' ? muted() : warn()}>
              {sel().trustState === 'trusted'
                ? 'Approved execution grants:'
                : 'Pending execution grants (press t to trust):'}
            </TextLine>
            <For each={sel().grants.slice(0, 4)}>
              {grant => <TextLine color={muted()}>{`  [${grant.kind}] ${safeText(grant.summary)}`}</TextLine>}
            </For>
          </Box>
        )}
      </Show>
      <Show when={selected()?.diagnostics.length ? selected()!.diagnostics[0] : undefined}>
        {diag => <TextLine color={warn()}>{safeText(diag())}</TextLine>}
      </Show>
      <TextLine color={muted()}>
        {task.busy()
          ? 'Updating plugins…'
          : '↑/↓ navigate · e/Space toggle · t trust/revoke · x uninstall · r reload · Esc close'}
      </TextLine>
    </Panel>
  );
}

/** SDK owns restore policy, conflict checks, dispatcher writes and conversation forks. */
export function RewindDialog(props: DialogProps & {onCancel?: () => void}) {
  const client = useClient();
  const router = useOverlay();
  const task = useDialogTask();
  const {revision} = useDialogRefresh();
  const theme = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const availableRows = useDialogRows();

  const checkpoints = createMemo(() => {
    revision();
    return client.checkpoints();
  });
  const rows = createMemo(() => rewindRows(checkpoints()));
  const [cursor, setCursor] = createSignal(rows().length);
  const [confirm, setConfirm] = createSignal(false);
  const [scopeCursor, setScopeCursor] = createSignal(0);
  const [summaryFocus, setSummaryFocus] = createSignal(false);
  const [instructions, setInstructions] = createSignal('');

  const max = () => rows().length;
  const at = () => Math.min(cursor(), max());
  const checkpoint = () => checkpoints()[at()];

  const scopes = createMemo<{scope: RewindScope | 'cancel'; label: string; disabled?: boolean}[]>(() => {
    const cp = checkpoint();
    return [
      {
        scope: 'both',
        label: `Restore code and conversation${cp?.restorable ? '' : ' (unavailable: no code restore)'}`,
        disabled: !cp?.restorable,
      },
      {scope: 'conversation', label: 'Restore conversation only'},
      {
        scope: 'code',
        label: `Restore code only${cp?.restorable ? '' : ' (unavailable: no code restore)'}`,
        disabled: !cp?.restorable,
      },
      {scope: 'summarize', label: 'Summarize from here'},
      {scope: 'cancel', label: 'Never mind'},
    ];
  });

  const activate = () => {
    if (task.busy()) return;
    const cp = checkpoint();
    if (!cp) {
      task.setMessage('Nothing to rewind to.');
      return;
    }
    if (!confirm()) {
      setScopeCursor(cp.restorable ? 0 : 1);
      setConfirm(true);
      return;
    }
    const choice = scopes()[scopeCursor()];
    if (!choice) return;
    if (choice.disabled) {
      task.setMessage('Code restore is unavailable for this checkpoint.');
      return;
    }
    const scope = choice.scope;
    if (scope === 'cancel') {
      router.close();
      return;
    }
    if (scope === 'summarize' && !summaryFocus()) {
      setSummaryFocus(true);
      task.setMessage('');
      return;
    }
    void task.run(async signal => {
      const result = await client.rewind(
        {checkpointId: cp.id, scope, ...(scope === 'summarize' ? {instructions: instructions()} : {})},
        signal,
      );
      if (!result.restored) {
        task.setMessage(`Restore failed${result.code ? `: ${result.code}` : '.'}`);
        return;
      }
      router.close();
    });
  };

  createKeybindings({
    MessageSelector: {
      'rewind:previous': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(n => Math.max(0, n - 1));
        else setCursor(Math.max(0, at() - 1));
      },
      'rewind:next': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(n => Math.min(scopes().length - 1, n + 1));
        else setCursor(Math.min(max(), at() + 1));
      },
      'rewind:first': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(0);
        else setCursor(0);
      },
      'rewind:last': () => {
        if (summaryFocus()) return;
        if (confirm()) setScopeCursor(scopes().length - 1);
        else setCursor(max());
      },
      'rewind:accept': activate,
      'rewind:cancel': () => {
        if (task.busy()) router.close();
        else if (summaryFocus()) setSummaryFocus(false);
        else if (confirm()) setConfirm(false);
        else if (props.onCancel) props.onCancel();
        else router.close();
      },
    },
  });

  createKeybindings(
    {},
    {
      onKey: (input, key) => {
        if (
          !summaryFocus() ||
          task.busy() ||
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        if (key.backspace || key.delete) {
          setInstructions(s => Array.from(s).slice(0, -1).join(''));
          return true;
        }
        if (input) {
          setInstructions(s => (s + safeText(input).replace(/\n/g, ' ')).slice(0, 4000));
          return true;
        }
      },
    },
  );

  const muted = () => theme.color('foregroundMuted');
  const room = () =>
    Math.max(1, Math.min(Math.floor(size.visibleRows / 2), Math.floor(((availableRows() ?? 24) - 6) / 2)));
  const first = () => Math.max(0, Math.min(at() - room() + 1, max() - room()));
  const visibleRows = createMemo(() => rows().slice(first(), first() + room()));

  const checkpointRows = () =>
    wrapText(safeText(checkpoint()?.text || checkpoint()?.prompt || ''), size.width - 2).map(line => line.trimEnd());

  return (
    <Show
      when={confirm() && !summaryFocus()}
      fallback={
        <Panel width={size.width} title="Rewind">
          <TextLine>Restore the code and/or conversation to the point before…</TextLine>
          <Switch
            fallback={
              <Box
                flexDirection="column"
                onMouseScroll={event => {
                  if (!task.busy() && !confirm() && !summaryFocus() && event.scroll) {
                    const delta = event.scroll.direction === 'up' ? -1 : 1;
                    setCursor(n => Math.max(0, Math.min(rows().length, n + delta)));
                  }
                }}
              >
                <For each={visibleRows()}>
                  {(row, index) => (
                    <Box
                      flexDirection="column"
                      onMouseOver={() => {
                        if (!task.busy()) setCursor(first() + index());
                      }}
                    >
                      <Text wrap="truncate-end" color={first() + index() === at() ? ui.color('selected') : undefined}>
                        {`${first() + index() === at() ? '❯' : ' '} ${row.prompt}`}
                      </Text>
                      <Text wrap="truncate-end" color={muted()}>{`    ${row.detail}`}</Text>
                    </Box>
                  )}
                </For>
                <Box
                  onMouseOver={() => {
                    if (!task.busy()) setCursor(max());
                  }}
                >
                  <OptionList
                    width={size.width - 4}
                    cursor={at() === max() ? 0 : -1}
                    items={[{id: 'current', label: 'Current state', numbered: false}]}
                  />
                </Box>
              </Box>
            }
          >
            <Match when={summaryFocus()}>
              <TextLine>Summarize from this checkpoint onward into a new conversation.</TextLine>
              <TextLine color={muted()}>Optional focus (leave blank for a general handoff):</TextLine>
              <TextLine>{`${instructions()}▏`}</TextLine>
            </Match>
          </Switch>
          <Show when={task.message()}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          <Show when={task.busy()}>
            <TextLine color={muted()}>{summaryFocus() ? 'Summarizing…' : 'Restoring…'}</TextLine>
          </Show>
          <KeyHint
            keys="Enter"
            label={summaryFocus() ? 'summarize · Esc back' : 'review restore options · Esc cancel'}
          />
        </Panel>
      }
    >
      <DialogFrame
        width={size.width}
        header={{title: 'Rewind · Restore options'}}
        subject={<TextLine bold>{checkpointRows()[0] || '(checkpoint)'}</TextLine>}
        body={
          <DialogBody>
            {checkpointRows().length > 1 ? <TextLine>{checkpointRows().slice(1).join('\n')}</TextLine> : null}
            <TextLine color={muted()}>Shell, MCP and subagent changes are not restored.</TextLine>
          </DialogBody>
        }
        options={
          <OptionList
            width={size.width - 2}
            cursor={scopeCursor()}
            onCursorChange={setScopeCursor}
            isActive={!task.busy()}
            items={scopes().map(item => ({
              id: item.scope,
              label:
                size.width < 60 && item.disabled
                  ? item.scope === 'both'
                    ? 'Code & chat (unavailable)'
                    : 'Code only (unavailable)'
                  : item.label,
              muted: item.disabled,
            }))}
          />
        }
        footer={
          <>
            {task.message() ? (
              <TextLine color={theme.color('warning')} wrap="truncate-end">
                {task.message()}
              </TextLine>
            ) : null}
            {task.busy() ? <TextLine color={muted()}>Restoring…</TextLine> : null}
            <KeyHint keys="Enter" label="select · Esc back" />
          </>
        }
      />
    </Show>
  );
}
