/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {For, createEffect, createMemo, createSignal, onCleanup, onMount, Show, type Accessor} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {ModelInfo, Provider, Selection} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  ClickableFooterBar,
  InspectorActions,
  ListPicker,
  MasterDetailPane,
  StudioEmptyState,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  Text,
  TextLine,
  canSplitMasterDetail,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type FooterActionItem,
  type InspectorActionItem,
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioOverviewTone,
  type StudioTabItem,
} from '../../ui';
import {
  Dialog,
  PickerDialog,
  TextEntry,
  useDialogRefresh,
  useDialogSize,
  useDialogTask,
  type DialogProps,
} from '../picker';
import {ConnectDialog} from '../connect';
import {
  buildModelPickerItems,
  effortNotice,
  hasBudgetHint,
  levelsFor,
  modelLimitsLabel,
  stepEffort as cycleEffort,
  type ModelPickerEntry,
} from '../../../core/features/models/logic';

export {modelLimitsLabel} from '../../../core/features/models/logic';

type ModelsStudioTab = 'all' | 'recent' | 'add';
type ModelsActiveTab = 'all' | 'recent';

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

function formatTokenLimit(tokens: number): string {
  if (tokens >= 1_000_000) {
    if (tokens === 1_048_576 || tokens === 1_000_000) return '1M';
    if (tokens === 2_097_152 || tokens === 2_000_000) return '2M';
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? String(millions) : millions.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    if (tokens >= 4096 && tokens % 1024 === 0 && tokens % 1000 !== 0) return `${tokens / 1024}k`;
    if (tokens % 1000 === 0) return `${tokens / 1000}k`;
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

function formatModelPricing(pricing: ModelInfo['pricing']): {value: string; tone?: StudioOverviewTone} | undefined {
  if (!pricing) return undefined;
  const {inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion} = pricing;
  if ([inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion].every(rate => !rate)) {
    return {value: 'Free', tone: 'success'};
  }
  const dollars = (rate: number) => (rate > 0 && rate < 0.01 ? String(rate) : String(Number(rate.toFixed(2))));
  return {value: `$${dollars(inputPerMillion)}/$${dollars(outputPerMillion)} per 1M`};
}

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
  const terminal = useTerminalSize();
  const theme = useTheme();
  const ui = useUiTheme();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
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
  const [tab, setTab] = createSignal<ModelsActiveTab>('all');
  const MODEL_QUERY_STATE_KEY = 'Select model:__restoreQuery';
  const MODEL_QUERY_RESTORE_FLAG = 'Select model:__restoreFlag';
  const MODEL_HIGHLIGHT_STATE_KEY = 'Select model';
  const shouldRestoreQuery = router.selections.get(MODEL_QUERY_RESTORE_FLAG) === '1';
  const initialQuery = shouldRestoreQuery ? (router.selections.get(MODEL_QUERY_STATE_KEY) ?? '') : '';
  router.selections.delete(MODEL_QUERY_STATE_KEY);
  router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
  const [restoredQuery, setRestoredQuery] = createSignal(initialQuery);
  const [searchQuery, setSearchQuery] = createSignal(initialQuery);
  const [highlightId, setHighlightId] = createSignal<string>();
  const [effortPick, setEffortPick] = createSignal<Record<string, string>>({});
  const [note, setNote] = createSignal('');
  const size = useDialogSize(props);
  const mainInputEnabled = useInputEnabled(() => !manual() && !effortTarget() && !pendingSwitch() && !task.busy());

  const accounts = createMemo(() => {
    revision();
    return client.listAccounts();
  });
  const providers = createMemo(() => {
    revision();
    return client.listProviders();
  });
  const integrations = createMemo(() => {
    revision();
    return client.listIntegrations();
  });

  const built = createMemo(() => {
    revision();
    return buildModelPickerItems({
      accounts: accounts(),
      providers: providers(),
      integrations: integrations(),
      cachedModels: id => client.cachedModels(id),
      recentModels: client.recentModels(),
      activeSelection: status().selection,
      activeAccountId: accountId ?? status().activeAccount?.id,
      showAll: showAll() || !!searchQuery(),
    });
  });

  const items = createMemo(() => built().items);
  const hidden = createMemo(() => built().hiddenNonCoding);
  const recentItems = createMemo(() => items().filter(item => item.group === 'Recent'));
  const allModelCount = createMemo(
    () =>
      items().filter(
        item =>
          item.kind !== 'connect' && item.kind !== 'recent' && (item.kind === 'disconnected' || Boolean(item.modelId)),
      ).length,
  );
  const activeTabItems = createMemo(() => (tab() === 'recent' ? recentItems() : items()));
  const isEmptyRecent = createMemo(() => tab() === 'recent' && recentItems().length === 0);
  const connectedAccountsCount = createMemo(
    () => accounts().filter(a => a.status !== 'logged-out' && a.status !== 'invalid').length,
  );
  const activeModelId = createMemo(() => status().activeModel?.id ?? status().selection?.modelId ?? '');

  const studioTabs = createMemo<readonly StudioTabItem<ModelsStudioTab>[]>(() => [
    {id: 'all', label: 'All Models', compactLabel: 'All', count: allModelCount()},
    {id: 'recent', label: 'Recent', count: recentItems().length},
    {id: 'add', label: '+ Add Model', compactLabel: '+ Add'},
  ]);

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const count = connectedAccountsCount();
    const segments: StudioOverviewSegment[] = [
      {label: `Effort: ${status().reasoningEffort ?? 'default'}`, tone: 'accent'},
      {label: `${count} account${count === 1 ? '' : 's'}`, tone: count > 0 ? 'success' : 'warning'},
    ];
    if (hidden() > 0) {
      segments.push({label: `${hidden()} non-coding`, tone: 'foregroundMuted'});
    }
    return segments;
  });

  const highlightedEntry = createMemo<ModelPickerEntry | undefined>(() => {
    const list = activeTabItems();
    return (
      list.find(item => item.id === highlightId()) ??
      list.find(item => item.current) ??
      list.find(item => item.kind !== 'disconnected') ??
      list[0]
    );
  });

  const activeProviderFor = (providerId?: string): Provider | undefined => {
    if (!providerId) return undefined;
    return (
      providers().find(p => p.id === providerId) ?? integrations().find(i => i.provider.id === providerId)?.provider
    );
  };

  const highlightedModel = createMemo(() => highlightedEntry()?.model);
  const highlightedProvider = createMemo(() => activeProviderFor(highlightedEntry()?.providerId));
  const effortTargetProvider = createMemo(() => {
    const target = effortTarget();
    if (!target) return undefined;
    const acc = accounts().find(a => a.id === target.accountId);
    return activeProviderFor(acc?.providerId);
  });

  const loading = useEffortMetadata(
    () => effortTarget()?.accountId ?? highlightedEntry()?.accountId,
    () => effortTarget()?.model.id ?? highlightedEntry()?.modelId,
    () => effortTarget()?.model ?? highlightedModel(),
  );

  const effortKey = (accId: string, modelId: string) => `${accId}:${modelId}`;

  const isCurrentEntry = (entry?: ModelPickerEntry): boolean =>
    Boolean(
      entry &&
      (entry.current ||
        (entry.accountId &&
          entry.modelId &&
          status().selection?.accountId === entry.accountId &&
          status().selection?.modelId === entry.modelId)),
    );

  const currentEffortFor = (entry?: ModelPickerEntry): string => {
    if (!entry?.accountId || !entry.modelId) return 'default';
    const picked = effortPick()[effortKey(entry.accountId, entry.modelId)];
    if (picked) return picked;
    if (isCurrentEntry(entry)) return status().reasoningEffort ?? entry.model?.defaultReasoningEffort ?? 'default';
    return entry.model?.defaultReasoningEffort ?? 'default';
  };

  const stepEffort = (step: 1 | -1) => {
    const entry = highlightedEntry();
    if (!entry || entry.kind === 'connect') {
      setNote('Press Enter to connect a custom or built-in provider.');
      return;
    }
    if (entry.kind === 'disconnected' || !entry.accountId || !entry.model) {
      setNote('Connect this provider first to configure reasoning effort.');
      return;
    }
    const efforts = levelsFor(entry.model);
    if (!efforts.length) {
      setNote(effortNotice(entry.model, highlightedProvider()));
      return;
    }
    const key = effortKey(entry.accountId, entry.model.id);
    const next = cycleEffort(efforts, currentEffortFor(entry), step);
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
    if (entry.kind === 'connect') {
      router.selections.set(MODEL_QUERY_STATE_KEY, searchQuery());
      router.selections.set(MODEL_HIGHLIGHT_STATE_KEY, entry.id);
      router.push('connect', () => (
        <ConnectDialog
          {...props}
          onChanged={onChanged}
          onOpenModels={id => {
            router.selections.delete(MODEL_QUERY_STATE_KEY);
            router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
            router.open('models', () => <ModelsDialog {...props} accountId={id} onChanged={onChanged} />);
          }}
          onCancel={() => {
            router.selections.set(MODEL_QUERY_RESTORE_FLAG, '1');
            router.close();
          }}
          onConnected={(connectedAccountId, modelId) => {
            router.selections.delete(MODEL_QUERY_STATE_KEY);
            router.selections.delete(MODEL_QUERY_RESTORE_FLAG);
            openAfterLogin({accountId: connectedAccountId, modelId});
          }}
        />
      ));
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

  const canShowMainSplit = createMemo(
    () =>
      !manual() &&
      !effortTarget() &&
      !pendingSwitch() &&
      canSplitMasterDetail(Math.max(20, size.width - 4), availableRows() ?? terminal().rows, 88, 18),
  );

  const listItems = createMemo(() => {
    const source = activeTabItems();
    return canShowMainSplit() ? source.map(item => ({...item, description: undefined})) : source;
  });

  const distinctGroupCount = createMemo(() => {
    const groups = new Set<string>();
    for (const item of listItems()) {
      if (item.group) groups.add(item.group);
    }
    return groups.size;
  });

  const dialogMessage = () =>
    task.busy() ? 'Discovering models…' : loading() ? 'Loading effort levels…' : task.message();

  const listVisibleRows = () => {
    const screenBudget = availableRows();
    if (fullScreen() && screenBudget) {
      const compactRows = screenBudget < 18;
      const tabRows = 1 + (size.width >= 56 ? 1 : 0);
      const overviewRows = size.width < 52 ? 2 : 1;
      const hiddenBannerRows = hidden() > 0 && !searchQuery() && tab() === 'all' ? 1 : 0;
      const budgetRows = !canShowMainSplit() && hasBudgetHint(highlightedModel(), highlightedProvider()) ? 1 : 0;
      const entry = highlightedEntry();
      const hasEffortOrStatusLine = Boolean(
        !isEmptyRecent() &&
        (entry?.kind === 'connect' || entry?.kind === 'disconnected'
          ? !canShowMainSplit()
          : highlightedModel() && (levelsFor(highlightedModel()).length > 0 || !canShowMainSplit())),
      );
      const searchRows = compactRows ? 1 : 3;
      const messageRows = dialogMessage() ? 1 : 0;
      const footerRows = (!compactRows ? 1 : 0) + 1;
      const groupAndOverflow = Math.min(compactRows ? 2 : 5, distinctGroupCount()) + (compactRows ? 1 : 2);
      const chrome =
        2 +
        tabRows +
        overviewRows +
        hiddenBannerRows +
        budgetRows +
        (hasEffortOrStatusLine ? 1 : 0) +
        searchRows +
        messageRows +
        footerRows +
        groupAndOverflow;
      const computed = Math.max(1, screenBudget - chrome);
      return props.visibleRows !== undefined ? Math.min(size.visibleRows, computed) : computed;
    }
    return size.visibleRows;
  };

  const openEffortPicker = () => {
    const entry = highlightedEntry();
    if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.model) {
      setEffortTarget({accountId: entry.accountId, model: entry.model});
    }
  };

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const entry = highlightedEntry();
    if (!entry) {
      if (isEmptyRecent()) {
        return [
          {
            id: 'browse-all',
            label: 'Switch to All Models',
            tone: 'accent',
            hint: 'Tab',
            onTrigger: () => selectStudioTab('all'),
          },
          {
            id: 'manual',
            label: 'Add custom model ID…',
            hint: 'Ctrl+A',
            onTrigger: () => {
              setManual(true);
            },
          },
        ];
      }
      return [];
    }
    if (entry.kind === 'connect') {
      return [
        {
          id: 'connect',
          label: 'Connect or add custom provider',
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => handleSelectEntry(entry),
        },
      ];
    }
    if (entry.kind === 'disconnected') {
      return [
        {
          id: 'signin',
          label: `Sign in to ${entry.providerName}`,
          tone: 'accent',
          hint: 'Enter',
          onTrigger: () => handleSelectEntry(entry),
        },
      ];
    }
    if (!entry.accountId) return [];
    const list: InspectorActionItem[] = [];
    if (entry.modelId) {
      list.push({
        id: 'use-default',
        label: isCurrentEntry(entry) ? 'Keep active (apply effort)' : `Use ${entry.modelId}`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => handleSelectEntry(entry),
      });
      list.push({
        id: 'use-session',
        label: 'Use for this session only',
        hint: 'Ctrl+S',
        onTrigger: () =>
          applySelection(entry.accountId!, entry.modelId!, effortPick()[effortKey(entry.accountId!, entry.modelId!)], {
            sessionOnly: true,
          }),
      });
      if (entry.model) {
        list.push({
          id: 'effort-picker',
          label: `Reasoning effort picker (${currentEffortFor(entry)})`,
          hint: 'Ctrl+E',
          onTrigger: () => {
            setEffortTarget({accountId: entry.accountId!, model: entry.model!});
          },
        });
      }
    }
    list.push({
      id: 'refresh',
      label: 'Refresh models for account',
      hint: 'Ctrl+R',
      onTrigger: () => refreshModels(entry.accountId),
    });
    list.push({
      id: 'manual',
      label: 'Add custom model ID…',
      hint: 'Ctrl+A',
      onTrigger: () => {
        setManual(true);
      },
    });
    return list;
  });

  const focus = useMasterDetailFocus({
    enabled: canShowMainSplit,
    actions: inspectorActions,
    isInputBusy: () => task.busy(),
  });

  const selectStudioTab = (next: ModelsStudioTab) => {
    if (task.busy()) return;
    if (next === 'add') {
      setManual(true);
      return;
    }
    focus.focusMaster();
    setRestoredQuery('');
    setTab(next);
    setNote('');
  };

  const toggleStudioTab = () => {
    selectStudioTab(tab() === 'all' ? 'recent' : 'all');
  };

  const mainFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    const isSplit = canShowMainSplit();
    if (isSplit && focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: 'action'},
        {
          id: 'run',
          keys: 'Enter',
          label: 'run',
          onTrigger: () => focus.invokeAction(focus.actionCursor()),
        },
        {
          id: 'back',
          keys: 'Alt+←/Esc',
          label: 'back',
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const entry = highlightedEntry();
    const canPickEffort = Boolean(entry && entry.kind !== 'disconnected' && entry.accountId && entry.model);
    const selectAction = () => {
      if (isEmptyRecent()) {
        selectStudioTab('all');
        return;
      }
      if (entry) handleSelectEntry(entry);
    };
    const refreshAction = () => refreshModels(entry?.accountId ?? accountId ?? status().activeAccount?.id);

    if (size.width < 52) {
      return [
        {id: 'select', keys: 'Enter', label: isEmptyRecent() ? 'all' : 'select', onTrigger: selectAction},
        {id: 'effort', keys: '←/→', label: 'effort'},
        {id: 'close', keys: 'Esc', label: '', onTrigger: () => router.close()},
      ];
    }
    if (size.width < 68) {
      return [
        {id: 'select', keys: 'Enter', label: isEmptyRecent() ? 'all' : 'select', onTrigger: selectAction},
        {id: 'effort', keys: '←/→', label: 'effort'},
        {
          id: 'add',
          keys: 'Ctrl+A',
          label: 'add',
          onTrigger: () => {
            setManual(true);
          },
        },
        {id: 'close', keys: 'Esc', label: 'close', onTrigger: () => router.close()},
      ];
    }
    const list: FooterActionItem[] = [
      {id: 'select', keys: 'Enter', label: isEmptyRecent() ? 'all models' : 'select', onTrigger: selectAction},
      {id: 'effort', keys: '←/→', label: 'effort'},
      {
        id: 'effort-picker',
        keys: 'Ctrl+E',
        label: 'effort',
        disabled: !canPickEffort,
        onTrigger: openEffortPicker,
      },
      {id: 'refresh', keys: 'Ctrl+R', label: 'refresh', onTrigger: refreshAction},
      {
        id: 'add',
        keys: 'Ctrl+A',
        label: 'add',
        onTrigger: () => {
          setManual(true);
        },
      },
    ];
    if (isSplit && inspectorActions().length > 0) {
      list.push({
        id: 'actions',
        keys: 'Alt+→',
        label: 'actions',
        onTrigger: () => focus.focusDetail(0),
      });
    }
    list.push({id: 'close', keys: 'Esc', label: 'close', onTrigger: () => router.close()});
    return list;
  });

  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:decreaseEffort': () => {
          stepEffort(-1);
        },
        'modelPicker:increaseEffort': () => {
          stepEffort(1);
        },
        'modelPicker:sessionOnly': () => {
          const entry = highlightedEntry();
          if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.modelId) {
            applySelection(entry.accountId, entry.modelId, effortPick()[effortKey(entry.accountId, entry.modelId)], {
              sessionOnly: true,
            });
          }
        },
        'modelPicker:showAll': () => {
          setShowAll(value => !value);
        },
      },
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          toggleStudioTab();
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          toggleStudioTab();
        },
      },
    },
    {
      isActive: () => !manual() && !effortTarget() && !pendingSwitch() && !task.busy() && !focus.detailFocused(),
    },
  );

  useKeybindings(
    {
      Select: {
        'select:accept': () => {
          selectStudioTab('all');
        },
      },
    },
    {
      isActive: () =>
        !manual() && !effortTarget() && !pendingSwitch() && !task.busy() && !focus.detailFocused() && isEmptyRecent(),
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
    {isActive: () => !manual() && !effortTarget() && !pendingSwitch() && !focus.detailFocused()},
  );

  useKeybindings(
    {},
    {
      isActive: () => !manual() && !effortTarget() && !pendingSwitch() && !task.busy() && !focus.detailFocused(),
      onKey: (ch, key) => {
        if (key.eventType === 'release') return;
        if (key.ctrl && ch === 'a') {
          setManual(true);
          return true;
        }
        if (key.ctrl && ch === 'e') {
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
        <Dialog title="Manual model ID" {...props} onClose={() => setManual(false)} message={task.message()}>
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

    const activeEntry = () => highlightedEntry();
    const activeEffort = () => currentEffortFor(activeEntry());
    const savedSelectionId = router.selections.get(MODEL_HIGHLIGHT_STATE_KEY);
    const seedQuery = restoredQuery();
    const initialFiltered = seedQuery
      ? activeTabItems().filter(item =>
          `${item.label} ${item.description ?? ''} ${item.keywords ?? ''} ${item.group ?? ''}`
            .toLocaleLowerCase()
            .includes(seedQuery.toLocaleLowerCase()),
        )
      : activeTabItems();
    const initialCursor = Math.max(
      0,
      initialFiltered.findIndex(item => item.id === savedSelectionId),
    );

    const renderInspector = (detailWidth: number) => {
      const entry = activeEntry();
      if (!entry) {
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <TextLine color={theme.color('foregroundMuted')}>
              {isEmptyRecent()
                ? 'No recently used models yet. Switch to All Models to choose one.'
                : 'Select a model or provider to inspect limits and reasoning effort.'}
            </TextLine>
            <InspectorActions
              actions={inspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }
      if (entry.kind === 'connect') {
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={ui.color('rule')} wrap="truncate-end">
              Connect custom or other provider
            </Text>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <For
                each={wrapText(
                  'Sign in to a built-in AI provider or configure a custom OpenAI-compatible or Anthropic gateway endpoint.',
                  Math.max(16, detailWidth - 2),
                )}
              >
                {line => <TextLine color={theme.color('foregroundMuted')}>{line}</TextLine>}
              </For>
            </Box>
            <InspectorActions
              actions={inspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }
      if (entry.kind === 'disconnected') {
        const provider = highlightedProvider();
        const disconnectedMetaRows: StudioMetaRow[] = [
          {label: 'Status', value: 'Not connected', tone: 'warning'},
          {label: 'Provider', value: entry.providerName},
          ...(provider?.protocol ? [{label: 'Protocol', value: provider.protocol}] : []),
          ...(provider?.baseURL ? [{label: 'Endpoint', value: provider.baseURL}] : []),
        ];
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={ui.color('rule')} wrap="truncate-end">
              {safeText(entry.modelId ? `${entry.modelId} · ${entry.providerName}` : entry.providerName)}
            </Text>
            <StudioSection title="Model details" width={detailWidth} divider marginTop={1}>
              <StudioMetaGrid width={detailWidth} rows={disconnectedMetaRows} />
            </StudioSection>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <StudioProblemCard
                title="Provider not connected"
                explanation={`Sign in to ${entry.providerName} to load live models and start coding with this provider. Credentials are stored safely in your OS keyring.`}
                quickFixLabel="press Enter (Sign in)"
                onQuickFix={() => handleSelectEntry(entry)}
                isActive={!task.busy()}
                width={Math.max(16, detailWidth - 2)}
              />
            </Box>
            <InspectorActions
              actions={inspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }
      const m = entry.model;
      const provider = highlightedProvider();
      const effs = levelsFor(m);
      const effOptions = ['default', ...effs];
      const pricing = m ? formatModelPricing(m.pricing) : undefined;
      const metaRows: StudioMetaRow[] = [
        {
          label: 'Status',
          value: isCurrentEntry(entry) ? '✔ Active model' : 'Connected',
          tone: isCurrentEntry(entry) ? 'success' : 'foregroundMuted',
        },
        {
          label: 'Provider',
          value: `${entry.providerName}${entry.accountAlias ? ` (${entry.accountAlias})` : ''}`,
        },
      ];
      if (m) {
        metaRows.push({
          label: 'Capabilities',
          value: modelLimitsLabel(m, true) || 'Standard text',
        });
        if (m.contextLimit !== null) {
          metaRows.push({
            label: 'Context',
            value: `${formatTokenLimit(m.contextLimit)} tokens`,
            tone: 'info',
          });
        }
        if (m.outputLimit !== null) {
          metaRows.push({
            label: 'Max output',
            value: `${formatTokenLimit(m.outputLimit)} tokens`,
          });
        }
      }
      if (provider?.protocol) {
        metaRows.push({label: 'Protocol', value: provider.protocol});
      }
      if (pricing) {
        metaRows.push({label: 'Pricing', value: pricing.value, tone: pricing.tone});
      }
      return (
        <Box flexDirection="column" width={detailWidth} minWidth={0}>
          <Text bold color={ui.color('rule')} wrap="truncate-end">
            {safeText(entry.modelId ?? entry.label)}
          </Text>
          <StudioSection title="Model details" width={detailWidth} divider marginTop={1}>
            <StudioMetaGrid width={detailWidth} rows={metaRows} />
          </StudioSection>
          <Show when={m}>
            {modelInfo => (
              <>
                <Show when={modelInfo().capabilities.tools === 'unsupported'}>
                  <Box marginTop={1} flexDirection="column" minWidth={0}>
                    <StudioProblemCard
                      title="Tools disabled (Chat only)"
                      explanation="This model does not support tool calling; coding tools will be unavailable."
                      tone="warning"
                      width={Math.max(16, detailWidth - 2)}
                    />
                  </Box>
                </Show>
                <StudioSection title="Reasoning effort (←/→ or click)" width={detailWidth} marginTop={1}>
                  <Show
                    when={effs.length > 0}
                    fallback={
                      <For each={wrapText(effortNotice(modelInfo(), provider), Math.max(16, detailWidth - 2))}>
                        {line => <TextLine color={theme.color('foregroundMuted')}>{line}</TextLine>}
                      </For>
                    }
                  >
                    <Box flexWrap="wrap">
                      <For each={effOptions}>
                        {(level, at) => {
                          const picked = () => activeEffort() === level;
                          return (
                            <Box
                              marginLeft={at() ? 1 : 0}
                              onMouseDown={event => {
                                if (!isPrimaryClick(event)) return;
                                event.stopPropagation();
                                if (mainInputEnabled() && entry.accountId && entry.modelId) {
                                  setEffortPick(old => ({
                                    ...old,
                                    [effortKey(entry.accountId!, entry.modelId!)]: level,
                                  }));
                                  setNote('');
                                }
                              }}
                            >
                              <Text
                                bold={picked()}
                                color={picked() ? ui.color('selected') : theme.color('foregroundMuted')}
                              >
                                {picked() ? `[${level}]` : ` ${level} `}
                              </Text>
                            </Box>
                          );
                        }}
                      </For>
                    </Box>
                  </Show>
                  <Show when={hasBudgetHint(modelInfo(), provider)}>
                    <TextLine color={theme.color('foregroundMuted')}>
                      Budget-based thinking: level sets the token budget
                    </TextLine>
                  </Show>
                </StudioSection>
              </>
            )}
          </Show>
          <InspectorActions
            actions={inspectorActions()}
            focused={focus.detailFocused()}
            cursor={focus.actionCursor()}
            onInvoke={idx => focus.invokeAction(idx)}
            arrowHint={false}
          />
        </Box>
      );
    };

    return (
      <Dialog
        title="Select model"
        width={size.width}
        visibleRows={size.visibleRows}
        onClose={() => router.close()}
        message={dialogMessage()}
        footer={<ClickableFooterBar wrap items={mainFooterItems()} isActive={!task.busy()} />}
      >
        <Box
          flexDirection="column"
          width="100%"
          minWidth={0}
          flexGrow={fullScreen() ? 1 : undefined}
          minHeight={fullScreen() ? 0 : undefined}
        >
          <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
            <StudioTabs
              tabs={studioTabs()}
              selected={tab()}
              onSelect={selectStudioTab}
              width={size.width}
              hint="Tab/Shift+Tab switch · Click any tab"
              isActive={!task.busy()}
            />
            <StudioOverview
              total={`Active: ${activeModelId() || 'none'}`}
              segments={overviewSegments()}
              width={size.width}
            />
          </Box>
          <MasterDetailPane
            width={Math.max(20, size.width - 4)}
            rows={availableRows() ?? terminal().rows}
            minSplitWidth={88}
            masterRatio={0.48}
            masterMin={46}
            arrowFocus={false}
            focus={focus}
            actions={inspectorActions()}
            master={(masterWidth, isSplit) => (
              <>
                <Show when={hidden() > 0 && !searchQuery() && tab() === 'all'}>
                  <TextLine>{`${hidden()} non-coding models · Alt+A ${showAll() ? 'hide' : 'show all'}`}</TextLine>
                </Show>
                <Show when={!isSplit && hasBudgetHint(highlightedModel(), highlightedProvider())}>
                  <TextLine wrap="truncate-end">Budget-based thinking: level sets the token budget</TextLine>
                </Show>
                <Show
                  when={!isEmptyRecent()}
                  fallback={
                    <Box flexDirection="column" minWidth={0}>
                      <StudioEmptyState
                        intro="No recently used models yet. Switch to All Models to choose one."
                        width={isSplit ? masterWidth : size.width}
                      />
                      <Box
                        marginTop={1}
                        minWidth={0}
                        onMouseDown={event => {
                          if (!isPrimaryClick(event)) return;
                          event.stopPropagation();
                          if (mainInputEnabled()) selectStudioTab('all');
                        }}
                      >
                        <Text bold color={ui.color('selected')} wrap="truncate-end">
                          {'❯ Switch to All Models'}
                        </Text>
                        <Text color={theme.color('foregroundMuted')}>{' (Enter / Tab)'}</Text>
                      </Box>
                    </Box>
                  }
                >
                  <Show
                    when={activeEntry()?.kind === 'connect'}
                    fallback={
                      <Show
                        when={activeEntry()?.kind === 'disconnected'}
                        fallback={
                          <Show
                            when={highlightedModel() && levelsFor(highlightedModel()).length}
                            fallback={
                              <Show when={!isSplit && highlightedModel()}>
                                <TextLine>{note() || effortNotice(highlightedModel(), highlightedProvider())}</TextLine>
                              </Show>
                            }
                          >
                            <TextLine>
                              {`←/→ effort: ${activeEffort()}${!isSplit && size.width >= 50 ? ` (${levelsFor(highlightedModel()).join(' · ')})` : ''}${note() ? ' · ' + note() : ''}`}
                            </TextLine>
                          </Show>
                        }
                      >
                        <Show when={!isSplit}>
                          <TextLine>{`${activeEntry()!.providerName} is not connected · press Enter to sign in`}</TextLine>
                        </Show>
                      </Show>
                    }
                  >
                    <Show when={!isSplit}>
                      <TextLine>Open provider connection setup or add a custom endpoint</TextLine>
                    </Show>
                  </Show>
                  <ListPicker
                    items={listItems()}
                    isActive={!focus.detailFocused()}
                    filterable
                    showSearch
                    initialQuery={restoredQuery()}
                    initialCursor={initialCursor}
                    placeholder="Search models or providers"
                    onQueryChange={setSearchQuery}
                    visibleRows={listVisibleRows()}
                    hint={false}
                    onHighlight={item => {
                      router.selections.set(MODEL_HIGHLIGHT_STATE_KEY, item.id);
                      setHighlightId(item.id);
                      setNote('');
                    }}
                    onSelect={handleSelectEntry}
                  />
                </Show>
              </>
            )}
            detail={renderInspector}
          />
        </Box>
      </Dialog>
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
