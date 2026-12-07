/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useTheme} from '../../contexts/theme';
import {DialogBody, DialogFrame, KeyHint, TextLine, safeText, wrapText} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {supportsBrowserSignIn} from './auth-wizard';
import {ServerDetails} from './components';
import {buildEditServerForm, type McpForm} from './server-form';

export type McpChoice = {id: string; label: string; content?: JSX.Element | (() => JSX.Element); choose: () => void};

export const browserSignInAvailable = supportsBrowserSignIn;

export interface McpServerActionContext {
  run: (action: McpManagementAction) => void;
  ask: (action: McpManagementAction, summary: string) => void;
  openForm: (
    labels: string[],
    finish: McpForm['finish'],
    secret?: boolean,
    initial?: string[],
    guidance?: Pick<McpForm, 'hints' | 'validate' | 'suggestName'>,
  ) => void;
  openValues: (key?: string) => void;
  openAuth: (server: McpManagedServer) => void;
  existingNames: () => string[];
  setToolsView: (value: boolean) => void;
  clearFilter: () => void;
  setCursor: (index: number) => void;
  setMessage: (msg: string) => void;
  setNoticeTone?: (tone: 'info' | 'success' | 'error') => void;
  justAdded: () => readonly string[];
}

export function fixMcpProblem(server: McpManagedServer, ctx: McpServerActionContext): void {
  switch (describeMcpProblem(server)?.fixAction) {
    case 'retry':
      ctx.run({type: 'reconnect', name: server.name});
      return;
    case 'sign-in':
      ctx.openAuth(server);
      return;
    case 'values':
      ctx.openValues(/^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1]);
      return;
    case 'endpoint':
      buildEditServerForm(server, {
        openForm: ctx.openForm,
        ask: ctx.ask,
        existingNames: ctx.existingNames,
        setMessage: ctx.setMessage,
        setNoticeTone: ctx.setNoticeTone,
      });
  }
}

export function buildSelectedServerChoices(server: McpManagedServer, ctx: McpServerActionContext): McpChoice[] {
  const staged = ctx.justAdded().includes(server.name) && !server.enabled;
  const problem = describeMcpProblem(server);
  const editCb = {
    openForm: ctx.openForm,
    ask: ctx.ask,
    existingNames: ctx.existingNames,
    setMessage: ctx.setMessage,
    setNoticeTone: ctx.setNoticeTone,
  };
  const missingKey = /^Missing value for (.+)$/i.exec(server.diagnostic ?? '')?.[1];
  const needsSignIn =
    server.transport === 'http' &&
    !staged &&
    (problem?.fixAction === 'sign-in' || ['needs-login', 'expired'].includes(server.auth.state));
  const valueCount = (server.transport === 'http' ? server.headers?.length : server.env?.length) ?? 0;

  const connectChoice: McpChoice = {
    id: 'reconnect',
    label: staged || !server.enabled || server.connection === 'stopped' ? 'Connect now' : 'Reconnect',
    choose: () => ctx.run({type: staged || !server.enabled ? 'enable' : 'reconnect', name: server.name}),
  };
  const toolsChoice: McpChoice = {
    id: 'tools',
    label: `View tools (${server.toolCount})`,
    choose: () => {
      ctx.setToolsView(true);
      ctx.clearFilter();
    },
  };
  const signInChoice: McpChoice = {
    id: 'authenticate',
    label: needsSignIn
      ? server.auth.method === 'github-pat'
        ? 'Sign in with GitHub token…'
        : 'Sign in…'
      : 'Sign in / API key…',
    choose: () => ctx.openAuth(server),
  };

  return [
    ...(needsSignIn ? [signInChoice] : []),
    ...(problem?.fixAction === 'values'
      ? [{id: 'fix', label: `Enter ${missingKey ?? 'missing value'}…`, choose: () => ctx.openValues(missingKey)}]
      : []),
    ...(problem?.fixAction === 'endpoint'
      ? [{id: 'fix-url', label: 'Edit address…', choose: () => buildEditServerForm(server, editCb)}]
      : []),
    ...(staged || server.connection !== 'connected' ? [connectChoice] : []),
    toolsChoice,
    {
      id: 'values',
      label: `${server.transport === 'http' ? 'API keys & headers' : 'API keys & settings'} (${valueCount})`,
      choose: () => ctx.openValues(),
    },
    ...(server.connection === 'connected' ? [connectChoice] : []),
    ...(server.transport === 'http' && !needsSignIn ? [signInChoice] : []),
    ...(server.transport === 'http' && server.auth.state === 'authorized'
      ? [
          {id: 'logout', label: 'Sign out', choose: () => ctx.run({type: 'logout', name: server.name})},
          ...(server.auth.method === 'github-pat'
            ? []
            : [
                {
                  id: 'clear',
                  label: 'Clear saved API key',
                  choose: () =>
                    ctx.ask(
                      {type: 'credentials', name: server.name, bearer: null},
                      `Remove the saved API key for ${server.name}?`,
                    ),
                },
              ]),
        ]
      : []),
    ...(server.installation.id
      ? []
      : [
          {
            id: 'edit',
            label: server.transport === 'http' ? 'Edit web address…' : 'Edit command…',
            choose: () => buildEditServerForm(server, editCb),
          },
        ]),
    {id: 'doctor', label: 'Test connection', choose: () => ctx.run({type: 'doctor', name: server.name})},
    ...(!staged
      ? [
          {
            id: 'enabled',
            label: server.enabled ? 'Turn off' : 'Turn on',
            choose: () => ctx.run({type: server.enabled ? 'disable' : 'enable', name: server.name}),
          },
        ]
      : []),
    {
      id: 'remove',
      label: 'Remove…',
      choose: () =>
        ctx.ask(
          {type: 'remove', name: server.name},
          [
            `Remove ${server.name}?`,
            'Its saved API keys and sign-in tokens are deleted from your keychain.',
            server.transport === 'http' ? 'Cosmew also tries to sign you out of this server.' : '',
            server.installation.state === 'ready' || server.installation.state === 'missing'
              ? 'The managed package installed for it is removed too.'
              : '',
          ]
            .filter(Boolean)
            .join(' '),
        ),
    },
  ];
}

export function McpServerDetailSection(props: {
  server: McpManagedServer;
  configPath: string;
  staged: boolean;
  compact: boolean;
  toolsView: boolean;
}) {
  return (
    <>
      <ServerDetails
        server={props.server}
        configPath={props.configPath}
        staged={props.staged}
        compact={props.compact}
      />
      <Show when={props.toolsView && props.server.tools.length === 0}>
        <TextLine>No tools loaded yet. Go back and choose Connect or Sign in first.</TextLine>
      </Show>
      <TextLine> </TextLine>
    </>
  );
}

export function McpConfirmationDialog(props: {
  width: number;
  title: string;
  summary: string;
  choices: readonly McpChoice[];
  cursor: number;
  onCursorChange: (index: number) => void;
  onClose?: () => void;
}) {
  const theme = useTheme();
  const rows = () => wrapText(safeText(props.summary), props.width - 2).map(line => line.trimEnd());
  return (
    <DialogFrame
      width={props.width}
      header={{title: props.title}}
      onClose={props.onClose}
      subject={
        <TextLine bold color={theme.color('warning')}>
          {rows()[0] ?? ''}
        </TextLine>
      }
      body={
        <DialogBody>
          <TextLine>{rows().slice(1).join('\n')}</TextLine>
        </DialogBody>
      }
      options={<OptionList items={[...props.choices]} cursor={props.cursor} onCursorChange={props.onCursorChange} />}
      footer={<KeyHint keys="Enter" label="select · Esc back" essential />}
    />
  );
}
