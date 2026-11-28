/** @jsxImportSource react */
import {useState} from 'react';
import {Box, Text} from '../../render';
import {MouseRow} from '../../ui/mouse-row';
import {useMouseTarget} from '../../hooks/use-terminal-wheel';
import type {RewindScope} from '@cosmew/sdk';
import {useFutrynClient, useKeybindings, useKeymap, useTextInput} from '../../hooks';
import {useOverlay} from '../../core';
import {useTheme} from '../../theme';
import {OptionList, Panel, TextLine, safeText, useUiTheme} from '../../ui';
import {useDialogRows} from '../../ui/dialog-layout';
import {useDialogRefresh, useDialogSize, useDialogTask, type DialogProps} from '../picker';
import {mcpRowText, rewindRows} from './logic';
export * from './logic';
import {McpManagerDialog} from '../mcp-manager';
export function McpDialog(props: DialogProps) {
  return <McpManagerDialog {...props} fallback={<LegacyMcpDialog {...props} />} />;
}
/** Read-only metadata: no endpoint, environment or header values cross the snapshot. */
function LegacyMcpDialog(props: DialogProps) {
  const client = useFutrynClient();
  useDialogRefresh();
  const {color} = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const report = client.mcpServers();
  const servers = [...report.servers].sort((a, b) => a.source.localeCompare(b.source));
  const availableRows = useDialogRows();
  const listRows = Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows ?? 24) - 8) / 2)));
  const [cursor, setCursor] = useState(0);
  const [detail, setDetail] = useState(false);
  useKeymap({
    previous: () => {
      setCursor(n => Math.max(0, n - 1));
      setDetail(false);
    },
    next: () => {
      // Keep the cursor valid while an initially empty report is refreshed asynchronously.
      setCursor(n => Math.max(0, Math.min(report.servers.length - 1, n + 1)));
      setDetail(false);
    },
    submit: () => setDetail(v => !v),
  });
  const listMouseRef = useMouseTarget(event => {
    if ('direction' in event) {
      setCursor(n => Math.max(0, Math.min(servers.length - 1, n + event.direction)));
      setDetail(false);
    }
  }, servers.length > 0);
  const muted = color('foregroundMuted');
  const first = Math.max(0, cursor - listRows + 1);
  const selected = servers[cursor];
  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        MCP servers
      </Text>
      <TextLine>{`${report.servers.length} servers`}</TextLine>
      {report.servers.length === 0 ? <TextLine>No servers configured.</TextLine> : null}
      <Box ref={listMouseRef} flexDirection="column">
        {servers.slice(first, first + listRows).map((server, index) => (
          <MouseRow
            key={`${server.source}:${server.name}`}
            flexDirection="column"
            onHighlight={() => {
              setCursor(first + index);
              setDetail(false);
            }}
          >
            {index === 0 || servers[first + index - 1]?.source !== server.source ? (
              <TextLine color={muted}>{server.source || 'Unknown source'}</TextLine>
            ) : null}
            <OptionList
              width={size.width - 4}
              cursor={cursor === first + index ? 0 : -1}
              items={[
                {
                  id: server.name,
                  label: mcpRowText({name: server.name, state: server.status, tools: server.toolCount}),
                  numbered: false,
                },
              ]}
            />
          </MouseRow>
        ))}
      </Box>
      {detail && selected ? <TextLine color={muted}>{`Source: ${selected.source}`}</TextLine> : null}
      <TextLine color={muted}>Project files are not started.</TextLine>
      {!report.supported.stdioManagement ? <TextLine color={muted}>Stdio management: Not implemented</TextLine> : null}
      {!report.supported.oauthManagement ? <TextLine color={muted}>OAuth management: Not implemented</TextLine> : null}
      <TextLine color={muted}>↑/↓ to navigate · Enter to view · Esc to close</TextLine>
    </Panel>
  );
}
export function HooksDialog(props: DialogProps) {
  const client = useFutrynClient();
  useDialogRefresh();
  const {color} = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const snapshot = client.hooks();
  const muted = color('foregroundMuted');
  const warn = color('warning');
  const hooks = snapshot.hooks;
  const availableRows = useDialogRows();
  const listRows = Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows ?? 24) - 10) / 2)));
  const [cursor, setCursor] = useState(0);
  useKeymap({
    previous: () => setCursor(n => Math.max(0, n - 1)),
    next: () => setCursor(n => Math.max(0, Math.min(Math.max(0, hooks.length - 1), n + 1))),
  });
  const listMouseRef = useMouseTarget(event => {
    if ('direction' in event) {
      setCursor(n => Math.max(0, Math.min(Math.max(0, hooks.length - 1), n + event.direction)));
    }
  }, hooks.length > 0);
  const first = Math.max(0, cursor - listRows + 1);
  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        Hooks
      </Text>
      <TextLine>
        {snapshot.supported
          ? `${hooks.length} active hook${hooks.length === 1 ? '' : 's'} · ${snapshot.enabled === false ? 'paused' : 'active'}`
          : 'Not implemented'}
      </TextLine>
      {!snapshot.supported ? (
        <>
          <TextLine>No hooks configured.</TextLine>
          <TextLine color={muted}>Hook execution is not supported by this backend.</TextLine>
        </>
      ) : null}
      {snapshot.supported && snapshot.disabledReason ? (
        <TextLine color={warn}>{safeText(snapshot.disabledReason)}</TextLine>
      ) : null}
      {snapshot.supported && (snapshot.untrustedPendingCount ?? 0) > 0 ? (
        <TextLine color={warn}>
          {`${snapshot.untrustedPendingCount} repository hook${snapshot.untrustedPendingCount === 1 ? '' : 's'} ignored until trusted in /permissions.`}
        </TextLine>
      ) : null}
      {snapshot.supported && hooks.length === 0 ? (
        <TextLine color={muted}>
          No active hooks configured. Configure hooks in ~/.cosmew/settings.json or .cosmew/settings.json.
        </TextLine>
      ) : null}
      {hooks.length > 0 ? (
        <Box ref={listMouseRef} flexDirection="column">
          {hooks.slice(first, first + listRows).map((hook, index) => {
            const label = `[${hook.scope}] ${hook.event}${hook.matcher ? ` (${hook.matcher})` : ''} · ${Math.round(hook.timeoutMs / 1000)}s`;
            return (
              <MouseRow
                key={`${hook.scope}:${hook.event}:${hook.matcher ?? '*'}:${first + index}`}
                flexDirection="column"
                onHighlight={() => setCursor(first + index)}
              >
                <OptionList
                  width={size.width - 4}
                  cursor={cursor === first + index ? 0 : -1}
                  items={[{id: String(first + index), label: safeText(label), numbered: false}]}
                />
                <TextLine color={muted}>{`  ${safeText(hook.command)}`}</TextLine>
              </MouseRow>
            );
          })}
        </Box>
      ) : null}
      <TextLine color={muted}>
        {hooks.length > 0 ? '↑/↓ to navigate · Esc to close' : 'Hooks never grant permissions · Esc to close'}
      </TextLine>
    </Panel>
  );
}

export function PluginsDialog(props: DialogProps) {
  const client = useFutrynClient();
  useDialogRefresh();
  const {color} = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const task = useDialogTask();
  const snapshot = client.plugins();
  const plugins = snapshot.plugins;
  const muted = color('foregroundMuted');
  const warn = color('warning');
  const ok = color('success');
  const availableRows = useDialogRows();
  const listRows = Math.max(1, Math.min(size.visibleRows, Math.floor(((availableRows ?? 24) - 12) / 2)));
  const [cursor, setCursor] = useState(0);
  const [feedback, setFeedback] = useState<string | null>(null);
  const clampedCursor = Math.min(cursor, Math.max(0, plugins.length - 1));
  const selected = plugins[clampedCursor];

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
    next: () => setCursor(n => Math.max(0, Math.min(Math.max(0, plugins.length - 1), n + 1))),
  });
  useTextInput((input, key) => {
    if (
      task.busy ||
      !snapshot.supported ||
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
    if ((lower === 'e' || input === ' ') && selected) {
      runAction({type: selected.enabled ? 'disable' : 'enable', id: selected.id});
    } else if (lower === 't' && selected) {
      if (selected.trustState === 'trusted') runAction({type: 'revoke', id: selected.id});
      else if (selected.contentHash && (selected.trustState === 'untrusted' || selected.trustState === 'trust-changed'))
        runAction({type: 'trust', id: selected.id, hash: selected.contentHash});
    } else if (lower === 'x' && selected) {
      runAction({type: 'uninstall', id: selected.id});
    } else if (lower === 'r') {
      runAction({type: 'reload'});
    }
  });
  const listMouseRef = useMouseTarget(event => {
    if ('direction' in event) {
      setCursor(n => Math.max(0, Math.min(Math.max(0, plugins.length - 1), n + event.direction)));
    }
  }, plugins.length > 0);
  const first = Math.max(0, clampedCursor - listRows + 1);

  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        Plugins
      </Text>
      <TextLine>
        {snapshot.supported
          ? `${plugins.length} installed${snapshot.untrustedCount ? ` · ${snapshot.untrustedCount} awaiting SHA-256 trust` : ''}`
          : 'Not implemented'}
      </TextLine>
      {snapshot.supported && snapshot.directory ? (
        <TextLine color={muted}>{safeText(snapshot.directory)}</TextLine>
      ) : null}
      {feedback ? <TextLine color={ok}>{safeText(feedback)}</TextLine> : null}
      {snapshot.supported && plugins.length === 0 ? (
        <TextLine color={muted}>
          No plugins installed. Run /plugin install &lt;path&gt; or `cosmew plugin install &lt;path&gt;`.
        </TextLine>
      ) : null}
      {plugins.length > 0 ? (
        <Box ref={listMouseRef} flexDirection="column">
          {plugins.slice(first, first + listRows).map((plugin, index) => {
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
              <MouseRow key={plugin.id} flexDirection="column" onHighlight={() => setCursor(first + index)}>
                <OptionList
                  width={size.width - 4}
                  cursor={clampedCursor === first + index ? 0 : -1}
                  items={[{id: plugin.id, label: safeText(label), numbered: false}]}
                />
                <TextLine color={muted}>
                  {`  ${safeText(counts || 'empty')} · sha256:${plugin.contentHash ? plugin.contentHash.slice(0, 12) : 'invalid'}`}
                </TextLine>
              </MouseRow>
            );
          })}
        </Box>
      ) : null}
      {selected && selected.grants.length > 0 ? (
        <Box flexDirection="column">
          <TextLine color={selected.trustState === 'trusted' ? muted : warn}>
            {selected.trustState === 'trusted'
              ? 'Approved execution grants:'
              : 'Pending execution grants (press t to trust):'}
          </TextLine>
          {selected.grants.slice(0, 4).map((grant, i) => (
            <TextLine key={`${selected.id}:grant:${i}`} color={muted}>
              {`  [${grant.kind}] ${safeText(grant.summary)}`}
            </TextLine>
          ))}
        </Box>
      ) : null}
      {selected?.diagnostics.length ? <TextLine color={warn}>{safeText(selected.diagnostics[0]!)}</TextLine> : null}
      <TextLine color={muted}>
        {task.busy
          ? 'Updating plugins…'
          : '↑/↓ navigate · e/Space toggle · t trust/revoke · x uninstall · r reload · Esc close'}
      </TextLine>
    </Panel>
  );
}
/** SDK owns restore policy, conflict checks, dispatcher writes and conversation forks. */
export function RewindDialog({onCancel, ...props}: DialogProps & {onCancel?: () => void}) {
  const client = useFutrynClient();
  const router = useOverlay();
  const task = useDialogTask();
  useDialogRefresh();
  const {color} = useTheme();
  const ui = useUiTheme();
  const size = useDialogSize(props);
  const checkpoints = client.checkpoints();
  const availableRows = useDialogRows();
  const rows = rewindRows(checkpoints);
  const [cursor, setCursor] = useState(rows.length);
  const [confirm, setConfirm] = useState(false);
  const [scopeCursor, setScopeCursor] = useState(0);
  const [summaryFocus, setSummaryFocus] = useState(false);
  const [instructions, setInstructions] = useState('');
  const checkpointMouseRef = useMouseTarget(
    event => {
      if ('direction' in event) setCursor(n => Math.max(0, Math.min(rows.length, n + event.direction)));
    },
    !task.busy && !confirm && !summaryFocus,
  );
  const max = rows.length;
  const at = Math.min(cursor, max);
  const checkpoint = checkpoints[at];
  const scopes: {scope: RewindScope | 'cancel'; label: string; disabled?: boolean}[] = [
    {
      scope: 'both',
      label: `Restore code and conversation${checkpoint?.restorable ? '' : ' (unavailable: no code restore)'}`,
      disabled: !checkpoint?.restorable,
    },
    {scope: 'conversation', label: 'Restore conversation only'},
    {
      scope: 'code',
      label: `Restore code only${checkpoint?.restorable ? '' : ' (unavailable: no code restore)'}`,
      disabled: !checkpoint?.restorable,
    },
    {scope: 'summarize', label: 'Summarize from here'},
    {scope: 'cancel', label: 'Never mind'},
  ];
  const activate = () => {
    if (task.busy) return;
    if (!checkpoint) {
      task.setMessage('Nothing to rewind to.');
      return;
    }
    if (!confirm) {
      setScopeCursor(checkpoint.restorable ? 0 : 1);
      setConfirm(true);
      return;
    }
    const choice = scopes[scopeCursor];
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
    if (scope === 'summarize' && !summaryFocus) {
      setSummaryFocus(true);
      task.setMessage('');
      return;
    }
    void task.run(async signal => {
      const result = await client.rewind(
        {checkpointId: checkpoint.id, scope, ...(scope === 'summarize' ? {instructions} : {})},
        signal,
      );
      if (!result.restored) {
        task.setMessage(`Restore failed${result.code ? `: ${result.code}` : '.'}`);
        return;
      }
      router.close();
    });
  };
  useKeybindings({
    MessageSelector: {
      'rewind:previous': () =>
        summaryFocus ? undefined : confirm ? setScopeCursor(n => Math.max(0, n - 1)) : setCursor(Math.max(0, at - 1)),
      'rewind:next': () =>
        summaryFocus
          ? undefined
          : confirm
            ? setScopeCursor(n => Math.min(scopes.length - 1, n + 1))
            : setCursor(Math.min(max, at + 1)),
      'rewind:first': () => (summaryFocus ? undefined : confirm ? setScopeCursor(0) : setCursor(0)),
      'rewind:last': () => (summaryFocus ? undefined : confirm ? setScopeCursor(scopes.length - 1) : setCursor(max)),
      'rewind:accept': activate,
      'rewind:cancel': () => {
        if (task.busy) router.close();
        else if (summaryFocus) setSummaryFocus(false);
        else if (confirm) setConfirm(false);
        else if (onCancel) onCancel();
        else router.close();
      },
    },
  });
  useTextInput((input, key) => {
    if (
      !summaryFocus ||
      task.busy ||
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
    if (key.backspace || key.delete) setInstructions(s => Array.from(s).slice(0, -1).join(''));
    else if (input) setInstructions(s => (s + safeText(input).replace(/\n/g, ' ')).slice(0, 4000));
  });
  const muted = color('foregroundMuted');
  const room = Math.max(1, Math.min(Math.floor(size.visibleRows / 2), Math.floor(((availableRows ?? 24) - 6) / 2)));
  const first = Math.max(0, Math.min(at - room + 1, max - room));
  return (
    <Panel width={size.width}>
      <Text bold color={ui.color('rule')}>
        Rewind
      </Text>
      <TextLine>Restore the code and/or conversation to the point before…</TextLine>
      {summaryFocus ? (
        <>
          <TextLine>Summarize from this checkpoint onward into a new conversation.</TextLine>
          <TextLine color={muted}>Optional focus (leave blank for a general handoff):</TextLine>
          <TextLine>{`${instructions}▏`}</TextLine>
        </>
      ) : confirm ? (
        <>
          <TextLine>{checkpoint?.text || checkpoint?.prompt || ''}</TextLine>
          <TextLine color={muted}>Shell, MCP and subagent changes are not restored.</TextLine>
          <OptionList
            width={size.width - 4}
            cursor={scopeCursor}
            onCursorChange={setScopeCursor}
            isActive={!task.busy}
            items={scopes.map(item => ({id: item.scope, label: item.label, muted: item.disabled}))}
          />
        </>
      ) : (
        <>
          <Box ref={checkpointMouseRef} flexDirection="column">
            {rows.slice(first, first + room).map((row, index) => (
              <MouseRow
                key={row.id}
                flexDirection="column"
                onHighlight={() => setCursor(first + index)}
                isActive={!task.busy}
              >
                <Text
                  wrap="truncate-end"
                  color={first + index === at ? ui.color('selected') : undefined}
                >{`${first + index === at ? '❯' : ' '} ${row.prompt}`}</Text>
                <Text wrap="truncate-end" color={muted}>{`    ${row.detail}`}</Text>
              </MouseRow>
            ))}
            <MouseRow onHighlight={() => setCursor(max)} isActive={!task.busy}>
              <OptionList
                width={size.width - 4}
                cursor={at === max ? 0 : -1}
                items={[{id: 'current', label: '(current)', numbered: false}]}
              />
            </MouseRow>
          </Box>
        </>
      )}
      {task.message ? <TextLine color={color('warning')}>{task.message}</TextLine> : null}
      {task.busy ? <TextLine color={muted}>{summaryFocus ? 'Summarizing…' : 'Restoring…'}</TextLine> : null}
      <TextLine color={muted}>Enter to continue · Esc to cancel</TextLine>
    </Panel>
  );
}
