/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo, createSignal, Match, Switch} from 'solid-js';
import type {McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {fieldLabel, isSecretKey, isSecretValue, shellReference} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {OpenDialogConfirm, OpenDialogPrompt, OpenDialogSelect, type OpenDialogSelectOption} from '../../ui';
import {DiscardForm, setupError, useSetupTask} from './setup-ui';

type Stage = 'list' | 'actions' | 'key' | 'value' | 'confirm' | 'discard';

const SENSITIVE_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|BEARER|PRIVATE|AUTH/i;

/** Only mask env/header values whose names indicate credentials or whose backend source is opaque/keyring. */
export function isSensitiveEnvName(name: string): boolean {
  return SENSITIVE_ENV_NAME.test(name) || isSecretKey(name);
}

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
  const shouldMaskValue = () => {
    const item = visibleValue();
    return (
      isSensitiveEnvName(key()) || item?.kind === 'keyring' || (item?.kind === 'plain' && item.value === undefined)
    );
  };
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

  const update = (next: string | null): McpManagementAction => {
    const name = props.server.name;
    const item = visibleValue();
    const secret =
      next &&
      !shellReference(next) &&
      (isSensitiveEnvName(key()) ||
        isSecretValue(key(), next) ||
        item?.kind === 'keyring' ||
        (item?.kind === 'plain' && item.value === undefined));
    const patch = {[key()]: secret ? '' : next};
    const secrets = secret ? {[key()]: next!} : undefined;
    return headers()
      ? {type: 'set-headers', name, headers: patch, ...(secrets ? {secrets} : {})}
      : {type: 'set-env', name, env: patch, ...(secrets ? {secrets} : {})};
  };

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

  const listOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    ...values().map(item => {
      const label = fieldLabel(item, tr);
      return {
        id: `entry:${item.key}`,
        value: item.key,
        title: item.key,
        description: label,
        category: headers() ? tr('Headers', 'Tiêu đề HTTP') : tr('Variables', 'Biến môi trường'),
        footer:
          item.kind === 'missing'
            ? tr('Required !', 'Bắt buộc !')
            : item.kind === 'keyring'
              ? tr('Keychain', 'Kho khóa')
              : item.kind === 'host-env'
                ? tr('Shell', 'Shell')
                : tr('Plain', 'Văn bản thường'),
        footerTone:
          item.kind === 'missing'
            ? ('warning' as const)
            : item.kind === 'keyring'
              ? ('success' as const)
              : ('dim' as const),
        detail: [`${item.key} · ${label}`],
        onSelect: () => {
          setMessage('');
          setKey(item.key);
          setAdding(false);
          setStage('actions');
        },
      };
    }),
    {
      id: 'add',
      value: '__add__',
      title: headers() ? tr('Add header…', 'Thêm tiêu đề…') : tr('Add variable…', 'Thêm biến…'),
      description: headers()
        ? tr('Add a new HTTP header or API key', 'Thêm tiêu đề HTTP hoặc khóa API')
        : tr('Add a new environment variable or secret', 'Thêm biến môi trường hoặc giá trị bí mật'),
      category: tr('Actions', 'Thao tác'),
      footer: 'Ctrl+A',
      footerTone: 'accent',
      onSelect: startAdd,
    },
    ...(canSecure()
      ? [
          {
            id: 'secure',
            value: '__secure__',
            title: tr('Move secrets to keychain', 'Chuyển bí mật vào kho khóa'),
            description: tr(
              'Migrate plaintext secrets into the OS keychain',
              'Chuyển giá trị bí mật dạng văn bản vào kho khóa hệ thống',
            ),
            category: tr('Actions', 'Thao tác'),
            footer: tr('Keychain', 'Kho khóa'),
            footerTone: 'warning' as const,
            onSelect: () => ask('secure'),
          },
        ]
      : []),
  ]);

  const entryActions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'edit',
      title: tr('Edit value…', 'Sửa giá trị…'),
      description: shouldMaskValue()
        ? tr('Enter a new masked secret or ${ENV_VAR}', 'Nhập giá trị bí mật mới hoặc ${ENV_VAR}')
        : tr('Enter a new value or ${ENV_VAR}', 'Nhập giá trị mới hoặc ${ENV_VAR}'),
      footer: tr('Edit', 'Sửa'),
      footerTone: 'accent',
      onSelect: () => {
        const item = visibleValue();
        setValue(item?.kind === 'plain' ? (item.value ?? '') : '');
        setMessage('');
        setStage('value');
      },
    },
    {
      value: 'remove',
      title: tr('Remove…', 'Xóa…'),
      description: tr('Delete this entry from server configuration', 'Xóa mục này khỏi cấu hình máy chủ'),
      footer: tr('Danger', 'Nguy hiểm'),
      footerTone: 'error',
      onSelect: () => ask('remove'),
    },
  ]);

  const finishKey = (raw: string) => {
    setKey(raw);
    const name = raw.trim();
    const valid = headers() ? /^[\w-]{1,64}$/.test(name) : /^[A-Za-z_][A-Za-z0-9_]{0,64}$/.test(name);
    if (!valid || name === '__proto__') {
      setMessage(
        headers()
          ? tr(
              'Use up to 64 letters, digits, hyphens or underscores.',
              'Dùng tối đa 64 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới.',
            )
          : tr(
              'Use up to 65 letters, digits or underscores. Start with a letter or underscore.',
              'Dùng tối đa 65 chữ cái, chữ số hoặc dấu gạch dưới. Bắt đầu bằng chữ cái hoặc dấu gạch dưới.',
            ),
      );
      return;
    }
    if (values().some(item => (headers() ? item.key.toLowerCase() === name.toLowerCase() : item.key === name))) {
      setMessage(
        tr('This name already exists. Edit it from the list.', 'Tên này đã tồn tại. Hãy sửa mục đó trong danh sách.'),
      );
      return;
    }
    setKey(name);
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

  const valueDescription = () =>
    shouldMaskValue()
      ? isSensitiveEnvName(key()) ||
        visibleValue()?.kind === 'keyring' ||
        (visibleValue()?.kind === 'plain' && visibleValue()?.value === undefined)
        ? tr(
            'Saved in your system keychain. Use ${VAR} to read from your shell instead.',
            'Giá trị được lưu trong kho khóa hệ thống. Dùng ${VAR} để đọc từ shell.',
          )
        : tr('The value is hidden while you type.', 'Giá trị được che khi nhập.')
      : tr(
          'Visible configuration value. Use ${VAR} to read from your shell.',
          'Giá trị được lưu dưới dạng văn bản. Dùng ${VAR} để đọc từ shell.',
        );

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
          detailLines={active => {
            if (!values().length) {
              return [
                headers()
                  ? tr('No API keys or headers configured yet.', 'Chưa cấu hình khóa API hoặc tiêu đề HTTP nào.')
                  : tr('No API keys or settings configured yet.', 'Chưa cấu hình khóa API hoặc biến môi trường nào.'),
              ];
            }
            if (!active?.detail) return [];
            return typeof active.detail === 'string' ? [active.detail] : active.detail;
          }}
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
          description={valueDescription()}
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
