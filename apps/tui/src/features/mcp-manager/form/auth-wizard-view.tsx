/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, onCleanup, Switch} from 'solid-js';
import {McpManagementError, type McpManagedServer, type McpManagerSnapshot} from '@cosmew/sdk';
import {useClient} from '../../../contexts/client';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {setupError, useSetupTask} from '../setup-ui';
import {
  buildAuthBrowserOptions,
  buildAuthChooseOptions,
  buildAuthTokenDescription,
  shouldFallbackAuthToToken,
  supportsBrowserSignIn,
} from './auth-helpers';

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
  const tr = useTranslateText();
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
        props.onDone(tr(`Signed in to ${props.server.name}.`, `Đã đăng nhập vào ${props.server.name}.`));
      })
      .catch(async error => {
        if (!mounted) return;
        if (controller.signal.aborted) {
          if (cancelReason === 'switch-to-token') return;
          if (cancelReason === 'user-cancel') {
            setNotice(
              tr(
                'Browser sign-in cancelled. Choose another option or try again.',
                'Đã hủy đăng nhập qua trình duyệt. Chọn cách khác hoặc thử lại.',
              ),
            );
            setNoticeTone('info');
            setStage('choose');
          }
          return;
        }
        browserAbort = undefined;
        const message = setupError(
          error,
          tr('Browser sign-in did not complete.', 'Đăng nhập qua trình duyệt chưa hoàn tất.'),
        );
        const latest = await client.mcpManager().catch(() => undefined);
        if (!mounted) return;
        if (latest) props.onSnapshot(latest);
        const refreshed = latest?.servers.find(item => item.name === props.server.name) ?? props.server;

        if (shouldFallbackAuthToToken(refreshed, message)) {
          setCanReturnToChoose(false);
          setNoticeTone('warning');
          setNotice(
            tr(
              `Browser sign-in isn’t available for ${props.server.name}. Paste an API key or token below.`,
              `${props.server.name} không hỗ trợ đăng nhập qua trình duyệt. Dán khóa API hoặc token bên dưới.`,
            ),
          );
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
    setNotice(tr('Browser sign-in cancelled.', 'Đã hủy đăng nhập qua trình duyệt.'));
    setNoticeTone('info');
    setStage('choose');
  };

  const submitToken = (raw: string) => {
    const trimmed = raw.trim();
    setToken(raw);
    if (!trimmed) {
      setNoticeTone('error');
      setNotice(tr('Paste an API key or access token first.', 'Hãy dán khóa API hoặc token truy cập trước.'));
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
            ? tr(`Saved API key and connected ${server.name}.`, `Đã lưu khóa API và kết nối ${server.name}.`)
            : tr(`Saved API key for ${server.name}.`, `Đã lưu khóa API cho ${server.name}.`),
        );
      } catch (error) {
        if (owner.aborted) return;
        if (signal.aborted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (owner.aborted) return;
          if (latest) props.onSnapshot(latest);
          setNoticeTone('info');
          setNotice(tr('Save cancelled. Try again when ready.', 'Đã hủy lưu. Hãy thử lại khi sẵn sàng.'));
        } else {
          setNoticeTone('error');
          setNotice(
            error instanceof McpManagementError
              ? setupError(error, tr('Could not save the API key.', 'Không lưu được khóa API.'))
              : tr(
                  'Could not save the API key. Check the value and try again.',
                  'Không lưu được khóa API. Kiểm tra giá trị rồi thử lại.',
                ),
          );
        }
      }
    });
  };

  const chooseOptions = createMemo(() =>
    buildAuthChooseOptions({
      tr,
      onBrowser: startBrowserLogin,
      onToken: () => openTokenStage(false),
      onBack: props.onBack,
    }),
  );

  const browserOptions = createMemo(() =>
    buildAuthBrowserOptions({tr, onUseToken: () => openTokenStage(true), onCancel: cancelBrowserWait}),
  );

  const chooseNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (notice()) return {text: notice(), tone: noticeTone()};
    if (props.autoTriggered) {
      return {
        text: tr(
          `Added ${props.server.name}! Finish signing in below to turn on its tools.`,
          `Đã thêm ${props.server.name}. Hoàn tất đăng nhập bên dưới để bật công cụ.`,
        ),
        tone: 'success',
      };
    }
    return undefined;
  });

  const tokenDescription = createMemo(() =>
    buildAuthTokenDescription({
      server: props.server,
      notice: notice(),
      noticeTone: noticeTone(),
      autoTriggered: props.autoTriggered,
      tr,
    }),
  );

  return (
    <Switch>
      <Match when={stage() === 'choose'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={tr(`Sign in to ${props.server.name}`, `Đăng nhập vào ${props.server.name}`)}
          subtitle={props.server.endpoint}
          closeLabel={tr('esc back', 'esc quay lại')}
          options={chooseOptions()}
          notice={chooseNotice()}
          detailLines={() => [
            props.server.endpoint
              ? tr(
                  `${props.server.name} (${props.server.endpoint}) needs your account permission.`,
                  `${props.server.name} (${props.server.endpoint}) cần bạn cấp quyền truy cập tài khoản.`,
                )
              : tr(
                  `${props.server.name} needs your account permission before Cosmew can use it.`,
                  `Hãy cấp quyền tài khoản cho ${props.server.name} để Cosmew có thể sử dụng.`,
                ),
          ]}
          onClose={props.onBack}
        />
      </Match>
      <Match when={stage() === 'browser'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={tr(`Signing in to ${props.server.name}`, `Đang đăng nhập vào ${props.server.name}`)}
          subtitle={props.server.endpoint}
          closeLabel={tr('esc cancel', 'esc hủy')}
          options={browserOptions()}
          notice={{
            text: tr(
              `Waiting for browser sign-in to ${props.server.name}…`,
              `Đang chờ đăng nhập vào ${props.server.name} qua trình duyệt…`,
            ),
            tone: 'info',
            busy: true,
          }}
          detailLines={() => [
            tr(
              'Finish signing in inside the web browser window that just opened, or switch to pasting an API key below.',
              'Hoàn tất đăng nhập trong cửa sổ trình duyệt vừa mở hoặc dán khóa API bên dưới.',
            ),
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
              ? tr(`GitHub access token for ${props.server.name}`, `Token truy cập GitHub cho ${props.server.name}`)
              : tr(`API key or token for ${props.server.name}`, `Khóa API hoặc token cho ${props.server.name}`)
          }
          subtitle={props.server.endpoint}
          description={tokenDescription()}
          placeholder={
            props.server.auth.method === 'github-pat'
              ? tr('Paste GitHub personal access token…', 'Dán token truy cập cá nhân GitHub…')
              : tr('Paste API key or access token…', 'Dán khóa API hoặc token truy cập…')
          }
          initialValue={token()}
          masked
          submitLabel={tr('Save & connect', 'Lưu và kết nối')}
          error={noticeTone() === 'error' ? notice() : undefined}
          busy={task.busy()}
          busyText={
            task.cancelling()
              ? tr('Cancelling…', 'Đang hủy…')
              : tr('Saving API key and connecting…', 'Đang lưu khóa API và kết nối…')
          }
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
