/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, Switch} from 'solid-js';
import type {McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {fieldLabel} from '../setup';
import {useClient} from '../../../contexts/client';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {DiscardForm, setupError, useSetupTask} from '../setup-ui';
import {
  buildEnvEntryActions,
  buildEnvListDetailLines,
  buildEnvListOptions,
  buildEnvUpdateAction,
  envValueDescription,
  isSensitiveEnvName,
  shouldMaskEnvValue,
  validateEnvKey,
} from './env-helpers';

type Stage = 'list' | 'actions' | 'key' | 'value' | 'confirm' | 'discard';

export function EnvEditor(props: {
  server: McpManagedServer;
  width: number;
  embedded?: boolean;
  initialKey?: string;
  readClipboard?: () => Promise<string | undefined>;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onBack: () => void;
}) {
  const tr = useTranslateText();
  const client = useClient();
  const task = useSetupTask();
  const headers = () => props.server.transport === 'http';
  const values = () => (headers() ? props.server.headers : props.server.env) ?? [];
  const title = () =>
    headers()
      ? tr('API keys & headers', 'Khóa API và tiêu đề HTTP')
      : tr('API keys & settings', 'Khóa API và thiết lập');
  const canSecure = () => values().some(item => item.kind === 'plain' && item.value === undefined);
  const [stage, setStage] = createSignal<Stage>(props.initialKey ? 'value' : 'list');
  const [key, setKey] = createSignal(props.initialKey ?? '');
  const [value, setValue] = createSignal('');
  const [adding, setAdding] = createSignal(false);
  const visibleValue = () => values().find(item => item.key === key());
  const shouldMaskValue = () => shouldMaskEnvValue(key(), visibleValue());
  const [message, setMessage] = createSignal('');
  const [confirmation, setConfirmation] = createSignal<'remove' | 'secure'>();
  const [discardFrom, setDiscardFrom] = createSignal<'key' | 'value'>('value');

  const backToList = () => {
    setMessage('');
    setKey('');
    setValue('');
    setStage('list');
  };
  const startAdd = () => {
    setAdding(true);
    setKey('');
    setValue('');
    setMessage('');
    setStage('key');
  };
  const ask = (operation: 'remove' | 'secure') => {
    setConfirmation(operation);
    setMessage('');
    setStage('confirm');
  };

  const update = (next: string | null): McpManagementAction =>
    buildEnvUpdateAction({
      serverName: props.server.name,
      headers: headers(),
      key: key(),
      item: visibleValue(),
      next,
    });

  const run = (action: McpManagementAction) => {
    setMessage('');
    task.run(async (signal, owner) => {
      try {
        const result = await client.manageMcp(action, signal);
        if (owner.aborted) return;
        props.onSnapshot(result.snapshot);
        backToList();
      } catch (error) {
        if (owner.aborted) return;
        if (signal.aborted) {
          const latest = await client.mcpManager().catch(() => undefined);
          if (owner.aborted) return;
          if (latest) props.onSnapshot(latest);
          setMessage(
            tr(
              'Save cancelled. Check the current values before retrying.',
              'Đã hủy lưu. Kiểm tra giá trị hiện tại trước khi thử lại.',
            ),
          );
        } else {
          setMessage(
            setupError(error, tr('Could not save this change. Try again.', 'Không lưu được thay đổi. Hãy thử lại.')),
          );
        }
      }
    });
  };

  const listOptions = createMemo(() =>
    buildEnvListOptions({
      values: values(),
      headers: headers(),
      canSecure: canSecure(),
      tr,
      onSelectEntry: selectedKey => {
        setMessage('');
        setKey(selectedKey);
        setAdding(false);
        setStage('actions');
      },
      onStartAdd: startAdd,
      onAskSecure: () => ask('secure'),
    }),
  );

  const entryActions = createMemo(() =>
    buildEnvEntryActions({
      shouldMask: shouldMaskValue(),
      tr,
      onEdit: () => {
        const item = visibleValue();
        setValue(item?.kind === 'plain' ? (item.value ?? '') : '');
        setMessage('');
        setStage('value');
      },
      onRemove: () => ask('remove'),
    }),
  );

  const finishKey = (raw: string) => {
    setKey(raw);
    const checked = validateEnvKey(raw, headers(), values(), tr);
    if (!checked.ok) {
      setMessage(checked.error);
      return;
    }
    setKey(checked.name);
    setMessage('');
    setStage('value');
  };

  const finishValue = (raw: string) => {
    setValue(raw);
    if (!raw.trim() && (isSensitiveEnvName(key()) || visibleValue()?.kind === 'keyring')) {
      setMessage(
        tr(`${key()} needs a value. Use Remove to clear it.`, `${key()} cần có giá trị. Chọn Xóa để bỏ mục này.`),
      );
      return;
    }
    run(update(raw));
  };

  const editBack = () => {
    const from = stage() as 'key' | 'value';
    if (from === 'value' && adding()) {
      setMessage('');
      setStage('key');
      return;
    }
    const item = visibleValue();
    const changed =
      from === 'key' ? Boolean(key() || value()) : value() !== (item?.kind === 'plain' ? (item.value ?? '') : '');
    if (changed) {
      setDiscardFrom(from);
      setStage('discard');
    } else if (props.initialKey && !adding()) {
      backToList();
    } else if (adding()) {
      backToList();
    } else {
      setMessage('');
      setStage('actions');
    }
  };

  const confirmBack = () => {
    setMessage('');
    setStage(confirmation() === 'secure' ? 'list' : 'actions');
  };

  return (
    <Switch>
      <Match when={stage() === 'list'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          title={title()}
          subtitle={props.server.name}
          placeholder={
            headers() ? tr('Filter headers…', 'Lọc tiêu đề HTTP…') : tr('Filter variables…', 'Lọc biến môi trường…')
          }
          closeLabel={tr('esc back', 'esc quay lại')}
          options={listOptions()}
          notice={message() ? {text: message(), tone: 'error'} : undefined}
          detailLines={active => buildEnvListDetailLines(values().length > 0, headers(), active?.detail, tr)}
          keybinds={[
            {
              id: 'add',
              chord: 'ctrl+a',
              title: headers() ? tr('add header', 'thêm tiêu đề') : tr('add variable', 'thêm biến'),
              onTrigger: startAdd,
            },
          ]}
          readClipboard={props.readClipboard}
          onClose={props.onBack}
        />
      </Match>
      <Match when={stage() === 'actions'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          filterable={false}
          title={key()}
          subtitle={props.server.name}
          closeLabel={tr('esc back', 'esc quay lại')}
          options={entryActions()}
          detailLines={() => [visibleValue() ? fieldLabel(visibleValue()!, tr) : 'missing']}
          onClose={backToList}
        />
      </Match>
      <Match when={stage() === 'key'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={headers() ? tr('Name of header', 'Tên tiêu đề HTTP') : tr('Name of variable', 'Tên biến môi trường')}
          subtitle={props.server.name}
          placeholder={
            headers()
              ? tr('Authorization or X-API-Key', 'Authorization hoặc X-API-Key')
              : tr('API_KEY or PORT', 'API_KEY hoặc PORT')
          }
          initialValue={key()}
          submitLabel={tr('Next', 'Tiếp theo')}
          error={message() || undefined}
          readClipboard={props.readClipboard}
          onChange={next => {
            setKey(next);
            setMessage('');
          }}
          onConfirm={finishKey}
          onCancel={editBack}
        />
      </Match>
      <Match when={stage() === 'value'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={tr(`Value for ${key()}`, `Giá trị cho ${key()}`)}
          subtitle={props.server.name}
          description={envValueDescription(key(), visibleValue(), tr)}
          placeholder={
            shouldMaskValue()
              ? tr('Paste secret or ${VAR}…', 'Dán giá trị bí mật hoặc ${VAR}…')
              : tr('Enter value or ${VAR}…', 'Nhập giá trị hoặc ${VAR}…')
          }
          initialValue={value()}
          masked={shouldMaskValue()}
          submitLabel={tr('Save', 'Lưu')}
          error={message() || undefined}
          busy={task.busy()}
          busyText={task.cancelling() ? tr('Cancelling…', 'Đang hủy…') : tr('Saving…', 'Đang lưu…')}
          readClipboard={props.readClipboard}
          onChange={next => {
            setValue(next);
            setMessage('');
          }}
          onConfirm={finishValue}
          onCancel={editBack}
        />
      </Match>
      <Match when={stage() === 'confirm'}>
        <OpenDialogConfirm
          width={props.width}
          embedded={props.embedded}
          title={
            confirmation() === 'secure'
              ? tr('Move secrets to keychain?', 'Chuyển bí mật vào kho khóa?')
              : tr(`Remove ${key()}?`, `Xóa ${key()}?`)
          }
          subtitle={props.server.name}
          message={
            confirmation() === 'secure'
              ? tr(
                  'Your system keychain stores the secret values. mcp.json keeps only references.',
                  'Giá trị bí mật sẽ nằm trong kho khóa hệ thống. mcp.json chỉ giữ tham chiếu.',
                )
              : tr(
                  'The server will start or connect without this value.',
                  'Máy chủ sẽ khởi động hoặc kết nối khi thiếu giá trị này.',
                )
          }
          details={message() ? [message()] : undefined}
          confirmLabel={
            confirmation() === 'secure' ? tr('Move to keychain', 'Chuyển vào kho khóa') : tr('Remove', 'Gỡ')
          }
          cancelLabel={tr('Go back', 'Quay lại')}
          confirmTone={confirmation() === 'secure' ? 'accent' : 'error'}
          defaultFocus="cancel"
          busy={task.busy()}
          busyText={task.cancelling() ? tr('Cancelling…', 'Đang hủy…') : tr('Saving…', 'Đang lưu…')}
          onConfirm={() =>
            run(confirmation() === 'secure' ? {type: 'secure-env', name: props.server.name} : update(null))
          }
          onCancel={confirmBack}
        />
      </Match>
      <Match when={stage() === 'discard'}>
        <DiscardForm
          width={props.width}
          embedded={props.embedded}
          title={tr('Discard these changes?', 'Bỏ các thay đổi này?')}
          keep={() => {
            setMessage('');
            setStage(discardFrom());
          }}
          discard={() => {
            if (adding() || props.initialKey) {
              backToList();
            } else {
              setValue('');
              setMessage('');
              setStage('actions');
            }
          }}
        />
      </Match>
    </Switch>
  );
}
