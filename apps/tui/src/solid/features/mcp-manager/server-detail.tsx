/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import {describeMcpProblem} from '../../../core/features/mcp-manager/diagnose';
import {useTheme} from '../../contexts/theme';
import {DialogBody, DialogFrame, KeyHint, TextLine, safeText, wrapText} from '../../ui';
import {OptionList} from '../../ui/option-list';
import {ServerDetails} from './components';
import {buildEditServerForm, type McpForm} from './server-form';

export type McpChoice = {id: string; label: string; content?: JSX.Element | (() => JSX.Element); choose: () => void};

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
  existingNames: () => string[];
  setToolsView: (value: boolean) => void;
  setAdvanced: (value: boolean) => void;
  clearFilter: () => void;
  setCursor: (index: number) => void;
  setMessage: (msg: string) => void;
  setNoticeTone?: (tone: 'info' | 'success' | 'error') => void;
  justAdded: () => readonly string[];
}

export const browserSignInAvailable = (server: McpManagedServer): boolean =>
  !['metadata-unavailable', 'metadata-invalid', 'client-registration-required', 'unsupported-flow'].some(
    issue => issue === server.auth.issue,
  );

export function bearerChoice(server: McpManagedServer, ctx: McpServerActionContext): McpChoice {
  return {
    id: 'credential',
    label: 'Set bearer credential (masked)',
    choose: () =>
      ctx.openForm(
        ['Bearer credential'],
        values =>
          ctx.ask(
            {
              type: 'credentials',
              name: server.name,
              bearer: values[0]!,
              ...(server.endpoint ? {expectedEndpoint: server.endpoint} : {}),
            },
            `Replace secure credential for ${server.name}?`,
          ),
        true,
        undefined,
        {validate: values => (!values[0]?.trim() ? 'Enter a bearer credential.' : undefined)},
      ),
  };
}

export function authenticationChoice(server: McpManagedServer, ctx: McpServerActionContext): McpChoice {
  return {
    id: 'authenticate',
    label:
      server.auth.method === 'github-pat' ? 'Set GitHub personal access token' : 'Sign in (authenticate in browser)',
    choose: () => {
      if (server.auth.method !== 'github-pat') {
        ctx.run({type: 'login', name: server.name});
        return;
      }
      ctx.openForm(
        ['GitHub personal access token'],
        values =>
          ctx.ask({type: 'login', name: server.name, bearer: values[0]!}, `Save GitHub token for ${server.name}?`),
        true,
        undefined,
        {validate: values => (!values[0]?.trim() ? 'Enter a GitHub personal access token.' : undefined)},
      );
    },
  };
}

export function fixMcpProblem(server: McpManagedServer, ctx: McpServerActionContext): void {
  switch (describeMcpProblem(server)?.fixAction) {
    case 'retry':
      ctx.run({type: 'reconnect', name: server.name});
      return;
    case 'sign-in':
      (server.auth.method === 'github-pat' || browserSignInAvailable(server)
        ? authenticationChoice(server, ctx)
        : bearerChoice(server, ctx)
      ).choose();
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

export function buildAdvancedServerChoices(server: McpManagedServer, ctx: McpServerActionContext): McpChoice[] {
  const editCb = {
    openForm: ctx.openForm,
    ask: ctx.ask,
    existingNames: ctx.existingNames,
    setMessage: ctx.setMessage,
    setNoticeTone: ctx.setNoticeTone,
  };
  return [
    ...(server.transport === 'http'
      ? [
          authenticationChoice(server, ctx),
          {id: 'logout', label: 'Log out', choose: () => ctx.run({type: 'logout', name: server.name})},
          ...(server.auth.method === 'github-pat' ? [] : [bearerChoice(server, ctx)]),
          {
            id: 'clear',
            label: 'Clear bearer credential',
            choose: () =>
              ctx.ask(
                {type: 'credentials', name: server.name, bearer: null},
                `Clear secure credential for ${server.name}?`,
              ),
          },
        ]
      : []),
    ...(server.installation.id
      ? []
      : [
          {
            id: 'edit',
            label: server.transport === 'http' ? 'Edit remote endpoint' : 'Replace local executable / arguments',
            choose: () => buildEditServerForm(server, editCb),
          },
        ]),
    {id: 'doctor', label: 'Check connection / diagnostics', choose: () => ctx.run({type: 'doctor', name: server.name})},
    {
      id: 'remove',
      label: 'Remove server',
      choose: () =>
        ctx.ask(
          {type: 'remove', name: server.name},
          [
            `Remove ${server.name}?`,
            'Its saved secrets are deleted from your keychain.',
            server.installation.state === 'ready' || server.installation.state === 'missing'
              ? 'The package Cosmew installed for it is removed too.'
              : '',
            server.transport === 'http' ? 'Cosmew also tries to sign you out of this server.' : '',
          ]
            .filter(Boolean)
            .join(' '),
        ),
    },
  ];
}

export function buildSelectedServerChoices(
  server: McpManagedServer,
  advanced: boolean,
  ctx: McpServerActionContext,
): McpChoice[] {
  if (advanced) return buildAdvancedServerChoices(server, ctx);
  const staged = ctx.justAdded().includes(server.name) && !server.enabled;
  const connection: McpChoice = {
    id: 'reconnect',
    label: staged || server.connection === 'stopped' ? 'Connect' : 'Reconnect',
    choose: () => ctx.run({type: staged ? 'enable' : 'reconnect', name: server.name}),
  };
  const problem = describeMcpProblem(server);
  return [
    ...(staged ? [connection] : []),
    {
      id: 'tools',
      label: `View tools (${server.toolCount})`,
      choose: () => {
        ctx.setToolsView(true);
        ctx.clearFilter();
      },
    },
    ...(!staged
      ? [
          connection,
          {
            id: 'enabled',
            label: server.enabled ? 'Disable' : 'Enable',
            choose: () => ctx.run({type: server.enabled ? 'disable' : 'enable', name: server.name}),
          },
        ]
      : []),
    {
      id: 'values',
      label:
        server.transport === 'http'
          ? `HTTP headers (${server.headers?.length ?? 0})`
          : `Environment variables (${server.env?.length ?? 0})`,
      choose: () => ctx.openValues(),
    },
    ...(problem?.fixLabel && problem.fixAction !== 'sign-in' && problem.fixAction !== 'retry'
      ? [{id: 'fix', label: problem.fixLabel, choose: () => fixMcpProblem(server, ctx)}]
      : []),
    ...(server.transport === 'http' && !staged && problem?.fixAction === 'sign-in'
      ? server.auth.method === 'github-pat'
        ? [authenticationChoice(server, ctx)]
        : [...(browserSignInAvailable(server) ? [authenticationChoice(server, ctx)] : []), bearerChoice(server, ctx)]
      : []),
    {
      id: 'diagnostics',
      label: 'Connection diagnostics',
      choose: () => ctx.run({type: 'doctor', name: server.name}),
    },
    {
      id: 'advanced',
      label: 'Advanced settings',
      choose: () => {
        ctx.setAdvanced(true);
        ctx.setCursor(0);
        ctx.setMessage('');
      },
    },
  ];
}

export function McpServerDetailSection(props: {
  server: McpManagedServer;
  advanced: boolean;
  configPath: string;
  staged: boolean;
  compact: boolean;
  toolsView: boolean;
}) {
  return (
    <>
      <ServerDetails
        server={props.server}
        advanced={props.advanced}
        configPath={props.configPath}
        staged={props.staged}
        compact={props.compact}
      />
      <Show when={props.toolsView && props.server.tools.length === 0}>
        <TextLine>No tools discovered. Go back and connect the server first.</TextLine>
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
}) {
  const theme = useTheme();
  const rows = () => wrapText(safeText(props.summary), props.width - 2).map(line => line.trimEnd());
  return (
    <DialogFrame
      width={props.width}
      header={{title: props.title}}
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
