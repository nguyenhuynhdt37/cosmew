/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import type {McpManagedServer} from '@cosmew/sdk';
import {useTheme} from '../../contexts/theme';
import {Box, Text, TextLine, safeText, stringCells, wrapText} from '../../ui';
import {serverStatus, type ServerStatusKind} from './presentation';

const EMPTY_INTRO = 'MCP servers give Cosmew extra tools, like GitHub, a browser or a database.';

export function Overview(props: {servers: McpManagedServer[]; width?: number; staged?: readonly string[]}) {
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
    let ready = 0;
    for (const server of props.servers)
      // Just added and waiting for Connect: the row says "Ready to connect", so the summary does too.
      if (!server.enabled && props.staged?.includes(server.name)) ready++;
      else counts[serverStatus(server).kind]++;
    const summaries = [
      {count: counts.connected, label: 'connected', tone: 'success'},
      {count: ready, label: 'ready to connect', tone: 'info'},
      {count: counts.auth, label: 'needs sign-in', tone: 'warning'},
      {count: counts.failed, label: 'failed', tone: 'error'},
      {count: counts.disabled, label: 'disabled', tone: 'foregroundMuted'},
      {count: counts.connecting, label: 'connecting', tone: 'info'},
      {count: counts.stopped, label: 'not connected', tone: 'foregroundMuted'},
    ] as const;
    return summaries.filter(item => item.count > 0);
  });
  return (
    <Show
      when={props.servers.length}
      // Word-wrap here: the native wrap keeps the break's space and indents continuation lines.
      fallback={
        <For each={wrapText(EMPTY_INTRO, Math.max(10, (props.width ?? 200) - 4))}>
          {line => <TextLine>{line.trim()}</TextLine>}
        </For>
      }
    >
      <Box flexDirection="column" minWidth={0}>
        <Text wrap="wrap">
          {`${props.servers.length} ${props.servers.length === 1 ? 'server' : 'servers'}`}
          <For each={visible()}>
            {item => (
              <Text>
                <Text color={theme.color('foregroundMuted')}> · </Text>
                <Text color={theme.color(item.tone)}>{`${item.count} ${item.label}`}</Text>
              </Text>
            )}
          </For>
        </Text>
      </Box>
    </Show>
  );
}

/** Plain words for people who do not know MCP transports. */
const transportLabel = (server: McpManagedServer) => (server.transport === 'http' ? 'Remote' : 'Local');

export function ServerLabel(props: {server: McpManagedServer; nameWidth?: number; staged?: boolean}) {
  const theme = useTheme();
  const status = () => serverStatus(props.server);
  const name = () => safeText(props.server.name);
  // Pad by terminal cells, never truncate the server's identity.
  const padding = () => ' '.repeat(Math.max(0, Math.min(32, props.nameWidth ?? 0) - stringCells(name())));
  return (
    <Text wrap="wrap">
      <Text color={theme.color(status().tone)}>{status().icon}</Text>
      <Text bold color={theme.color('accent')}>{` ${name()}${padding()}`}</Text>
      <Text color={theme.color('foregroundMuted')}>{`  ${transportLabel(props.server)} · `}</Text>
      <Text color={theme.color(props.staged ? 'info' : status().tone)}>
        {props.staged
          ? 'Ready to connect'
          : status().kind === 'connected'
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

const oauthIssues = {
  'metadata-unavailable': 'OAuth metadata is missing or unreachable.',
  'metadata-invalid': 'OAuth metadata failed issuer or resource validation.',
  'client-registration-required': 'This server requires a registered OAuth client.',
  'unsupported-flow': 'This server does not offer a compatible OAuth authorization-code flow.',
  'registration-failed': 'The OAuth server rejected or could not complete client registration.',
  'authorization-failed': 'Browser authorization did not complete. Retry sign-in.',
  'token-exchange-failed': 'The OAuth token exchange failed. Retry sign-in.',
};

export function ProblemLines(props: {server: McpManagedServer}) {
  const theme = useTheme();
  const problem = () => describeMcpProblem(props.server);
  return (
    <Show when={problem()}>
      {item => (
        <>
          <TextLine bold color={theme.color('warning')}>
            {item().title}
          </TextLine>
          <Show when={item().explanation}>
            <TextLine>{item().explanation}</TextLine>
          </Show>
          <Show when={item().fixAction && item().fixAction !== 'retry'}>
            <TextLine color={theme.color('foregroundMuted')}>
              {`${item().fixAction === 'sign-in' ? 's' : 'e'} ${item().fixLabel}`}
            </TextLine>
          </Show>
        </>
      )}
    </Show>
  );
}

export function ServerDetails(props: {
  server: McpManagedServer;
  advanced: boolean;
  configPath: string;
  staged?: boolean;
  compact?: boolean;
}) {
  const theme = useTheme();
  const status = () => serverStatus(props.server);
  const estimate = () =>
    Math.ceil(props.server.tools.reduce((chars, tool) => chars + tool.name.length + tool.description.length, 0) / 4);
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
        <Text
          color={theme.color(status().tone)}
        >{`${status().icon} ${props.staged ? 'Ready to connect' : status().text}`}</Text>
        <Text color={theme.color('foregroundMuted')}>{` · ${transportLabel(props.server)} · User scope`}</Text>
      </Text>
      <Show when={props.compact}>
        <ProblemLines server={props.server} />
      </Show>
      <Show when={props.server.endpoint}>{endpoint => <TextLine>{`Endpoint: ${endpoint()}`}</TextLine>}</Show>
      <Text wrap="wrap">
        <Text color={theme.color('foregroundMuted')}>Authentication: </Text>
        <Text color={theme.color(authTone())}>{authLabels[props.server.auth.state]}</Text>
      </Text>
      <TextLine color={theme.color(status().kind === 'connected' ? 'success' : 'info')}>
        {props.staged
          ? 'Choose Connect to start using this server.'
          : status().kind === 'auth' && props.server.auth.method === 'github-pat'
            ? 'Use Set GitHub personal access token to connect.'
            : status().kind === 'auth' && props.server.auth.issue
              ? 'Use a bearer token if the provider supplies one. Retry browser sign-in in Advanced settings.'
              : guidance[status().kind]}
      </TextLine>
      <Show when={props.server.auth.issue && status().kind !== 'connected' ? props.server.auth.issue : undefined}>
        {issue => <TextLine color={theme.color('warning')}>{oauthIssues[issue()]}</TextLine>}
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
      <Show when={props.server.tools.length > 0}>
        <TextLine
          color={theme.color('foregroundMuted')}
        >{`≈${estimate()} tokens of tool descriptions (estimate)`}</TextLine>
      </Show>
      <Show when={!props.compact}>
        <ProblemLines server={props.server} />
      </Show>
    </Box>
  );
}
