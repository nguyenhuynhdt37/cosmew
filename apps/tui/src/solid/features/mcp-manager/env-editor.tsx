/** @jsxImportSource @opentui/solid */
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
  const client = useClient();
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
          setMessage('Save cancelled. Check the current values before retrying.');
        } else {
          setMessage(setupError(error, 'Could not save this change. Try again.'));
        }
      }
    });
  };

  const listOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    ...values().map(item => {
      const label = fieldLabel(item);
      return {
        id: `entry:${item.key}`,
        value: item.key,
        title: item.key,
        description: label,
        category: headers() ? 'Headers' : 'Variables',
        footer:
          item.kind === 'missing'
            ? 'Required !'
            : item.kind === 'keyring'
              ? 'Keychain'
              : item.kind === 'host-env'
                ? 'Shell'
                : 'Plain',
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
      title: headers() ? 'Add header…' : 'Add variable…',
      description: headers() ? 'Add a new HTTP header or API key' : 'Add a new environment variable or secret',
      category: 'Actions',
      footer: 'Ctrl+A',
      footerTone: 'accent',
      onSelect: startAdd,
    },
    ...(canSecure()
      ? [
          {
            id: 'secure',
            value: '__secure__',
            title: 'Move secrets to keychain',
            description: 'Migrate plaintext secrets into the OS keychain',
            category: 'Actions',
            footer: 'Keychain',
            footerTone: 'warning' as const,
            onSelect: () => ask('secure'),
          },
        ]
      : []),
  ]);

  const entryActions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'edit',
      title: 'Edit value…',
      description: shouldMaskValue() ? 'Enter a new masked secret or ${ENV_VAR}' : 'Enter a new value or ${ENV_VAR}',
      footer: 'Edit',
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
      title: 'Remove…',
      description: 'Delete this entry from server configuration',
      footer: 'Danger',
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
          ? 'Use up to 64 letters, digits, hyphens or underscores.'
          : 'Use up to 65 letters, digits or underscores. Start with a letter or underscore.',
      );
      return;
    }
    if (values().some(item => (headers() ? item.key.toLowerCase() === name.toLowerCase() : item.key === name))) {
      setMessage('This name already exists. Edit it from the list.');
      return;
    }
    setKey(name);
    setMessage('');
    setStage('value');
  };

  const finishValue = (raw: string) => {
    setValue(raw);
    if (!raw.trim() && (isSensitiveEnvName(key()) || visibleValue()?.kind === 'keyring')) {
      setMessage(`${key()} needs a value. Use Remove to clear it.`);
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
        ? 'Saved in your system keychain. Use ${VAR} to read from your shell instead.'
        : 'The value is hidden while you type.'
      : 'Visible configuration value. Use ${VAR} to read from your shell.';

  return (
    <Switch>
      <Match when={stage() === 'list'}>
        <OpenDialogSelect
          width={props.width}
          embedded={props.embedded}
          title={title()}
          subtitle={props.server.name}
          placeholder={headers() ? 'Filter headers…' : 'Filter variables…'}
          closeLabel="esc back"
          options={listOptions()}
          notice={message() ? {text: message(), tone: 'error'} : undefined}
          detailLines={active => {
            if (!values().length) {
              return [headers() ? 'No API keys or headers configured yet.' : 'No API keys or settings configured yet.'];
            }
            if (!active?.detail) return [];
            return typeof active.detail === 'string' ? [active.detail] : active.detail;
          }}
          keybinds={[
            {
              id: 'add',
              chord: 'ctrl+a',
              title: headers() ? 'add header' : 'add variable',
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
          closeLabel="esc back"
          options={entryActions()}
          detailLines={() => [visibleValue() ? fieldLabel(visibleValue()!) : 'missing']}
          onClose={backToList}
        />
      </Match>
      <Match when={stage() === 'key'}>
        <OpenDialogPrompt
          width={props.width}
          embedded={props.embedded}
          title={headers() ? 'Name of header' : 'Name of variable'}
          subtitle={props.server.name}
          placeholder={headers() ? 'Authorization or X-API-Key' : 'API_KEY or PORT'}
          initialValue={key()}
          submitLabel="Next"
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
          title={`Value for ${key()}`}
          subtitle={props.server.name}
          description={valueDescription()}
          placeholder={shouldMaskValue() ? 'Paste secret or ${VAR}…' : 'Enter value or ${VAR}…'}
          initialValue={value()}
          masked={shouldMaskValue()}
          submitLabel="Save"
          error={message() || undefined}
          busy={task.busy()}
          busyText={task.cancelling() ? 'Cancelling…' : 'Saving…'}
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
          title={confirmation() === 'secure' ? 'Move secrets to keychain?' : `Remove ${key()}?`}
          subtitle={props.server.name}
          message={
            confirmation() === 'secure'
              ? 'Your system keychain stores the secret values. mcp.json keeps only references.'
              : 'The server will start or connect without this value.'
          }
          details={message() ? [message()] : undefined}
          confirmLabel={confirmation() === 'secure' ? 'Move to keychain' : 'Remove'}
          cancelLabel="Go back"
          confirmTone={confirmation() === 'secure' ? 'accent' : 'error'}
          defaultFocus="cancel"
          busy={task.busy()}
          busyText={task.cancelling() ? 'Cancelling…' : 'Saving…'}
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
          title="Discard these changes?"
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
