/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {useAuthWizard, type AuthWizardProps} from './use-auth-wizard';

export type {AuthWizardProps} from './use-auth-wizard';

/** Luồng đăng nhập hợp nhất kiểu OpenCode: OAuth trình duyệt khi hỗ trợ, kèm fallback nhập API key / PAT có che. */
export function AuthWizard(props: AuthWizardProps) {
  const s = useAuthWizard(props);

  return (
    <Switch>
      <Match when={s.stage() === 'choose'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={s.tr(`Sign in to ${props.server.name}`, `Đăng nhập vào ${props.server.name}`)}
          subtitle={props.server.endpoint}
          closeLabel={s.tr('esc back', 'esc quay lại')}
          options={s.chooseOptions()}
          notice={s.chooseNotice()}
          detailLines={() => [
            props.server.endpoint
              ? s.tr(
                  `${props.server.name} (${props.server.endpoint}) needs your account permission.`,
                  `${props.server.name} (${props.server.endpoint}) cần bạn cấp quyền truy cập tài khoản.`,
                )
              : s.tr(
                  `${props.server.name} needs your account permission before Cosmew can use it.`,
                  `Hãy cấp quyền tài khoản cho ${props.server.name} để Cosmew có thể sử dụng.`,
                ),
          ]}
          onClose={props.onBack}
        />
      </Match>
      <Match when={s.stage() === 'browser'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={s.tr(`Signing in to ${props.server.name}`, `Đang đăng nhập vào ${props.server.name}`)}
          subtitle={props.server.endpoint}
          closeLabel={s.tr('esc cancel', 'esc hủy')}
          options={s.browserOptions()}
          notice={{
            text: s.tr(
              `Waiting for browser sign-in to ${props.server.name}…`,
              `Đang chờ đăng nhập vào ${props.server.name} qua trình duyệt…`,
            ),
            tone: 'info',
            busy: true,
          }}
          detailLines={() => [
            s.tr(
              'Finish signing in inside the web browser window that just opened, or switch to pasting an API key below.',
              'Hoàn tất đăng nhập trong cửa sổ trình duyệt vừa mở hoặc dán khóa API bên dưới.',
            ),
          ]}
          onClose={s.cancelBrowserWait}
        />
      </Match>
      <Match when={s.stage() === 'token'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={
            props.server.auth.method === 'github-pat'
              ? s.tr(`GitHub access token for ${props.server.name}`, `Token truy cập GitHub cho ${props.server.name}`)
              : s.tr(`API key or token for ${props.server.name}`, `Khóa API hoặc token cho ${props.server.name}`)
          }
          subtitle={props.server.endpoint}
          description={s.tokenDescription()}
          placeholder={
            props.server.auth.method === 'github-pat'
              ? s.tr('Paste GitHub personal access token…', 'Dán token truy cập cá nhân GitHub…')
              : s.tr('Paste API key or access token…', 'Dán khóa API hoặc token truy cập…')
          }
          initialValue={s.token()}
          masked
          submitLabel={s.tr('Save & connect', 'Lưu và kết nối')}
          error={s.noticeTone() === 'error' ? s.notice() : undefined}
          busy={s.task.busy()}
          busyText={
            s.task.cancelling()
              ? s.tr('Cancelling…', 'Đang hủy…')
              : s.tr('Saving API key and connecting…', 'Đang lưu khóa API và kết nối…')
          }
          readClipboard={props.readClipboard}
          onChange={s.onTokenChange}
          onConfirm={s.submitToken}
          onCancel={s.onTokenCancel}
        />
      </Match>
    </Switch>
  );
}
