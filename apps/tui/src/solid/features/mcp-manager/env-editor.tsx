/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Show, Switch, Match} from 'solid-js';
import type {McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {fieldLabel, isSecretKey, isSecretValue, shellReference} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {useTheme} from '../../contexts/theme';
import {Text, TextLine} from '../../ui';
import {maskSecretValue} from '../picker';
import {
  SetupFrame,
  SetupMenu,
  SetupWarnings,
  setupError,
  useMcpInput,
  useSetupMenu,
  useSetupTask,
  type MenuRow,
} from './setup-ui';

type Stage = 'list' | 'actions' | 'key' | 'value' | 'confirm' | 'discard';

const SENSITIVE_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|BEARER|PRIVATE|AUTH/i;

/** Only mask env/header values whose names indicate credentials or whose backend source is opaque/keyring. */
export function isSensitiveEnvName(name: string): boolean {
  return SENSITIVE_ENV_NAME.test(name) || isSecretKey(name);
}

export function EnvEditor(props: {
  server: McpManagedServer;
  width: number;
  initialKey?: string;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onBack: () => void;
}) {
  const client = useClient();
  const theme = useTheme();
  const task = useSetupTask();
  const headers = () => props.server.transport === 'http';
  const values = () => (headers() ? props.server.headers : props.server.env) ?? [];
  const title = () => (headers() ? 'API keys & headers' : 'API keys & settings');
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
  const [cursor, setCursor] = createSignal(0);
  const [listCursor, setListCursor] = createSignal(0);
  const [message, setMessage] = createSignal('');
  const [confirmation, setConfirmation] = createSignal<'remove' | 'secure'>();
  const [discardFrom, setDiscardFrom] = createSignal<'key' | 'value'>('value');

  const backToList = () => {
    setMessage('');
    setKey('');
    setValue('');
    setListCursor(0);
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
    setCursor(0);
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
          setMessage('Save cancelled. Check the current values before retrying.');
        } else setMessage(setupError(error, 'Could not save this change. Try again.'));
      }
    });
  };

  const listRows = createMemo<MenuRow[]>(() => [
    ...values().map(item => ({
      id: item.key,
      label: `${item.key} · ${fieldLabel(item).length > 116 ? fieldLabel(item).slice(0, 113) + '…' : fieldLabel(item)}`,
      content:
        item.kind === 'missing'
          ? () => <Text color={theme.color('warning')}>{`${item.key} · missing`}</Text>
          : undefined,
      choose: () => {
        setMessage('');
        setKey(item.key);
        setAdding(false);
        setCursor(0);
        setStage('actions');
      },
    })),
    {id: 'add', label: headers() ? 'Add header…' : 'Add variable…', choose: startAdd},
    ...(canSecure() ? [{id: 'secure', label: 'Move secrets to keychain', choose: () => ask('secure')}] : []),
  ]);
  useSetupMenu(listRows, listCursor, setListCursor, props.onBack, () => stage() === 'list');

  const entryActions: MenuRow[] = [
    {
      id: 'edit',
      label: 'Edit value…',
      choose: () => {
        const item = visibleValue();
        setValue(item?.kind === 'plain' ? (item.value ?? '') : '');
        setMessage('');
        setStage('value');
      },
    },
    {id: 'remove', label: 'Remove…', choose: () => ask('remove')},
  ];
  useSetupMenu(
    () => entryActions,
    cursor,
    setCursor,
    backToList,
    () => stage() === 'actions',
  );

  const finishKey = () => {
    const name = key().trim();
    const valid = headers() ? /^[\w-]{1,64}$/.test(name) : /^[A-Za-z_][A-Za-z0-9_]{0,64}$/.test(name);
    if (!valid || name === '__proto__')
      return void setMessage(
        headers()
          ? 'Use up to 64 letters, digits, hyphens or underscores.'
          : 'Use up to 65 letters, digits or underscores. Start with a letter or underscore.',
      );
    if (values().some(item => (headers() ? item.key.toLowerCase() === name.toLowerCase() : item.key === name)))
      return void setMessage('This name already exists. Edit it from the list.');
    setKey(name);
    setMessage('');
    setStage('value');
  };
  const finishValue = () => {
    if (!value().trim() && (isSensitiveEnvName(key()) || visibleValue()?.kind === 'keyring'))
      return void setMessage(`${key()} needs a value. Use Remove to clear it.`);
    run(update(value()));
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
      setCursor(0);
      setStage('discard');
    } else if (props.initialKey && !adding()) backToList();
    else if (adding()) backToList();
    else {
      setMessage('');
      setStage('actions');
    }
  };
  useMcpInput({
    value: () => (stage() === 'key' ? key() : value()),
    onInput: text => {
      if (stage() === 'key') setKey(text);
      else setValue(text);
      setMessage('');
    },
    submit: () => (stage() === 'key' ? finishKey() : finishValue()),
    back: editBack,
    active: () => (stage() === 'key' || stage() === 'value') && !task.busy(),
  });

  const confirmBack = () => {
    setMessage('');
    setCursor(0);
    setStage(confirmation() === 'secure' ? 'list' : 'actions');
  };
  const confirmationRows = (): MenuRow[] => [
    {id: 'back', label: 'Go back', choose: confirmBack},
    {
      id: 'confirm',
      label: task.busy()
        ? task.cancelling()
          ? '◌ Cancelling…'
          : '◌ Saving…'
        : confirmation() === 'secure'
          ? 'Move secrets to keychain'
          : 'Remove value',
      choose: () => run(confirmation() === 'secure' ? {type: 'secure-env', name: props.server.name} : update(null)),
    },
  ];
  useSetupMenu(confirmationRows, cursor, setCursor, confirmBack, () => stage() === 'confirm' && !task.busy());

  const discardBack = () => {
    setMessage('');
    setStage(discardFrom());
  };
  const discardRows: MenuRow[] = [
    {id: 'keep', label: 'Keep editing', choose: discardBack},
    {
      id: 'discard',
      label: 'Discard draft',
      choose: () => {
        if (adding() || props.initialKey) backToList();
        else {
          setValue('');
          setMessage('');
          setCursor(0);
          setStage('actions');
        }
      },
    },
  ];
  useSetupMenu(
    () => discardRows,
    cursor,
    setCursor,
    discardBack,
    () => stage() === 'discard',
  );

  return (
    <Switch>
      <Match when={stage() === 'list'}>
        <SetupFrame
          width={props.width}
          title={title()}
          body={
            <Show when={!values().length}>
              <TextLine>
                {headers() ? 'No API keys or headers configured yet.' : 'No API keys or settings configured yet.'}
              </TextLine>
            </Show>
          }
          options={
            <SetupMenu
              rows={listRows()}
              cursor={listCursor()}
              setCursor={setListCursor}
              width={props.width}
              reserve={1}
            />
          }
        />
      </Match>
      <Match when={stage() === 'actions'}>
        <SetupFrame
          width={props.width}
          title={key()}
          body={<TextLine>{visibleValue() ? fieldLabel(visibleValue()!) : 'missing'}</TextLine>}
          options={<SetupMenu rows={entryActions} cursor={cursor()} setCursor={setCursor} width={props.width} />}
        />
      </Match>
      <Match when={stage() === 'key' || stage() === 'value'}>
        <SetupFrame
          width={props.width}
          title={stage() === 'key' ? (headers() ? 'Name of header' : 'Name of variable') : `Value for ${key()}`}
          hint={stage() === 'key' ? 'Enter next · Esc back' : 'Enter save · Esc back'}
          body={
            <>
              <TextLine>
                {`❯ ${stage() === 'key' ? key() : shouldMaskValue() ? maskSecretValue(value()) : value()}▏`}
              </TextLine>
              <Show when={stage() === 'value'}>
                <TextLine>
                  {shouldMaskValue()
                    ? isSensitiveEnvName(key()) ||
                      visibleValue()?.kind === 'keyring' ||
                      (visibleValue()?.kind === 'plain' && visibleValue()?.value === undefined)
                      ? 'Saved in your system keychain. Use a shell variable reference to read from your shell.'
                      : 'The value is hidden while you type.'
                    : 'Visible configuration value. Use ${VAR} to read from your shell.'}
                </TextLine>
              </Show>
              <TextLine color={theme.color('foregroundMuted')}>Ctrl+U clears the field.</TextLine>
              <Show when={task.busy()}>
                <TextLine>{task.cancelling() ? '◌ Cancelling…' : '◌ Saving…'}</TextLine>
              </Show>
              <SetupWarnings problems={message() ? [message()] : []} />
            </>
          }
        />
      </Match>
      <Match when={stage() === 'confirm'}>
        <SetupFrame
          width={props.width}
          title={confirmation() === 'secure' ? 'Move secrets to keychain?' : `Remove ${key()}?`}
          body={
            <>
              <TextLine>
                {confirmation() === 'secure'
                  ? 'Your system keychain stores the secret values. mcp.json keeps only references.'
                  : 'The server will start or connect without this value.'}
              </TextLine>
              <SetupWarnings problems={message() ? [message()] : []} />
            </>
          }
          options={
            <SetupMenu
              rows={confirmationRows()}
              cursor={cursor()}
              setCursor={setCursor}
              width={props.width}
              active={!task.busy()}
            />
          }
        />
      </Match>
      <Match when={stage() === 'discard'}>
        <SetupFrame
          width={props.width}
          title="Discard these changes?"
          options={<SetupMenu rows={discardRows} cursor={cursor()} setCursor={setCursor} width={props.width} />}
        />
      </Match>
    </Switch>
  );
}
