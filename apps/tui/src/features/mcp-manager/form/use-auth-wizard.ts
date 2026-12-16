import {createMemo, createSignal, onCleanup} from 'solid-js';
import {McpManagementError, type McpManagedServer, type McpManagerSnapshot} from '@cosmew/sdk';
import {useClient} from '../../../contexts/client';
import {useTranslateText} from '../../../contexts/ui-language';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {setupError, useSetupTask} from '../hooks/use-setup-task';
import {
  buildAuthBrowserOptions,
  buildAuthChooseOptions,
  buildAuthTokenDescription,
  shouldFallbackAuthToToken,
  supportsBrowserSignIn,
} from './auth-helpers';

export type AuthStage = 'choose' | 'browser' | 'token';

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

export function useAuthWizard(props: AuthWizardProps) {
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

  const onTokenChange = (next: string) => {
    setToken(next);
    if (noticeTone() === 'error') setNotice('');
  };

  const onTokenCancel = () => {
    if (canReturnToChoose()) {
      setNotice('');
      setStage('choose');
    } else {
      props.onBack();
    }
  };

  return {
    tr,
    task,
    stage,
    token,
    notice,
    noticeTone,
    chooseOptions,
    browserOptions,
    chooseNotice,
    tokenDescription,
    cancelBrowserWait,
    submitToken,
    onTokenChange,
    onTokenCancel,
  };
}
