/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {fieldLabel} from '../setup';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {DiscardForm} from '../views/setup-ui';
import {buildEnvListDetailLines, envValueDescription} from './env-helpers';
import {useEnvEditor, type EnvEditorProps} from './use-env-editor';

export type {EnvEditorProps} from './use-env-editor';

export function EnvEditor(props: EnvEditorProps) {
  const s = useEnvEditor(props);

  return (
    <Switch>
      <Match when={s.stage() === 'list'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          title={s.title()}
          subtitle={props.server.name}
          placeholder={
            s.headers()
              ? s.tr('Filter headers…', 'Lọc tiêu đề HTTP…')
              : s.tr('Filter variables…', 'Lọc biến môi trường…')
          }
          closeLabel={s.tr('esc back', 'esc quay lại')}
          options={s.listOptions()}
          notice={s.message() ? {text: s.message(), tone: 'error'} : undefined}
          detailLines={active => buildEnvListDetailLines(s.values().length > 0, s.headers(), active?.detail, s.tr)}
          keybinds={[
            {
              id: 'add',
              chord: 'ctrl+a',
              title: s.headers() ? s.tr('add header', 'thêm tiêu đề') : s.tr('add variable', 'thêm biến'),
              onTrigger: s.startAdd,
            },
          ]}
          readClipboard={props.readClipboard}
          onClose={props.onBack}
        />
      </Match>
      <Match when={s.stage() === 'actions'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={s.key()}
          subtitle={props.server.name}
          closeLabel={s.tr('esc back', 'esc quay lại')}
          options={s.entryActions()}
          detailLines={() => [s.visibleValue() ? fieldLabel(s.visibleValue()!, s.tr) : 'missing']}
          onClose={s.backToList}
        />
      </Match>
      <Match when={s.stage() === 'key'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={
            s.headers() ? s.tr('Name of header', 'Tên tiêu đề HTTP') : s.tr('Name of variable', 'Tên biến môi trường')
          }
          subtitle={props.server.name}
          placeholder={
            s.headers()
              ? s.tr('Authorization or X-API-Key', 'Authorization hoặc X-API-Key')
              : s.tr('API_KEY or PORT', 'API_KEY hoặc PORT')
          }
          initialValue={s.key()}
          submitLabel={s.tr('Next', 'Tiếp theo')}
          error={s.message() || undefined}
          readClipboard={props.readClipboard}
          onChange={next => {
            s.setKey(next);
            s.setMessage('');
          }}
          onConfirm={s.finishKey}
          onCancel={s.editBack}
        />
      </Match>
      <Match when={s.stage() === 'value'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={s.tr(`Value for ${s.key()}`, `Giá trị cho ${s.key()}`)}
          subtitle={props.server.name}
          description={envValueDescription(s.key(), s.visibleValue(), s.tr)}
          placeholder={
            s.shouldMaskValue()
              ? s.tr('Paste secret or ${VAR}…', 'Dán giá trị bí mật hoặc ${VAR}…')
              : s.tr('Enter value or ${VAR}…', 'Nhập giá trị hoặc ${VAR}…')
          }
          initialValue={s.value()}
          masked={s.shouldMaskValue()}
          submitLabel={s.tr('Save', 'Lưu')}
          error={s.message() || undefined}
          busy={s.task.busy()}
          busyText={s.task.cancelling() ? s.tr('Cancelling…', 'Đang hủy…') : s.tr('Saving…', 'Đang lưu…')}
          readClipboard={props.readClipboard}
          onChange={next => {
            s.setValue(next);
            s.setMessage('');
          }}
          onConfirm={s.finishValue}
          onCancel={s.editBack}
        />
      </Match>
      <Match when={s.stage() === 'confirm'}>
        <OpenDialogConfirm
          width={props.width}
          embedded={props.embedded}
          title={
            s.confirmation() === 'secure'
              ? s.tr('Move secrets to keychain?', 'Chuyển bí mật vào kho khóa?')
              : s.tr(`Remove ${s.key()}?`, `Xóa ${s.key()}?`)
          }
          subtitle={props.server.name}
          message={
            s.confirmation() === 'secure'
              ? s.tr(
                  'Your system keychain stores the secret values. mcp.json keeps only references.',
                  'Giá trị bí mật sẽ nằm trong kho khóa hệ thống. mcp.json chỉ giữ tham chiếu.',
                )
              : s.tr(
                  'The server will start or connect without this value.',
                  'Máy chủ sẽ khởi động hoặc kết nối khi thiếu giá trị này.',
                )
          }
          details={s.message() ? [s.message()] : undefined}
          confirmLabel={
            s.confirmation() === 'secure' ? s.tr('Move to keychain', 'Chuyển vào kho khóa') : s.tr('Remove', 'Gỡ')
          }
          cancelLabel={s.tr('Go back', 'Quay lại')}
          confirmTone={s.confirmation() === 'secure' ? 'accent' : 'error'}
          defaultFocus="cancel"
          busy={s.task.busy()}
          busyText={s.task.cancelling() ? s.tr('Cancelling…', 'Đang hủy…') : s.tr('Saving…', 'Đang lưu…')}
          onConfirm={s.confirmAction}
          onCancel={s.confirmBack}
        />
      </Match>
      <Match when={s.stage() === 'discard'}>
        <DiscardForm
          width={props.width}
          embedded={props.embedded}
          title={s.tr('Discard these changes?', 'Bỏ các thay đổi này?')}
          keep={s.keepEditing}
          discard={s.discardChanges}
        />
      </Match>
    </Switch>
  );
}
