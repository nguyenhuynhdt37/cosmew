/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show} from 'solid-js';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useTerminalSize} from '../../contexts/terminal-size';
import {
  OpenDialogErrorDetails,
  OpenDialogSelect,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
} from '../../ui';
import {supportsBrowserSignIn} from './auth-wizard';
import {buildServerErrorLines} from './components';
import {shortPath} from './import';
import {mcpServerDetailLines, mcpStatusBadge} from './presentation';

export const browserSignInAvailable = supportsBrowserSignIn;

export interface McpConfirmRequest {
  title: string;
  message: string;
  details?: string[];
  confirmLabel: string;
  confirmTone?: 'accent' | 'warning' | 'error';
  defaultFocus?: 'confirm' | 'cancel';
  action: McpManagementAction;
}

export function buildRemoveServerConfirm(server: McpManagedServer): McpConfirmRequest {
  const details = [
    'Its saved API keys and sign-in tokens are deleted from your keychain.',
    server.transport === 'http' ? 'Cosmew also tries to sign you out of this server.' : '',
    server.installation.state === 'ready' || server.installation.state === 'missing'
      ? 'The managed package installed for it is removed too.'
      : '',
  ].filter(Boolean);
  return {
    title: `Remove ${server.name}?`,
    message: `Remove ${server.name} from your MCP configuration?`,
    details,
    confirmLabel: 'Remove',
    confirmTone: 'error',
    defaultFocus: 'cancel',
    action: {type: 'remove', name: server.name},
  };
}

/** Full-viewport OpenCode Server Actions menu (pushed onto dialog stack on Enter). */
export function McpServerActionsView(props: {
  server: McpManagedServer;
  configPath: string;
  staged: boolean;
  pending: boolean;
  width: number;
  embedded?: boolean;
  busy: boolean;
  notice?: OpenDialogStatusNotice;
  onRun: (action: McpManagementAction) => void;
  onConfirm: (request: McpConfirmRequest) => void;
  onOpenTools: () => void;
  onOpenEnv: (initialKey?: string) => void;
  onOpenAuth: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const terminal = useTerminalSize();
  const badge = createMemo(() => mcpStatusBadge(props.server, props.pending));
  const problem = createMemo(() => describeMcpProblem(props.server));
  const missingKey = createMemo(() => /^Missing value for (.+)$/i.exec(props.server.diagnostic ?? '')?.[1]);
  const needsSignIn = createMemo(
    () =>
      props.server.transport === 'http' &&
      !props.staged &&
      (problem()?.fixAction === 'sign-in' || ['needs-login', 'expired'].includes(props.server.auth.state)),
  );
  const valueCount = createMemo(
    () => (props.server.transport === 'http' ? props.server.headers?.length : props.server.env?.length) ?? 0,
  );

  const options = createMemo<readonly OpenDialogSelectOption<string>[]>(() => {
    const server = props.server;
    const prob = problem();
    const list: OpenDialogSelectOption<string>[] = [];

    if (needsSignIn()) {
      list.push({
        value: 'auth-primary',
        title: server.auth.method === 'github-pat' ? 'Sign in with GitHub token…' : 'Sign in / OAuth…',
        description: 'Authenticate via browser OAuth or masked API key',
        footer: 'Required →',
        footerTone: 'warning',
        onSelect: props.onOpenAuth,
      });
    }

    if (prob?.fixAction === 'values') {
      list.push({
        value: 'fix-values',
        title: `Enter ${missingKey() ?? 'missing value'}…`,
        description: prob.explanation,
        footer: 'Fix →',
        footerTone: 'warning',
        onSelect: () => props.onOpenEnv(missingKey()),
      });
    }

    if (prob?.fixAction === 'endpoint' && !server.installation.id) {
      list.push({
        value: 'fix-endpoint',
        title: 'Edit web address…',
        description: prob.explanation,
        footer: 'Fix →',
        footerTone: 'warning',
        onSelect: props.onEdit,
      });
    }

    if (props.staged || server.connection !== 'connected') {
      const connectAction: McpManagementAction = {
        type: props.staged || !server.enabled ? 'enable' : 'reconnect',
        name: server.name,
      };
      list.push({
        value: 'connect',
        title: props.staged || !server.enabled || server.connection === 'stopped' ? 'Connect now' : 'Reconnect',
        description: 'Start connection and discover available tools',
        footer: 'Connect',
        footerTone: 'accent',
        onSelect: () => props.onRun(connectAction),
      });
    }

    list.push({
      value: 'tools',
      title: `Inspect Tools (${server.toolCount})`,
      description: 'Search and read loaded MCP tool schemas',
      footer: server.toolCount > 0 ? `${server.toolCount} ready` : '0 loaded',
      footerTone: server.toolCount > 0 ? 'success' : 'dim',
      onSelect: props.onOpenTools,
    });

    list.push({
      value: 'env',
      title: `Configure Env / Secrets (${valueCount()})`,
      description: server.transport === 'http' ? 'API keys & HTTP headers' : 'API keys & environment variables',
      footer: 'Keychain',
      footerTone: 'dim',
      onSelect: () => props.onOpenEnv(),
    });

    if (server.transport === 'http' && !needsSignIn()) {
      list.push({
        value: 'auth',
        title: 'Auth / OAuth…',
        description: 'Sign in with browser OAuth or save an API key',
        footer: server.auth.state === 'authorized' ? 'Signed in' : 'Auth',
        footerTone: server.auth.state === 'authorized' ? 'success' : 'dim',
        onSelect: props.onOpenAuth,
      });
    }

    if (server.transport === 'http' && server.auth.state === 'authorized') {
      list.push({
        value: 'logout',
        title: 'Sign out',
        description: 'Clear OAuth session and revoke remote access when supported',
        onSelect: () => props.onRun({type: 'logout', name: server.name}),
      });
      if (server.auth.method !== 'github-pat') {
        list.push({
          value: 'clear-key',
          title: 'Clear saved API key',
          description: 'Remove bearer credential stored in your OS keychain',
          footer: 'Keychain',
          footerTone: 'warning',
          onSelect: () =>
            props.onConfirm({
              title: `Clear saved API key for ${server.name}?`,
              message: `Remove the saved API key for ${server.name} from your system keychain?`,
              confirmLabel: 'Clear key',
              confirmTone: 'warning',
              defaultFocus: 'cancel',
              action: {type: 'credentials', name: server.name, bearer: null},
            }),
        });
      }
    }

    if (server.connection === 'connected') {
      list.push({
        value: 'reconnect',
        title: 'Reconnect',
        description: 'Restart connection and refresh available tools',
        onSelect: () => props.onRun({type: 'reconnect', name: server.name}),
      });
    }

    list.push({
      value: 'doctor',
      title: 'Test connection',
      description: 'Run MCP health check and diagnostics',
      onSelect: () => props.onRun({type: 'doctor', name: server.name}),
    });

    if (!server.installation.id) {
      list.push({
        value: 'edit',
        title: 'Edit server',
        description: server.transport === 'http' ? 'Edit web address (URL)' : 'Edit command and arguments',
        onSelect: props.onEdit,
      });
    }

    if (!props.staged) {
      list.push({
        value: 'toggle-enabled',
        title: server.enabled ? 'Disable server' : 'Enable server',
        description: server.enabled ? 'Disconnect and keep saved configuration' : 'Enable and connect this server',
        footer: server.enabled ? 'Off' : 'On',
        footerTone: 'dim',
        onSelect: () => props.onRun({type: server.enabled ? 'disable' : 'enable', name: server.name}),
      });
    }

    list.push({
      value: 'remove',
      title: 'Remove server…',
      description: 'Delete configuration and clear keychain credentials',
      footer: 'Danger',
      footerTone: 'error',
      onSelect: () => props.onConfirm(buildRemoveServerConfirm(server)),
    });

    return list;
  });

  const subtitle = () =>
    [
      props.server.source === 'plugin' ? 'Plugin' : undefined,
      props.server.transport === 'http' ? 'HTTP' : 'stdio',
      badge().text,
    ]
      .filter(Boolean)
      .join(' · ');

  return (
    <OpenDialogSelect
      width={props.width}
      embedded={props.embedded}
      filterable={false}
      isActive={!props.busy}
      title={props.server.name}
      subtitle={subtitle()}
      closeLabel="esc back"
      options={options()}
      notice={props.notice}
      detailLines={() =>
        mcpServerDetailLines(props.server, props.configPath, {
          staged: props.staged,
          compactHeight: (terminal().rows ?? 24) <= 16,
        })
      }
      onClose={props.onClose}
    />
  );
}

/** Full-viewport OpenDialogErrorDetails view for failed MCP servers with direct retry/env/auth shortcuts. */
export function McpServerErrorView(props: {
  server: McpManagedServer;
  configPath: string;
  width: number;
  embedded?: boolean;
  busy: boolean;
  progress?: string;
  notice?: string;
  noticeTone?: 'info' | 'success' | 'error';
  onRetry: () => void;
  onOpenEnv: (initialKey?: string) => void;
  onOpenAuth: () => void;
  onOpenActions: () => void;
  onClose: () => void;
}) {
  const missingKey = createMemo(() => /^Missing value for (.+)$/i.exec(props.server.diagnostic ?? '')?.[1]);
  const formatted = createMemo(() =>
    buildServerErrorLines(props.server, props.configPath, {
      progress: props.progress,
      notice: props.notice,
      noticeTone: props.noticeTone,
    }),
  );

  const actions = createMemo<readonly OpenDialogErrorAction[]>(() => [
    {
      id: 'retry',
      title: 'retry',
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      tone: 'accent',
      disabled: props.busy,
      onTrigger: props.onRetry,
    },
    {
      id: 'env',
      title: 'env',
      keybind: 'ctrl+e',
      chord: 'ctrl+e',
      disabled: props.busy,
      onTrigger: () => props.onOpenEnv(missingKey()),
    },
    ...(props.server.transport === 'http'
      ? [
          {
            id: 'auth',
            title: 'sign in',
            keybind: 'ctrl+l',
            chord: 'ctrl+l',
            tone: 'warning' as const,
            disabled: props.busy,
            onTrigger: props.onOpenAuth,
          },
        ]
      : []),
    {
      id: 'actions',
      title: 'actions',
      keybind: 'ctrl+a',
      chord: 'ctrl+a',
      disabled: props.busy,
      onTrigger: props.onOpenActions,
    },
  ]);

  const subtitle = () =>
    [props.server.source === 'plugin' ? 'Plugin' : undefined, props.server.transport === 'http' ? 'HTTP' : 'stdio']
      .filter(Boolean)
      .join(' · ');

  return (
    <OpenDialogErrorDetails
      width={props.width}
      embedded={props.embedded}
      isActive={!props.busy}
      title={`MCP server: ${props.server.name}`}
      subtitle={subtitle()}
      summary={formatted().summary}
      summaryTone="error"
      lines={formatted().lines}
      actions={actions()}
      onClose={props.onClose}
    />
  );
}

/** Full-viewport searchable tools list for an MCP server with full-description inspection via OpenDialogErrorDetails. */
export function McpServerToolsView(props: {
  server: McpManagedServer;
  width: number;
  embedded?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  onClose: () => void;
}) {
  const [inspected, setInspected] = createSignal<{name: string; description: string}>();

  const options = createMemo<readonly OpenDialogSelectOption<string>[]>(() =>
    props.server.tools.map(tool => ({
      id: `tool:${tool.name}`,
      value: tool.name,
      title: tool.name,
      description: tool.description || 'No description provided.',
      searchText: `${tool.name} ${tool.description}`,
      detail: [tool.name, tool.description || 'No description provided.'],
      onSelect: () => setInspected(tool),
    })),
  );

  return (
    <Show
      when={!inspected()}
      fallback={
        <OpenDialogErrorDetails
          width={props.width}
          embedded={props.embedded}
          title={inspected()!.name}
          subtitle={`${props.server.name} · Tool`}
          summary={inspected()!.name}
          summaryTone="accent"
          lines={[inspected()!.description || 'No description provided.']}
          onClose={() => setInspected(undefined)}
        />
      }
    >
      <OpenDialogSelect
        width={props.width}
        embedded={props.embedded}
        title={`${props.server.name} · Tools`}
        subtitle={`${props.server.tools.length} tools`}
        placeholder={`Search ${props.server.name} tools…`}
        closeLabel="esc back"
        options={options()}
        emptyText="No tools loaded yet. Go back and connect or sign in first."
        selectLabel="inspect"
        readClipboard={props.readClipboard}
        onClose={props.onClose}
      />
    </Show>
  );
}

/** Full-viewport viewer for all MCP configuration problems without truncation. */
export function McpProblemsView(props: {
  problems: readonly string[];
  configPath: string;
  width: number;
  embedded?: boolean;
  busy: boolean;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const lines = createMemo<readonly OpenDialogErrorLine[]>(() => [
    ...props.problems.map((problem, index) => ({
      text: `${index + 1}. ${problem}`,
      tone: 'warning' as const,
    })),
    ...(props.configPath ? [{text: ''}, {text: `Config: ${shortPath(props.configPath)}`}] : []),
  ]);

  return (
    <OpenDialogErrorDetails
      width={props.width}
      embedded={props.embedded}
      isActive={!props.busy}
      title="MCP configuration issues"
      subtitle={`${props.problems.length} ${props.problems.length === 1 ? 'issue' : 'issues'}`}
      summary={`Found ${props.problems.length} configuration ${props.problems.length === 1 ? 'issue' : 'issues'}`}
      summaryTone="warning"
      lines={lines()}
      actions={[
        {
          id: 'refresh',
          title: 'refresh',
          keybind: 'ctrl+r',
          chord: 'ctrl+r',
          disabled: props.busy,
          onTrigger: props.onRefresh,
        },
      ]}
      onClose={props.onClose}
    />
  );
}
