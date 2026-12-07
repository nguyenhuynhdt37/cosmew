/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import type {McpCatalogItem, McpManagedServer} from '@cosmew/sdk';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  StudioMetaGrid,
  StudioSection,
  Text,
  TextLine,
  safeText,
  stringCells,
  truncateText,
  wrapText,
  type StudioMetaRow,
} from '../../ui';
import {shortPath} from './import';
import {serverStatus, type ServerStatusKind} from './presentation';

const EMPTY_INTRO = 'Connect extra tools like GitHub, Figma, Playwright, or your database so Cosmew can use them.';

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
      fallback={
        <For each={wrapText(EMPTY_INTRO, Math.max(10, (props.width ?? 200) - 4))}>
          {line => <TextLine>{line.trim()}</TextLine>}
        </For>
      }
    >
      <Box flexDirection="column" minWidth={0}>
        <Text wrap="wrap">
          {`${props.servers.length} ${props.servers.length === 1 ? 'MCP' : 'MCPs'}`}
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

const shortKind = (server: McpManagedServer) => (server.transport === 'http' ? 'Online' : 'Local');
const fullKind = (server: McpManagedServer) => (server.transport === 'http' ? 'Online service' : 'Local tool');

export function ServerLabel(props: {
  server: McpManagedServer;
  nameWidth?: number;
  staged?: boolean;
  compact?: boolean;
}) {
  const theme = useTheme();
  const status = () => serverStatus(props.server);
  const name = () => safeText(props.server.name);
  const padding = () =>
    props.compact ? '' : ' '.repeat(Math.max(0, Math.min(24, props.nameWidth ?? 0) - stringCells(name())));
  return (
    <Text wrap="wrap">
      <Text color={theme.color(status().tone)}>{status().icon}</Text>
      <Text bold color={theme.color('accent')}>{` ${name()}${padding()}`}</Text>
      <Show when={!props.compact}>
        <Text color={theme.color('foregroundMuted')}>{` · ${shortKind(props.server)}`}</Text>
      </Show>
      <Text color={theme.color('foregroundMuted')}> · </Text>
      <Text color={theme.color(props.staged ? 'info' : status().tone)}>
        {props.staged
          ? 'Ready'
          : status().kind === 'connected'
            ? `${props.server.toolCount} ${props.server.toolCount === 1 ? 'tool' : 'tools'}`
            : status().text}
      </Text>
    </Text>
  );
}

const authLabels = {
  'not-required': 'Not required',
  unknown: 'Not checked yet',
  'needs-login': 'Sign-in needed',
  authorized: 'Signed in',
  expired: 'Sign-in expired',
};

const guidance: Record<ServerStatusKind, string> = {
  connected: 'Ready — Cosmew can use these tools in your chats.',
  disabled: 'Turn on to connect and load tools.',
  auth: 'Sign in with your browser or enter an API key.',
  failed: 'Check the issue below or retry connecting.',
  connecting: 'Connecting and loading available tools…',
  stopped: 'Choose Connect to activate this tool.',
};

const oauthIssues = {
  'metadata-unavailable': 'This service uses an API key or manual token instead of automatic browser login.',
  'metadata-invalid': 'Browser login metadata could not be verified. Use an API key if the provider gives one.',
  'client-registration-required': 'This service expects a registered app or an API key.',
  'unsupported-flow': 'Automatic browser login is not supported here. Paste an API key instead.',
  'registration-failed': 'Browser app registration failed. Retry or use an API key.',
  'authorization-failed': 'Browser sign-in did not finish. Try again or paste an API key.',
  'token-exchange-failed': 'Could not finish sign-in. Try signing in again.',
};

export function ProblemLines(props: {server: McpManagedServer}) {
  const theme = useTheme();
  const problem = () => describeMcpProblem(props.server);
  return (
    <Show when={problem()}>
      {item => (
        <Box flexDirection="column" minWidth={0}>
          <TextLine bold color={theme.color('warning')}>
            {`⚠ ${item().title}`}
          </TextLine>
          <Show when={item().explanation}>
            <TextLine>{item().explanation}</TextLine>
          </Show>
          <Show when={item().fixAction && item().fixAction !== 'retry'}>
            <TextLine color={theme.color('foregroundMuted')}>
              {`Quick fix: press ${item().fixAction === 'sign-in' ? 's' : 'e'} (${item().fixLabel})`}
            </TextLine>
          </Show>
        </Box>
      )}
    </Show>
  );
}

export function ServerDetails(props: {
  server: McpManagedServer;
  configPath: string;
  staged?: boolean;
  compact?: boolean;
  inspectorWidth?: number;
  inspectorRows?: number;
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
  const guidanceText = () =>
    props.staged
      ? 'Choose Connect to start using this tool.'
      : status().kind === 'auth' && props.server.auth.method === 'github-pat'
        ? 'Choose Sign in below to enter your GitHub access token.'
        : guidance[status().kind];

  const tallInspector = () => (props.inspectorRows ?? 28) >= 26;

  const inspectorMetaRows = createMemo<StudioMetaRow[]>(() => {
    if (props.inspectorWidth === undefined) return [];
    const server = props.server;
    const currentStatus = status();
    const pkg = server.installation.packageName
      ? `${server.installation.packageName}${server.installation.version ? `@${server.installation.version}` : ''}`
      : '';
    const rows: StudioMetaRow[] = [
      {
        label: 'Status',
        value: `${currentStatus.icon} ${props.staged ? 'Ready to connect' : currentStatus.text}`,
        tone: props.staged ? 'info' : currentStatus.tone,
      },
      {label: 'Transport', value: fullKind(server)},
    ];
    if (server.transport === 'http') {
      if (server.endpoint) rows.push({label: 'Endpoint', value: server.endpoint});
      if (pkg) rows.push({label: 'Package', value: pkg});
      rows.push({label: 'Auth', value: `Account: ${authLabels[server.auth.state]}`, tone: authTone()});
    } else {
      if (server.endpoint) {
        rows.push({label: 'Command', value: server.endpoint});
        if (pkg) rows.push({label: 'Package', value: pkg});
      } else if (pkg) {
        rows.push({label: 'Command', value: pkg});
      }
      const keyringCount = server.env?.filter(item => item.kind === 'keyring').length ?? 0;
      if (keyringCount > 0) {
        rows.push({
          label: 'Auth',
          value: `${keyringCount} ${keyringCount === 1 ? 'key' : 'keys'} in keychain`,
          tone: 'success',
        });
      } else if (tallInspector()) {
        rows.push({label: 'Auth', value: 'Not required', tone: 'foregroundMuted'});
      }
    }
    if (currentStatus.kind === 'disabled') {
      rows.push({label: 'Tools', value: 'Off', tone: 'foregroundMuted'});
    } else if (server.tools.length > 0) {
      rows.push({label: 'Tools', value: `${server.toolCount} available (~${estimate()} tokens)`});
    } else if (server.toolCount > 0 && currentStatus.kind === 'connected') {
      rows.push({label: 'Tools', value: `${server.toolCount} available`});
    } else {
      rows.push({label: 'Tools', value: '0 loaded', tone: 'foregroundMuted'});
    }
    if (props.configPath) {
      rows.push({label: 'Config', value: shortPath(props.configPath), tone: 'foregroundMuted'});
    }
    return rows;
  });

  return (
    <Show
      when={props.inspectorWidth !== undefined ? Math.max(16, props.inspectorWidth) : undefined}
      fallback={
        <Box flexDirection="column" minWidth={0}>
          <Text wrap="wrap">
            <Text color={theme.color('foregroundMuted')}>Status: </Text>
            <Text bold color={theme.color(status().tone)}>
              {`${status().icon} ${props.staged ? 'Ready to connect' : status().text}`}
            </Text>
            <Text color={theme.color('foregroundMuted')}>{` · ${fullKind(props.server)}`}</Text>
          </Text>
          <Show when={props.server.endpoint}>
            {endpoint => (
              <Text wrap="wrap">
                <Text color={theme.color('foregroundMuted')}>Address: </Text>
                <Text>{safeText(endpoint())}</Text>
              </Text>
            )}
          </Show>
          <Show when={props.server.transport === 'http'}>
            <Text wrap="wrap">
              <Text color={theme.color('foregroundMuted')}>Account: </Text>
              <Text color={theme.color(authTone())}>{authLabels[props.server.auth.state]}</Text>
            </Text>
          </Show>
          <Show when={props.server.installation.packageName}>
            {pkg => (
              <Text wrap="wrap">
                <Text color={theme.color('foregroundMuted')}>Package: </Text>
                <Text>{`${pkg()}${props.server.installation.version ? `@${props.server.installation.version}` : ''}`}</Text>
              </Text>
            )}
          </Show>
          <Show when={props.server.tools.length > 0}>
            <TextLine color={theme.color('foregroundMuted')}>
              {`Tools: ${props.server.toolCount} available (~${estimate()} tokens)`}
            </TextLine>
          </Show>
          <TextLine color={theme.color(status().kind === 'connected' ? 'success' : 'info')}>{guidanceText()}</TextLine>
          <Show when={props.server.auth.issue && status().kind !== 'connected' ? props.server.auth.issue : undefined}>
            {issue => <TextLine color={theme.color('foregroundMuted')}>{oauthIssues[issue()]}</TextLine>}
          </Show>
          <ProblemLines server={props.server} />
        </Box>
      }
    >
      {contentWidth => (
        <Box flexDirection="column" minWidth={0}>
          <StudioSection title={props.server.name} width={contentWidth()} divider={tallInspector()} tone="accent">
            <StudioMetaGrid width={contentWidth()} rows={inspectorMetaRows()} />
          </StudioSection>
          <TextLine color={theme.color(status().kind === 'connected' ? 'success' : 'info')}>{guidanceText()}</TextLine>
          <Show when={props.server.auth.issue && status().kind !== 'connected' ? props.server.auth.issue : undefined}>
            {issue => <TextLine color={theme.color('foregroundMuted')}>{oauthIssues[issue()]}</TextLine>}
          </Show>
          <ProblemLines server={props.server} />
        </Box>
      )}
    </Show>
  );
}

export function ServerToolsPreview(props: {
  server: McpManagedServer;
  width: number;
  availableRows?: number;
  maxTools?: number;
  marginTop?: number;
}) {
  const theme = useTheme();
  const contentWidth = () => Math.max(12, Math.floor(props.width));
  const maxVisible = () => {
    if (props.maxTools !== undefined) return Math.max(0, Math.floor(props.maxTools));
    const rows = props.availableRows ?? 24;
    if (rows < 24) return 0;
    if (rows >= 36) return 10;
    if (rows >= 30) return 8;
    return 4;
  };
  const preview = createMemo(() => {
    const tools = props.server.tools;
    const limit = maxVisible();
    if (!tools.length || limit <= 0) return {items: [] as {name: string; desc: string}[], remaining: 0};
    const budget = Math.max(10, contentWidth() - 2);
    const items = tools.slice(0, limit).map(tool => {
      const cleanName = safeText(tool.name).replace(/\r?\n/g, ' ').trim();
      const cleanDesc = safeText(tool.description).replace(/\s+/g, ' ').trim();
      if (!cleanDesc) return {name: truncateText(cleanName, budget), desc: ''};
      const nameCells = stringCells(cleanName);
      const descBudget = budget - nameCells - 3;
      if (descBudget < 10) return {name: truncateText(cleanName, budget), desc: ''};
      return {name: cleanName, desc: ` · ${truncateText(cleanDesc, descBudget)}`};
    });
    return {items, remaining: Math.max(0, tools.length - items.length)};
  });

  return (
    <Show when={preview().items.length > 0}>
      <StudioSection
        title={`Available tools (${props.server.tools.length})`}
        width={contentWidth()}
        marginTop={props.marginTop ?? 1}
      >
        <For each={preview().items}>
          {item => (
            <Text minWidth={0} wrap="truncate-end">
              <Text color={theme.color('accent')}>{'• '}</Text>
              <Text>{item.name}</Text>
              <Show when={item.desc}>{desc => <Text color={theme.color('foregroundMuted')}>{desc()}</Text>}</Show>
            </Text>
          )}
        </For>
        <Show when={preview().remaining > 0}>
          <Text color={theme.color('foregroundMuted')} minWidth={0} wrap="truncate-end">
            {truncateText(`+${preview().remaining} more — press Enter/Tools to inspect`, contentWidth())}
          </Text>
        </Show>
      </StudioSection>
    </Show>
  );
}

export function CatalogInspector(props: {
  catalog: McpCatalogItem;
  installedServer?: McpManagedServer;
  previewName?: string;
  width: number;
  availableRows?: number;
}) {
  const theme = useTheme();
  const contentWidth = () => Math.max(16, Math.floor(props.width));
  const primaryRecipe = () => props.catalog.recipes[0];
  const metaRows = createMemo<StudioMetaRow[]>(() => {
    const recipe = primaryRecipe();
    const recipeCountSuffix = props.catalog.recipes.length > 1 ? ` · ${props.catalog.recipes.length} options` : '';
    const rows: StudioMetaRow[] = [
      {
        label: 'Status',
        value: props.installedServer ? `✔ Installed (${props.installedServer.name})` : 'Available',
        tone: props.installedServer ? 'success' : 'info',
      },
    ];
    if (recipe) {
      rows.push({
        label: 'Type',
        value:
          (recipe.kind === 'remote'
            ? 'Online service (HTTP)'
            : recipe.kind === 'npm'
              ? 'Local npm package'
              : 'Local command (manual)') + recipeCountSuffix,
      });
      if (recipe.kind === 'remote') {
        rows.push({label: 'Endpoint', value: recipe.url});
      } else if (recipe.kind === 'npm') {
        rows.push({label: 'Package', value: `${recipe.packageName}@${recipe.version}`});
      } else {
        rows.push({label: 'Command', value: recipe.suggestedSnippet ?? recipe.reason});
      }
    }
    if (!props.installedServer && props.previewName) {
      rows.push({label: 'Install as', value: props.previewName, tone: 'accent'});
    }
    rows.push({
      label: 'Registry',
      value: props.catalog.registryListed
        ? props.catalog.version
          ? `Official Registry · v${props.catalog.version}`
          : 'Official Registry'
        : 'Popular catalog',
      tone: 'foregroundMuted',
    });
    if (props.catalog.sourceUrl) {
      rows.push({label: 'Website', value: props.catalog.sourceUrl, tone: 'foregroundMuted'});
    }
    return rows;
  });

  const descriptionText = createMemo(() => {
    const raw = safeText(props.catalog.description).trim();
    if (!raw) return '';
    const maxLines = Math.max(3, Math.min(12, (props.availableRows ?? 24) - 14));
    const lines = wrapText(raw, contentWidth())
      .map(line => line.trim())
      .filter(Boolean);
    if (lines.length <= maxLines) return lines.join('\n');
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = truncateText(`${kept[maxLines - 1]}…`, contentWidth());
    return kept.join('\n');
  });

  return (
    <Box flexDirection="column" minWidth={0}>
      <StudioSection title={props.catalog.name} width={contentWidth()} divider tone="accent">
        <StudioMetaGrid width={contentWidth()} rows={metaRows()} />
      </StudioSection>
      <Show when={descriptionText()}>
        {text => (
          <StudioSection title="Description" width={contentWidth()} marginTop={1}>
            <Text minWidth={0} wrap="wrap">
              {text()}
            </Text>
          </StudioSection>
        )}
      </Show>
      <Show when={!props.installedServer && props.previewName}>
        <Box marginTop={1} minWidth={0}>
          <TextLine color={theme.color('info')}>{`Press Enter to add & connect as '${props.previewName}'`}</TextLine>
        </Box>
      </Show>
      <Show when={props.installedServer}>
        <Box marginTop={1} minWidth={0}>
          <TextLine color={theme.color('success')}>Press Enter to view & manage this MCP in Installed</TextLine>
        </Box>
      </Show>
    </Box>
  );
}
