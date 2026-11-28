/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {MCP_OAUTH_ISSUES} from '@cosmew/contracts';
import type {McpManagedServer} from '@cosmew/sdk';
import {useTheme} from '../../contexts/theme';
import {Box, Text, TextLine, safeText, stringCells} from '../../ui';
import {serverStatus, type ServerStatusKind} from './presentation';

export function Overview(props: {servers: McpManagedServer[]}) {
  const theme = useTheme();
  const visible = createMemo(() => {
    const counts: Record<ServerStatusKind, number> = {
      connected: 0,
      auth: 0,
      failed: 0,
      disabled: 0,
      connecting: 0,
      stopped: 0,
    };
    for (const server of props.servers) counts[serverStatus(server).kind]++;
    const summaries = [
      {count: counts.connected, label: 'connected', tone: 'success'},
      {count: counts.auth, label: 'needs sign-in', tone: 'warning'},
      {count: counts.failed, label: 'failed', tone: 'error'},
      {count: counts.disabled, label: 'disabled', tone: 'foregroundMuted'},
      {count: counts.connecting, label: 'connecting', tone: 'info'},
      {count: counts.stopped, label: 'not connected', tone: 'foregroundMuted'},
    ] as const;
    return summaries.filter(item => item.count > 0 || (!props.servers.length && item.label === 'connected'));
  });
  return (
    <Box flexDirection="column" minWidth={0}>
      <TextLine>{`${props.servers.length} ${props.servers.length === 1 ? 'server' : 'servers'}`}</TextLine>
      <Text wrap="wrap">
        <For each={visible()}>
          {(item, index) => (
            <Text>
              {index() ? <Text color={theme.color('foregroundMuted')}> · </Text> : null}
              <Text color={theme.color(item.tone)}>{`${item.count} ${item.label}`}</Text>
            </Text>
          )}
        </For>
      </Text>
      <TextLine color={theme.color('foregroundMuted')}>
        {props.servers.length ? 'User MCP servers' : 'No MCP servers yet. Add a URL or browse the registry.'}
      </TextLine>
    </Box>
  );
}

export function ServerLabel(props: {server: McpManagedServer; nameWidth?: number}) {
  const theme = useTheme();
  const status = () => serverStatus(props.server);
  const name = () => safeText(props.server.name);
  // Pad by terminal cells, never truncate the server's identity.
  const padding = () => ' '.repeat(Math.max(0, Math.min(32, props.nameWidth ?? 0) - stringCells(name())));
  return (
    <Text wrap="wrap">
      <Text color={theme.color(status().tone)}>{status().icon}</Text>
      <Text bold color={theme.color('accent')}>{` ${name()}${padding()}`}</Text>
      <Text
        color={theme.color('foregroundMuted')}
      >{`  ${props.server.transport === 'http' ? 'HTTP' : 'stdio'} · `}</Text>
      <Text color={theme.color(status().tone)}>
        {status().kind === 'connected'
          ? `${props.server.toolCount} ${props.server.toolCount === 1 ? 'tool' : 'tools'}`
          : status().text}
      </Text>
    </Text>
  );
}

const authLabels = {
  'not-required': 'Not required',
  unknown: 'Not checked',
  'needs-login': 'Sign-in required',
  authorized: 'Signed in',
  expired: 'Sign-in expired',
};
const guidance: Record<ServerStatusKind, string> = {
  connected: 'Ready — ask Cosmew to use this server’s tools.',
  disabled: 'Enable this server to connect and discover its tools.',
  auth: 'Authenticate in browser or use a bearer token supplied by the provider.',
  failed: 'Open Connection diagnostics or reconnect to retry.',
  connecting: 'Connecting — wait for tool discovery, then refresh the list.',
  stopped: 'Choose Connect or Reconnect to discover this server’s tools.',
};

export function ServerDetails(props: {server: McpManagedServer; advanced: boolean; configPath: string}) {
  const theme = useTheme();
  const status = () => serverStatus(props.server);
  const authTone = () =>
    ['needs-login', 'expired'].includes(props.server.auth.state)
      ? 'warning'
      : props.server.auth.state === 'authorized'
        ? 'success'
        : 'foregroundMuted';
  return (
    <Box flexDirection="column" minWidth={0}>
      <Text wrap="wrap">
        <Text color={theme.color('foregroundMuted')}>Status: </Text>
        <Text color={theme.color(status().tone)}>{`${status().icon} ${status().text}`}</Text>
        <Text color={theme.color('foregroundMuted')}>
          {` · ${props.server.transport === 'http' ? 'HTTP' : 'stdio'} · User scope`}
        </Text>
      </Text>
      <Show when={props.server.endpoint}>{endpoint => <TextLine>{`Endpoint: ${endpoint()}`}</TextLine>}</Show>
      <Text wrap="wrap">
        <Text color={theme.color('foregroundMuted')}>Authentication: </Text>
        <Text color={theme.color(authTone())}>{authLabels[props.server.auth.state]}</Text>
      </Text>
      <TextLine color={theme.color(status().kind === 'connected' ? 'success' : 'info')}>
        {status().kind === 'auth' && props.server.auth.method === 'github-pat'
          ? 'Use Set GitHub personal access token to connect.'
          : status().kind === 'auth' && props.server.auth.issue
            ? 'Use a bearer token if the provider supplies one. Retry browser sign-in in Advanced settings.'
            : guidance[status().kind]}
      </TextLine>
      <Show when={props.server.auth.issue && status().kind !== 'connected' ? props.server.auth.issue : undefined}>
        {issue => <TextLine color={theme.color('warning')}>{MCP_OAUTH_ISSUES[issue()]}</TextLine>}
      </Show>
      <Show when={props.advanced}>
        <TextLine color={theme.color('foregroundMuted')}>
          {`Source: ${props.server.source} · Installation: ${props.server.installation.state}${props.server.installation.version ? ` @${props.server.installation.version}` : ''}`}
        </TextLine>
        <Show when={props.configPath}>
          {path => <TextLine color={theme.color('foregroundMuted')}>{`Config: ${path()}`}</TextLine>}
        </Show>
        <Show when={props.server.installation.id}>
          <TextLine color={theme.color('foregroundMuted')}>
            Managed installation: remove this server and install a pinned version to replace it. Editing is unavailable.
          </TextLine>
        </Show>
      </Show>
      <Show when={props.server.diagnostic}>
        {diag => <TextLine color={theme.color(status().kind === 'failed' ? 'error' : 'warning')}>{diag()}</TextLine>}
      </Show>
    </Box>
  );
}
