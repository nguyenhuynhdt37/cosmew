/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, onCleanup, Switch} from 'solid-js';
import {MCP_OAUTH_ISSUES} from '@cosmew/contracts';
import {McpManagementError, type McpManagedServer, type McpManagerSnapshot} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {OpenDialogPrompt, OpenDialogSelect, type OpenDialogSelectOption, type OpenDialogStatusNotice} from '../../ui';
import {setupError, useSetupTask} from './setup-ui';

const UNSUPPORTED_OAUTH_MESSAGES = [
  MCP_OAUTH_ISSUES['metadata-unavailable'],
  MCP_OAUTH_ISSUES['metadata-invalid'],
  MCP_OAUTH_ISSUES['client-registration-required'],
  MCP_OAUTH_ISSUES['unsupported-flow'],
  MCP_OAUTH_ISSUES['registration-failed'],
];

export const supportsBrowserSignIn = (server: McpManagedServer): boolean =>
  server.auth.method !== 'github-pat' &&
  !['metadata-unavailable', 'metadata-invalid', 'client-registration-required', 'unsupported-flow'].some(
    issue => issue === server.auth.issue,
  );

type AuthStage = 'choose' | 'browser' | 'token';

export interface AuthWizardProps {
  server: McpManagedServer;
  width: number;
  embedded?: boolean;
  autoTriggered?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onDone: (message?: string) => void;
  onBack: () => void;
}

/** Unified OpenCode sign-in flow: browser OAuth when supported with seamless masked API key / PAT fallback. */
export function AuthWizard(props: AuthWizardProps) {
  const client = useClient();
  const task = useSetupTask();
  const browserSupported = () => supportsBrowserSignIn(props.server);
  const [stage, setStage] = createSignal<AuthStage>(browserSupported() ? 'choose' : 'token');
  const [canReturnToChoose, setCanReturnToChoose] = createSignal(browserSupported());
  const [token, setToken] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [noticeTone, setNoticeTone] = createSignal<'info' | 'warning' | 'error'>('info');

  let mounted = true;
  let browserAbort: AbortController | undefined;
  let cancelReason: 'switch-to-token' | 'user-cancel' | undefined;

  const stopBrowserWait = (reason: 'switch-to-token' | 'user-cancel') => {
    cancelReason = reason;
    browserAbort?.abort();
    browserAbort = undefined;
  };

  onCleanup(() => {
    mounted = false;
    cancelReason = 'user-cancel';
    browserAbort?.abort();
  });

  const startBrowserLogin = () => {
    stopBrowserWait('user-cancel');
    cancelReason = undefined;
    setNotice('');
    setNoticeTone('info');
    setStage('browser');

    const controller = new AbortController();
    browserAbort = controller;

    void client
      .manageMcp({type: 'login', name: props.server.name}, controller.signal)
      .then(result => {
        if (!mounted || controller.signal.aborted) return;
        browserAbort = undefined;
        props.onSnapshot(result.snapshot);
        props.onDone(`Signed in to ${props.server.name}.`);
      })
      .catch(async error => {
        if (!mounted) return;
        if (controller.signal.aborted) {
          if (cancelReason === 'switch-to-token') return;
          if (cancelReason === 'user-cancel') {
            setNotice('Browser sign-in cancelled. Choose another option or try again.');
            setNoticeTone('info');
            setStage('choose');
          }
          return;
        }
        browserAbort = undefined;
        const message = setupError(error, 'Browser sign-in did not complete.');
        const latest = await client.mcpManager().catch(() => undefined);
        if (!mounted) return;
        if (latest) props.onSnapshot(latest);
        const refreshed = latest?.servers.find(item => item.name === props.server.name) ?? props.server;
        const shouldFallbackToToken =
          !supportsBrowserSignIn(refreshed) ||
          UNSUPPORTED_OAUTH_MESSAGES.some(issue => message.includes(issue)) ||
          /personal access token/i.test(message);

        if (shouldFallbackToToken) {
          setCanReturnToChoose(false);
          setNoticeTone('warning');
          setNotice(`Browser sign-in isn’t available for ${props.server.name}. Paste an API key or token below.`);
          setStage('token');
          return;
        }
        setNoticeTone('error');
        setNotice(message);
        setStage('choose');
      });
  };

  const openTokenStage = (fromBrowser = false) => {
    if (fromBrowser) stopBrowserWait('switch-to-token');
    setNotice('');
    setNoticeTone('info');
    setStage('token');
  };

  const cancelBrowserWait = () => {
    stopBrowserWait('user-cancel');
    setNotice('Browser sign-in cancelled.');
    setNoticeTone('info');
    setStage('choose');
  };

  const submitToken = (raw: string) => {
    const trimmed = raw.trim();
    setToken(raw);
    if (!trimmed) {
      setNoticeTone('error');
      setNotice('Paste an API key or access token first.');
      return;
    }
    setNotice('');
    const server = props.server;
    const action =
      server.auth.method === 'github-pat'
        ? ({type: 'login', name: server.name, bearer: trimmed} as const)
        : ({
            type: 'credentials',
            name: server.name,
            bearer: trimmed,
            ...(server.endpoint ? {expectedEndpoint: server.endpoint} : {}),
          } as const);

    task.run(async (signal, owner) => {
      try {
        const result = await client.manageMcp(action, signal);
        if (owner.aborted) return;
        props.onSnapshot(result.snapshot);
        const updated = result.snapshot.servers.find(item => item.name === server.name);
        props.onDone(
          updated?.connection === 'connected'
            ? `Saved API key and connected ${server.name}.`
            : `Saved API key for ${server.name}.`,
        );
      } catch (error) {
        if (owner.aborted) return;
        if (signal.aborted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (owner.aborted) return;
          if (latest) props.onSnapshot(latest);
          setNoticeTone('info');
          setNotice('Save cancelled. Try again when ready.');
        } else {
          setNoticeTone('error');
          setNotice(
            error instanceof McpManagementError
              ? setupError(error, 'Could not save the API key.')
              : 'Could not save the API key. Check the value and try again.',
          );
        }
      }
    });
  };

  const chooseOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'browser',
      title: 'Sign in with browser (recommended)',
      description: 'Open OAuth authorization in your web browser',
      footer: 'OAuth',
      footerTone: 'accent',
      onSelect: startBrowserLogin,
    },
    {
      value: 'token',
      title: 'Enter an API key or token…',
      description: 'Masked input locked in your OS keychain',
      footer: 'Keychain',
      footerTone: 'dim',
      onSelect: () => openTokenStage(false),
    },
    {
      value: 'later',
      title: 'Later',
      description: 'Return to MCP servers without signing in',
      onSelect: props.onBack,
    },
  ]);

  const browserOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'use-token',
      title: 'Use an API key or token instead',
      description: 'Stop browser wait and paste a token securely',
      onSelect: () => openTokenStage(true),
    },
    {
      value: 'cancel-browser',
      title: 'Cancel sign-in',
      description: 'Return to sign-in methods',
      onSelect: cancelBrowserWait,
    },
  ]);

  const chooseNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (notice()) return {text: notice(), tone: noticeTone()};
    if (props.autoTriggered) {
      return {
        text: `Added ${props.server.name}! Finish signing in below to turn on its tools.`,
        tone: 'success',
      };
    }
    return undefined;
  });

  const tokenDescription = createMemo<string[]>(() => {
    const lines: string[] = [];
    if (notice() && noticeTone() !== 'error') {
      lines.push(notice());
    } else if (props.autoTriggered) {
      lines.push(`Added ${props.server.name}! Paste your key below to finish connecting.`);
    }
    lines.push(
      props.server.auth.method === 'github-pat'
        ? 'Paste a GitHub personal access token (PAT). Cosmew masks it and locks it in your system keychain.'
        : 'Paste the API key or access token from this service. Cosmew masks it and saves it in your system keychain.',
    );
    return lines;
  });

  return (
    <Switch>
      <Match when={stage() === 'choose'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={`Sign in to ${props.server.name}`}
          subtitle={props.server.endpoint}
          closeLabel="esc back"
          options={chooseOptions()}
          notice={chooseNotice()}
          detailLines={() => [
            props.server.endpoint
              ? `${props.server.name} (${props.server.endpoint}) needs your account permission.`
              : `${props.server.name} needs your account permission before Cosmew can use it.`,
          ]}
          onClose={props.onBack}
        />
      </Match>
      <Match when={stage() === 'browser'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={`Signing in to ${props.server.name}`}
          subtitle={props.server.endpoint}
          closeLabel="esc cancel"
          options={browserOptions()}
          notice={{text: `Waiting for browser sign-in to ${props.server.name}…`, tone: 'info', busy: true}}
          detailLines={() => [
            'Finish signing in inside the web browser window that just opened, or switch to pasting an API key below.',
          ]}
          onClose={cancelBrowserWait}
        />
      </Match>
      <Match when={stage() === 'token'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={
            props.server.auth.method === 'github-pat'
              ? `GitHub access token for ${props.server.name}`
              : `API key or token for ${props.server.name}`
          }
          subtitle={props.server.endpoint}
          description={tokenDescription()}
          placeholder={
            props.server.auth.method === 'github-pat'
              ? 'Paste GitHub personal access token…'
              : 'Paste API key or access token…'
          }
          initialValue={token()}
          masked
          submitLabel="Save & connect"
          error={noticeTone() === 'error' ? notice() : undefined}
          busy={task.busy()}
          busyText={task.cancelling() ? 'Cancelling…' : 'Saving API key and connecting…'}
          readClipboard={props.readClipboard}
          onChange={next => {
            setToken(next);
            if (noticeTone() === 'error') setNotice('');
          }}
          onConfirm={submitToken}
          onCancel={() => {
            if (canReturnToChoose()) {
              setNotice('');
              setStage('choose');
            } else {
              props.onBack();
            }
          }}
        />
      </Match>
    </Switch>
  );
}
