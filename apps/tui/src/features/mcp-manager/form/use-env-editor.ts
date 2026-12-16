import {createMemo, createSignal} from 'solid-js';
import type {McpManagedServer, McpManagementAction, McpManagerSnapshot} from '@cosmew/sdk';
import {useClient} from '../../../contexts/client';
import {useTranslateText} from '../../../contexts/ui-language';
import {setupError, useSetupTask} from '../hooks/use-setup-task';
import {
  buildEnvEntryActions,
  buildEnvListOptions,
  buildEnvUpdateAction,
  isSensitiveEnvName,
  shouldMaskEnvValue,
  validateEnvKey,
} from './env-helpers';

export type EnvEditorStage = 'list' | 'actions' | 'key' | 'value' | 'confirm' | 'discard';

export interface EnvEditorProps {
  server: McpManagedServer;
  width: number;
  embedded?: boolean;
  initialKey?: string;
  readClipboard?: () => Promise<string | undefined>;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onBack: () => void;
}

export function useEnvEditor(props: EnvEditorProps) {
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
  const [stage, setStage] = createSignal<EnvEditorStage>(props.initialKey ? 'value' : 'list');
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

  const confirmAction = () =>
    run(confirmation() === 'secure' ? {type: 'secure-env', name: props.server.name} : update(null));

  const keepEditing = () => {
    setMessage('');
    setStage(discardFrom());
  };

  const discardChanges = () => {
    if (adding() || props.initialKey) {
      backToList();
    } else {
      setValue('');
      setMessage('');
      setStage('actions');
    }
  };

  return {
    tr,
    task,
    headers,
    values,
    title,
    stage,
    key,
    setKey,
    value,
    setValue,
    visibleValue,
    shouldMaskValue,
    message,
    setMessage,
    confirmation,
    listOptions,
    entryActions,
    backToList,
    startAdd,
    finishKey,
    finishValue,
    editBack,
    confirmBack,
    confirmAction,
    keepEditing,
    discardChanges,
  };
}
