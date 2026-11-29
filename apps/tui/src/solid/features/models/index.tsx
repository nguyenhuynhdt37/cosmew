/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, Show, untrack, type Accessor} from 'solid-js';
import {isCodingModel, type ModelInfo, type Provider} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
const useTextInput = (handler: NonNullable<import('../../contexts/keymap').KeybindingOptions['onKey']>) =>
  useKeybindings(
    {},
    {
      onKey: handler,
    },
  );
import {useOverlay} from '../../contexts/overlay';
import {KeyHint, TextLine} from '../../ui';
import {Dialog, PickerDialog, TextEntry, useDialogRefresh, useDialogTask, type DialogProps} from '../picker';
function useEffortMetadata(accountId: Accessor<string | undefined>, modelId: Accessor<string | undefined>) {
  const client = useClient();
  const [loading, setLoading] = createSignal(false);
  createEffect(() => {
    const account = accountId();
    const model = modelId();
    let mounted = true;
    const pending = untrack(() =>
      client.refreshModelMetadata({
        accountId: account,
        modelId: model,
      }),
    );
    setLoading(!!pending);
    void pending?.finally(() => {
      if (mounted) setLoading(false);
    });
    onCleanup(() => {
      mounted = false;
    });
  });
  return loading;
}
import {levelsFor, modelLimitsLabel, effortNotice, hasBudgetHint} from '../../../core/features/models/logic';
export {modelLimitsLabel} from '../../../core/features/models/logic';
const budgetHint = (model?: ModelInfo | null, provider?: Provider | null) =>
  hasBudgetHint(model, provider) ? (
    <TextLine wrap="truncate-end">Budget-based thinking: level sets the token budget</TextLine>
  ) : null;
export interface ModelsDialogProps extends DialogProps {
  accountId?: string;
  onChanged?: () => void;
  isStreaming?: boolean;
}
export function ModelsDialog(input: ModelsDialogProps) {
  const props = input;
  const {accountId, onChanged} = input;
  const client = useClient();
  const router = useOverlay();
  const {revision} = useDialogRefresh();
  const status = createMemo(() => {
    revision();
    return client.status();
  });
  const task = useDialogTask();
  const [account, setAccount] = createSignal(accountId);
  const [manual, setManual] = createSignal(false);
  const [model, setModel] = createSignal<string | null>(null);
  const [chosenEffort, setChosenEffort] = createSignal('default');
  const [showAll, setShowAll] = createSignal(false);
  const allModels = createMemo(() => {
    revision();
    return client.cachedModels(account());
  });
  const selection = createMemo(() => {
    revision();
    return status().selection;
  });
  const selectedId = createMemo(() =>
    selection()?.accountId === (account() ?? status().activeAccount?.id) ? selection()?.modelId : undefined,
  );
  const codingModels = createMemo(() => allModels().filter(m => isCodingModel(m, selectedId())));
  const hidden = createMemo(() => allModels().length - codingModels().length);
  const models = createMemo(() => (showAll() ? allModels() : codingModels()));
  const chosen = createMemo(() => models().find(m => m.id === model()));
  const provider = createMemo(() => {
    revision();
    return client
      .status()
      .providers.find(
        p => p.id === client.listAccounts().find(a => a.id === (account() ?? status().activeAccount?.id))?.providerId,
      );
  });
  /** Highlighted model and the effort ←/→ picked for it (the list's Enter applies both). */
  const [highlight, setHighlight] = createSignal<string>();
  const [effortPick, setEffortPick] = createSignal<Record<string, string>>({});
  const [note, setNote] = createSignal('');
  const highlighted = createMemo(
    () => models().find(m => m.id === highlight()) ?? models().find(m => m.id === status().selection?.modelId),
  );
  const loading = useEffortMetadata(
    () => account(),
    () => chosen()?.id ?? highlighted()?.id,
  );
  const stepEffort = (step: 1 | -1) => {
    const efforts = levelsFor(highlighted());
    if (!highlighted() || !efforts.length) {
      setNote(effortNotice(highlighted(), provider()));
      return;
    }
    const at = efforts.indexOf(effortPick()[highlighted()!.id] ?? status().reasoningEffort ?? '');
    const next = efforts[Math.max(0, Math.min(efforts.length - 1, (at < 0 ? efforts.length - 1 : at) + step))]!;
    setEffortPick(old => ({
      ...old,
      [highlighted()!.id]: next,
    }));
    setNote('');
  };
  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:decreaseEffort': () => stepEffort(-1),
        'modelPicker:increaseEffort': () => stepEffort(1),
        'modelPicker:sessionOnly': () => {
          if (highlighted()) select(highlighted()!.id, effortPick()[highlighted()!.id], true);
        },
      },
    },
    {
      isActive: () => !manual() && !model() && !task.busy(),
    },
  );
  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:sessionOnly': () => {
          if (chosen() && chosenEffort() !== 'back') select(chosen()!.id, chosenEffort(), true);
        },
      },
    },
    {
      isActive: () => !!chosen() && !task.busy(),
    },
  );
  const select = (id: string, effort?: string, sessionOnly = false) =>
    void task.run(async signal => {
      if (input.isStreaming) {
        task.setMessage('Cancel the active response before changing model.');
        return;
      }
      if (sessionOnly)
        await callClient(client, 'selectModel', id, {
          accountId: account(),
          scope: 'session',
        });
      else if (account() && account() !== status().activeAccount?.id)
        await client.switchAccount(account()!, true, id, signal);
      else await callClient(client, 'selectModel', id);
      if (signal.aborted) return;
      if (effort)
        await callClient(
          client,
          'setReasoningEffort',
          effort,
          sessionOnly
            ? {
                scope: 'session',
              }
            : undefined,
        );
      onChanged?.();
      router.close();
    });
  useKeymap(
    {
      history: () =>
        void task.run(async signal => {
          await client.discoverModels({
            accountId: account(),
            signal,
          });
        }),
    },
    {
      isActive: () => !manual() && !model(),
    },
  );
  useTextInput((input, key) => {
    if (key.eventType === 'release') return;
    if (manual() || model() || task.busy()) return;
    if (key.ctrl && input === 'a') setManual(true);
    if (key.tab && !accountId) {
      const accounts = client.listAccounts().filter(a => a.status !== 'logged-out');
      const index = accounts.findIndex(a => a.id === (account() ?? status().activeAccount?.id));
      setAccount(accounts[(index + (key.shift ? accounts.length - 1 : 1)) % accounts.length]?.id);
    }
  });
  const renderView = () => {
    if (manual())
      return (
        <Dialog title="Manual model ID" {...props} message={task.message()}>
          <TextEntry
            label="Model"
            maxLength={200}
            onSubmit={value =>
              void task.run(async () => {
                if (input.isStreaming) {
                  task.setMessage('Cancel the active response first.');
                  return;
                }
                const added = await callClient(client, 'addManualModel', value.trim(), account());
                setModel(added.id);
                setManual(false);
              })
            }
          />
        </Dialog>
      );
    if (chosen())
      return (
        <PickerDialog
          title={`Model · ${chosen()!.id}`}
          {...props}
          message={task.message() || (loading() ? 'Loading effort levels…' : effortNotice(chosen(), provider()))}
          items={[
            {
              id: 'default',
              label: 'Auto · provider default',
            },
            ...levelsFor(chosen()).map(id => ({
              id,
              label: id,
            })),
            {
              id: 'back',
              label: 'Back to models',
            },
          ]}
          onHighlight={item => setChosenEffort(item.id)}
          onSelect={item => (item.id === 'back' ? setModel(null) : select(chosen()!.id, item.id))}
        >
          {budgetHint(chosen(), provider())}
        </PickerDialog>
      );
    return (
      <PickerDialog
        title="Model / Reasoning effort"
        onTextKey={input => {
          if (input !== 'a') return false;
          setShowAll(value => !value);
          return true;
        }}
        {...props}
        message={task.busy() ? 'Discovering models…' : loading() ? 'Loading effort levels…' : task.message()}
        items={models().map(m => {
          const limits = modelLimitsLabel(m);
          const efforts = levelsFor(m).join(' · ') || 'No effort levels known · provider default';
          return {
            id: m.id,
            keywords: m.name,
            label: m.id,
            current: m.id === status().selection?.modelId,
            description: limits ? `${limits} · ${efforts}` : efforts,
          };
        })}
        onHighlight={item => setHighlight(item.id)}
        onSelect={item => (effortPick()[item.id] ? select(item.id, effortPick()[item.id]) : setModel(item.id))}
      >
        {hidden() > 0 && (
          <TextLine>{`${hidden()} non-coding models ${showAll() ? 'shown · press a to hide' : 'hidden · press a to show all'}`}</TextLine>
        )}
        <TextLine wrap="truncate-end">{`Account: ${client.listAccounts().find(a => a.id === (account() ?? status().activeAccount?.id))?.alias ?? 'No account'}`}</TextLine>
        <KeyHint keys="s" label="session only · Tab account" />
        <KeyHint keys="Ctrl+R" label="discover · Ctrl+A manual" />
        {budgetHint(highlighted(), provider())}
        {highlighted() && levelsFor(highlighted()).length ? (
          <TextLine>{`←/→ effort: ${effortPick()[highlighted()!.id] ?? status().reasoningEffort ?? 'default'}${note() ? ' · ' + note() : ''}`}</TextLine>
        ) : (
          <TextLine>{note() || effortNotice(highlighted(), provider())}</TextLine>
        )}
      </PickerDialog>
    );
  };
  return (
    <Show when={manual() ? 'manual' : chosen() ? `chosen:${chosen()!.id}` : `models:${account() ?? 'active'}`} keyed>
      {_ => renderView()}
    </Show>
  );
}
export function EffortDialog(input: ModelsDialogProps) {
  const props = input;
  const {onChanged} = input;
  const client = useClient();
  const {revision} = useDialogRefresh();
  const status = createMemo(() => {
    revision();
    return client.status();
  });
  const loading = useEffortMetadata(
    () => status().activeAccount?.id,
    () => status().activeModel?.id,
  );
  const router = useOverlay();
  const task = useDialogTask();
  const efforts = createMemo(() => levelsFor(status().activeModel));
  const levels = createMemo(() => ['default', ...efforts()]);
  const [slider, setSlider] = createSignal(Math.max(0, levels().indexOf(status().reasoningEffort ?? 'default')));
  const apply = (id: string, sessionOnly = false) =>
    void task.run(async () => {
      if (input.isStreaming) {
        task.setMessage('Cancel the active response first.');
        return;
      }
      await callClient(
        client,
        'setReasoningEffort',
        id,
        sessionOnly
          ? {
              scope: 'session',
            }
          : undefined,
      );
      onChanged?.();
      router.close();
    });
  // Enter saves the preference; s applies only to this session.
  useKeybindings(
    {
      EffortSlider: {
        'effort:decrease': () => {
          setSlider(at => Math.max(0, at - 1));
        },
        'effort:increase': () => {
          setSlider(at => Math.min(levels().length - 1, at + 1));
        },
        'effort:confirm': () => apply(levels()[Math.min(slider(), levels().length - 1)]!),
        'effort:sessionOnly': () => apply(levels()[Math.min(slider(), levels().length - 1)]!, true),
      },
    },
    {
      isActive: () => !task.busy(),
    },
  );
  return (
    <PickerDialog
      title="Reasoning effort"
      {...props}
      message={
        task.message() ||
        (loading() ? 'Loading effort levels…' : effortNotice(status().activeModel, status().activeProvider))
      }
      hint={
        efforts().length
          ? '←/→ to adjust · Enter to save · s session only · Esc to cancel'
          : 'Enter to reset · s session only · Esc to cancel'
      }
      filterable={false}
      cursor={slider()}
      onCursorChange={setSlider}
      items={[
        {
          id: 'default',
          label: 'Auto · provider default',
          current: !status().reasoningEffort || status().reasoningEffort === 'default',
        },
        ...efforts().map(id => ({
          id,
          label: id,
          current: status().reasoningEffort === id,
        })),
      ]}
      onSelect={item =>
        void task.run(async () => {
          if (input.isStreaming) {
            task.setMessage('Cancel the active response first.');
            return;
          }
          await callClient(client, 'setReasoningEffort', item.id);
          onChanged?.();
          router.close();
        })
      }
    >
      {budgetHint(status().activeModel, status().activeProvider)}
    </PickerDialog>
  );
}
