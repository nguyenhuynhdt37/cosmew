/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createMemo, createSignal, onCleanup, onMount, Show, type Accessor} from 'solid-js';
import type {ModelInfo, Provider, Selection} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {TextLine} from '../../ui';
import {Dialog, PickerDialog, TextEntry, useDialogRefresh, useDialogTask, type DialogProps} from '../picker';
import {ConnectDialog} from '../connect';
import {
  buildModelPickerItems,
  effortNotice,
  hasBudgetHint,
  levelsFor,
  type ModelPickerEntry,
} from '../../../core/features/models/logic';

export {modelLimitsLabel} from '../../../core/features/models/logic';

function useEffortMetadata(
  accountId: Accessor<string | undefined>,
  modelId: Accessor<string | undefined>,
  model: Accessor<ModelInfo | undefined>,
) {
  const client = useClient();
  const [loading, setLoading] = createSignal(false);
  const targetAccount = createMemo(accountId);
  const targetModelId = createMemo(modelId);
  const needsMetadata = createMemo(() => {
    const target = model();
    return !!target && !target.reasoningEfforts?.length && target.capabilities.reasoning !== 'unsupported';
  });
  createEffect(() => {
    const account = targetAccount();
    const id = targetModelId();
    setLoading(false);
    if (!account || !id || !needsMetadata()) return;

    let active = true;
    const timer = setTimeout(() => {
      const pending = client.refreshModelMetadata({accountId: account, modelId: id});
      setLoading(!!pending);
      void pending
        ?.catch(() => {})
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 120);
    onCleanup(() => {
      active = false;
      clearTimeout(timer);
    });
  });
  return loading;
}

const budgetHint = (model?: ModelInfo | null, provider?: Provider | null) =>
  hasBudgetHint(model, provider) ? (
    <TextLine wrap="truncate-end">Budget-based thinking: level sets the token budget</TextLine>
  ) : null;

interface PendingAccountSwitch {
  accountId: string;
  modelId: string;
  providerName: string;
  accountAlias?: string;
  effort?: string;
}

export interface ModelsDialogProps extends DialogProps {
  accountId?: string;
  onChanged?: () => void;
  isStreaming?: boolean;
  readClipboard?: () => Promise<string | undefined>;
  afterLogin?: {accountId: string; modelId?: string};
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

  const [manual, setManual] = createSignal(false);
  const [effortTarget, setEffortTarget] = createSignal<{accountId: string; model: ModelInfo} | null>(null);
  const [chosenEffort, setChosenEffort] = createSignal('default');
  const [pendingSwitch, setPendingSwitch] = createSignal<PendingAccountSwitch | null>(null);
  const [showAll, setShowAll] = createSignal(false);
  const [searchQuery, setSearchQuery] = createSignal('');
  const [highlightId, setHighlightId] = createSignal<string>();
  const [effortPick, setEffortPick] = createSignal<Record<string, string>>({});
  const [note, setNote] = createSignal('');

  const built = createMemo(() => {
    revision();
    return buildModelPickerItems({
      accounts: client.listAccounts(),
      providers: client.listProviders(),
      integrations: client.listIntegrations(),
      cachedModels: id => client.cachedModels(id),
      recentModels: client.recentModels(),
      activeSelection: status().selection,
      activeAccountId: accountId ?? status().activeAccount?.id,
      showAll: showAll() || !!searchQuery(),
    });
  });

  const items = createMemo(() => built().items);
  const hidden = createMemo(() => built().hiddenNonCoding);

  const highlightedEntry = createMemo<ModelPickerEntry | undefined>(() => {
    const list = items();
    return (
      list.find(item => item.id === highlightId()) ??
      list.find(item => item.current) ??
      list.find(item => item.kind !== 'disconnected') ??
      list[0]
    );
  });

  const activeProviderFor = (providerId?: string): Provider | undefined => {
    revision();
    if (!providerId) return undefined;
    return (
      client.listProviders().find(p => p.id === providerId) ??
      client.listIntegrations().find(i => i.provider.id === providerId)?.provider
    );
  };

  const highlightedModel = createMemo(() => highlightedEntry()?.model);
  const highlightedProvider = createMemo(() => activeProviderFor(highlightedEntry()?.providerId));
  const effortTargetProvider = createMemo(() => {
    const target = effortTarget();
    if (!target) return undefined;
    const acc = client.listAccounts().find(a => a.id === target.accountId);
    return activeProviderFor(acc?.providerId);
  });

  const loading = useEffortMetadata(
    () => effortTarget()?.accountId ?? highlightedEntry()?.accountId,
    () => effortTarget()?.model.id ?? highlightedEntry()?.modelId,
    () => effortTarget()?.model ?? highlightedModel(),
  );

  const effortKey = (accId: string, modelId: string) => `${accId}:${modelId}`;

  const stepEffort = (step: 1 | -1) => {
    const entry = highlightedEntry();
    if (!entry || entry.kind === 'disconnected' || !entry.accountId || !entry.model) {
      setNote('Connect this provider first to configure reasoning effort.');
      return;
    }
    const efforts = levelsFor(entry.model);
    if (!efforts.length) {
      setNote(effortNotice(entry.model, highlightedProvider()));
      return;
    }
    const key = effortKey(entry.accountId, entry.model.id);
    const at = efforts.indexOf(effortPick()[key] ?? status().reasoningEffort ?? '');
    const next = efforts[Math.max(0, Math.min(efforts.length - 1, (at < 0 ? efforts.length - 1 : at) + step))]!;
    setEffortPick(old => ({...old, [key]: next}));
    setNote('');
  };

  const applySelection = (
    targetAccountId: string,
    targetModelId: string,
    effort?: string,
    options?: {sessionOnly?: boolean; continueHistory?: boolean},
  ) =>
    void task.run(async signal => {
      if (input.isStreaming) {
        task.setMessage('Cancel the active response before changing model.');
        return;
      }
      const sessionOnly = Boolean(options?.sessionOnly);
      const activeSession = client.activeSession();
      const currentAccountId = activeSession?.selection.accountId ?? status().activeAccount?.id;
      const switchingAccount = Boolean(currentAccountId && targetAccountId !== currentAccountId);
      const hasHistory = (activeSession?.messages.length ?? 0) > 0;
      if (switchingAccount && sessionOnly) {
        task.setMessage('Press Enter to switch to another account.');
        return;
      }

      // ADR 0009: switching to another account with an active conversation requires explicit confirmation.
      if (switchingAccount && hasHistory && options?.continueHistory === undefined) {
        const targetAcc = client.listAccounts().find(a => a.id === targetAccountId);
        const targetProvider = activeProviderFor(targetAcc?.providerId);
        setPendingSwitch({
          accountId: targetAccountId,
          modelId: targetModelId,
          providerName: targetProvider?.name ?? targetAcc?.providerId ?? 'provider',
          accountAlias: targetAcc?.alias,
          effort,
        });
        return;
      }

      if (!client.cachedModels(targetAccountId).some(m => m.id === targetModelId)) {
        task.setMessage('This model was not found in the account catalog. Refresh or add its model ID manually.');
        return;
      }

      if (switchingAccount && hasHistory && options?.continueHistory) {
        await client.switchAccount(targetAccountId, true, targetModelId, signal);
      } else {
        await callClient(client, 'selectModel', targetModelId, {
          accountId: targetAccountId,
          scope: sessionOnly ? 'session' : undefined,
          freshContext: switchingAccount && hasHistory,
        });
      }

      if (signal.aborted) return;
      if (effort) {
        await callClient(client, 'setReasoningEffort', effort, sessionOnly ? {scope: 'session'} : undefined);
      }
      setPendingSwitch(null);
      setEffortTarget(null);
      onChanged?.();
      router.close();
    });

  onMount(() => {
    const target = input.afterLogin;
    if (!target) return;
    if (target.modelId) applySelection(target.accountId, target.modelId);
    else task.setMessage('Provider connected. Select a model.');
  });

  const openAfterLogin = (selection?: Partial<Selection> & {accountId: string}) =>
    router.open('models', () => <ModelsDialog {...props} afterLogin={selection} />);

  const handleSelectEntry = (entry: ModelPickerEntry) => {
    if (task.busy()) return;
    if (input.isStreaming) {
      task.setMessage('Cancel the active response before changing model.');
      return;
    }
    if (entry.kind === 'disconnected') {
      router.open('connect', () => (
        <ConnectDialog
          {...props}
          initialProviderId={entry.providerId}
          pendingModelId={entry.modelId}
          onChanged={onChanged}
          onOpenModels={id =>
            router.open('models', () => <ModelsDialog {...props} accountId={id} onChanged={onChanged} />)
          }
          onCancel={() => openAfterLogin()}
          onConnected={(accountId, modelId) => openAfterLogin({accountId, modelId})}
        />
      ));
      return;
    }

    if (!entry.accountId) return;
    if (!entry.modelId) {
      refreshModels(entry.accountId);
      return;
    }
    const stagedEffort = effortPick()[effortKey(entry.accountId, entry.modelId)];
    applySelection(entry.accountId, entry.modelId, stagedEffort);
  };

  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:decreaseEffort': () => stepEffort(-1),
        'modelPicker:increaseEffort': () => stepEffort(1),
        'modelPicker:sessionOnly': () => {
          const entry = highlightedEntry();
          if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.modelId) {
            applySelection(entry.accountId, entry.modelId, effortPick()[effortKey(entry.accountId, entry.modelId)], {
              sessionOnly: true,
            });
          }
        },
        'modelPicker:showAll': () => setShowAll(value => !value),
      },
    },
    {
      isActive: () => !manual() && !effortTarget() && !pendingSwitch() && !task.busy(),
    },
  );

  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:sessionOnly': () => {
          const target = effortTarget();
          if (target && chosenEffort() !== 'back') {
            applySelection(target.accountId, target.model.id, chosenEffort(), {sessionOnly: true});
          }
        },
      },
    },
    {
      isActive: () => !!effortTarget() && !task.busy(),
    },
  );

  const refreshModels = (targetAccountId?: string) =>
    void task.run(async signal => {
      if (!targetAccountId) {
        task.setMessage('Connect a provider first to discover models.');
        return;
      }
      await client.discoverModels({accountId: targetAccountId, signal});
    });

  useKeymap(
    {history: () => refreshModels(highlightedEntry()?.accountId ?? accountId ?? status().activeAccount?.id)},
    {isActive: () => !manual() && !effortTarget() && !pendingSwitch()},
  );

  useKeybindings(
    {},
    {
      isActive: () => !manual() && !effortTarget() && !pendingSwitch() && !task.busy(),
      onKey: (ch, key) => {
        if (key.eventType === 'release') return;
        if (key.ctrl && ch === 'a') {
          setManual(true);
          return true;
        }
        if ((key.ctrl && ch === 'e') || key.tab) {
          const entry = highlightedEntry();
          if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.model) {
            setEffortTarget({accountId: entry.accountId, model: entry.model});
            return true;
          }
        }
      },
    },
  );

  const renderView = () => {
    const switching = pendingSwitch();
    if (switching) {
      return (
        <PickerDialog
          title={`Switch to ${switching.providerName} · ${switching.modelId}`}
          {...props}
          filterable={false}
          initialItem="cancel"
          message={task.message()}
          hint="↑/↓ move · Enter confirm · Esc back"
          onCancel={() => setPendingSwitch(null)}
          items={[
            {
              id: 'fresh',
              label: 'Start fresh conversation',
              description: 'Starts new context; previous chat is kept in /resume',
            },
            {
              id: 'continue',
              label: 'Continue current conversation',
              description: 'Transfers committed chat history to this account',
            },
            {
              id: 'cancel',
              label: 'Cancel',
            },
          ]}
          onSelect={item => {
            if (item.id === 'cancel') {
              setPendingSwitch(null);
              return;
            }
            applySelection(switching.accountId, switching.modelId, switching.effort, {
              continueHistory: item.id === 'continue',
            });
          }}
        >
          <TextLine>{`Account: ${switching.accountAlias ?? switching.providerName}`}</TextLine>
        </PickerDialog>
      );
    }

    if (manual()) {
      const targetAccountId = highlightedEntry()?.accountId ?? accountId ?? status().activeAccount?.id;
      return (
        <Dialog title="Manual model ID" {...props} message={task.message()}>
          <TextEntry
            label="Model ID"
            maxLength={200}
            stripWhitespace
            hint="Enter save model · Esc back"
            onCancel={() => setManual(false)}
            onSubmit={value =>
              void task.run(async () => {
                if (input.isStreaming) {
                  task.setMessage('Cancel the active response first.');
                  return;
                }
                if (!targetAccountId) {
                  task.setMessage('Connect a provider first before adding a manual model ID.');
                  return;
                }
                const added = await callClient(client, 'addManualModel', value.trim(), targetAccountId);
                setManual(false);
                setEffortTarget({accountId: targetAccountId, model: added});
              })
            }
          />
        </Dialog>
      );
    }

    const target = effortTarget();
    if (target) {
      return (
        <PickerDialog
          title={`Effort · ${target.model.id}`}
          {...props}
          filterable={false}
          message={
            task.message() ||
            (loading() ? 'Loading effort levels…' : effortNotice(target.model, effortTargetProvider()))
          }
          hint="↑/↓ move · Enter select · Ctrl+S session only · Esc back"
          onCancel={() => setEffortTarget(null)}
          items={[
            {
              id: 'default',
              label: 'Auto · provider default',
            },
            ...levelsFor(target.model).map(id => ({
              id,
              label: id,
            })),
            {
              id: 'back',
              label: 'Back to models',
            },
          ]}
          onHighlight={item => setChosenEffort(item.id)}
          onSelect={item =>
            item.id === 'back' ? setEffortTarget(null) : applySelection(target.accountId, target.model.id, item.id)
          }
        >
          {budgetHint(target.model, effortTargetProvider())}
        </PickerDialog>
      );
    }

    const activeEntry = highlightedEntry();
    const activeEffort =
      activeEntry?.accountId && activeEntry?.modelId
        ? (effortPick()[effortKey(activeEntry.accountId, activeEntry.modelId)] ?? status().reasoningEffort ?? 'default')
        : 'default';

    return (
      <PickerDialog
        title="Select model"
        filterable
        showSearch
        placeholder="Search models or providers"
        onQueryChange={setSearchQuery}
        {...props}
        message={task.busy() ? 'Discovering models…' : loading() ? 'Loading effort levels…' : task.message()}
        hint="Type to search · Enter select · ←/→ or Ctrl+E effort · Ctrl+R refresh · Esc close"
        items={items()}
        onHighlight={item => {
          setHighlightId(item.id);
          setNote('');
        }}
        onSelect={handleSelectEntry}
      >
        {hidden() > 0 && !searchQuery() && (
          <TextLine>{`${hidden()} non-coding models · Alt+A ${showAll() ? 'hide' : 'show all'}`}</TextLine>
        )}
        {budgetHint(highlightedModel(), highlightedProvider())}
        {activeEntry?.kind === 'disconnected' ? (
          <TextLine>{`${activeEntry.providerName} is not connected · press Enter to sign in`}</TextLine>
        ) : highlightedModel() && levelsFor(highlightedModel()).length ? (
          <TextLine>{`←/→ effort: ${activeEffort}${note() ? ' · ' + note() : ''}`}</TextLine>
        ) : highlightedModel() ? (
          <TextLine>{note() || effortNotice(highlightedModel(), highlightedProvider())}</TextLine>
        ) : null}
      </PickerDialog>
    );
  };

  return (
    <Show
      when={
        pendingSwitch()
          ? `confirm:${pendingSwitch()!.accountId}:${pendingSwitch()!.modelId}`
          : manual()
            ? 'manual'
            : effortTarget()
              ? `effort:${effortTarget()!.accountId}:${effortTarget()!.model.id}`
              : `models:${accountId ?? 'all'}`
      }
      keyed
    >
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
    () => status().activeModel ?? undefined,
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
      await callClient(client, 'setReasoningEffort', id, sessionOnly ? {scope: 'session'} : undefined);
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
