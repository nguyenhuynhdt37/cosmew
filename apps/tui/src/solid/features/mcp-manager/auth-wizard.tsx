/** @jsxImportSource @opentui/solid */
import {createSignal, Match, onCleanup, Show, Switch} from 'solid-js';
import {MCP_OAUTH_ISSUES} from '@cosmew/contracts';
import {McpManagementError, type McpManagedServer, type McpManagerSnapshot} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {TextLine} from '../../ui';
import {maskSecretValue} from '../picker';
import {SetupFrame, SetupMenu, setupError, useMcpInput, useSetupMenu, useSetupTask, type MenuRow} from './setup-ui';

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
  autoTriggered?: boolean;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onDone: (message?: string) => void;
  onBack: () => void;
}

/** Unified sign-in flow: opens browser OAuth when supported and smoothly falls back to API key / token. */
export function AuthWizard(props: AuthWizardProps) {
  const client = useClient();
  const theme = useTheme();
  const task = useSetupTask();
  const browserSupported = () => supportsBrowserSignIn(props.server);
  const [stage, setStage] = createSignal<AuthStage>(browserSupported() ? 'choose' : 'token');
  const [canReturnToChoose, setCanReturnToChoose] = createSignal(browserSupported());
  const [token, setToken] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [noticeTone, setNoticeTone] = createSignal<'info' | 'warning' | 'error'>('info');
  const [cursor, setCursor] = createSignal(0);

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
    setCursor(0);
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
            setCursor(0);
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
        setCursor(0);
        setStage('choose');
      });
  };

  const openTokenStage = (fromBrowser = false) => {
    if (fromBrowser) stopBrowserWait('switch-to-token');
    setNotice('');
    setNoticeTone('info');
    setStage('token');
  };

  const submitToken = () => {
    const trimmed = token().trim();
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

  const chooseRows: MenuRow[] = [
    {id: 'browser', label: 'Sign in with browser (recommended)', choose: startBrowserLogin},
    {id: 'token', label: 'Enter an API key or token…', choose: () => openTokenStage(false)},
    {id: 'later', label: 'Later', choose: props.onBack},
  ];
  useSetupMenu(
    () => chooseRows,
    cursor,
    setCursor,
    props.onBack,
    () => stage() === 'choose',
  );

  const browserRows: MenuRow[] = [
    {id: 'use-token', label: 'Use an API key or token instead', choose: () => openTokenStage(true)},
    {
      id: 'cancel-browser',
      label: 'Cancel sign-in',
      choose: () => {
        stopBrowserWait('user-cancel');
        setNotice('Browser sign-in cancelled.');
        setNoticeTone('info');
        setCursor(0);
        setStage('choose');
      },
    },
  ];
  useSetupMenu(
    () => browserRows,
    cursor,
    setCursor,
    () => {
      stopBrowserWait('user-cancel');
      setNotice('Browser sign-in cancelled.');
      setNoticeTone('info');
      setCursor(0);
      setStage('choose');
    },
    () => stage() === 'browser',
  );

  useMcpInput({
    value: token,
    onInput: value => {
      setToken(value);
      setNotice('');
    },
    submit: submitToken,
    back: () => {
      if (canReturnToChoose()) {
        setNotice('');
        setCursor(0);
        setStage('choose');
      } else {
        props.onBack();
      }
    },
    active: () => stage() === 'token' && !task.busy(),
  });

  return (
    <Switch>
      <Match when={stage() === 'choose'}>
        <SetupFrame
          width={props.width}
          title={`Sign in to ${props.server.name}`}
          body={
            <>
              <Show when={props.autoTriggered}>
                <TextLine color={theme.color('success')}>
                  {`Added ${props.server.name}! Finish signing in below to turn on its tools.`}
                </TextLine>
              </Show>
              <TextLine>
                {props.server.endpoint
                  ? `${props.server.name} (${props.server.endpoint}) needs your account permission.`
                  : `${props.server.name} needs your account permission before Cosmew can use it.`}
              </TextLine>
              <Show when={notice()}>
                <TextLine color={theme.color(noticeTone())}>{notice()}</TextLine>
              </Show>
            </>
          }
          options={<SetupMenu rows={chooseRows} cursor={cursor()} setCursor={setCursor} width={props.width} />}
        />
      </Match>
      <Match when={stage() === 'browser'}>
        <SetupFrame
          width={props.width}
          title={`Signing in to ${props.server.name}`}
          hint="Enter select · Esc cancel"
          body={
            <>
              <TextLine
                color={theme.color('info')}
              >{`◌ Waiting for browser sign-in to ${props.server.name}…`}</TextLine>
              <TextLine>
                Finish signing in inside the web browser window that just opened, or switch to pasting an API key below.
              </TextLine>
            </>
          }
          options={<SetupMenu rows={browserRows} cursor={cursor()} setCursor={setCursor} width={props.width} />}
        />
      </Match>
      <Match when={stage() === 'token'}>
        <SetupFrame
          width={props.width}
          title={
            props.server.auth.method === 'github-pat'
              ? `GitHub access token for ${props.server.name}`
              : `API key or token for ${props.server.name}`
          }
          hint={task.busy() ? 'Saving… · Esc cancel' : 'Enter save & connect · Ctrl+U clear · Esc back'}
          body={
            <>
              <Show when={props.autoTriggered && !notice()}>
                <TextLine color={theme.color('success')}>
                  {`Added ${props.server.name}! Paste your key below to finish connecting.`}
                </TextLine>
              </Show>
              <TextLine>
                {props.server.auth.method === 'github-pat'
                  ? 'Paste a GitHub personal access token (PAT). Cosmew masks it and locks it in your system keychain.'
                  : 'Paste the API key or access token from this service. Cosmew masks it and saves it in your system keychain.'}
              </TextLine>
              <TextLine>{`❯ ${token() ? maskSecretValue(token()) : ''}▏`}</TextLine>
              <Show when={notice()}>
                <TextLine color={theme.color(noticeTone())}>{notice()}</TextLine>
              </Show>
              <Show when={task.busy()}>
                <TextLine color={theme.color('info')}>
                  {task.cancelling() ? '◌ Cancelling…' : '◌ Saving API key and connecting…'}
                </TextLine>
              </Show>
            </>
          }
        />
      </Match>
    </Switch>
  );
}
