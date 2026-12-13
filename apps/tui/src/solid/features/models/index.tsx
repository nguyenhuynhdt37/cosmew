/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {For, createEffect, createMemo, createSignal, onCleanup, onMount, Show, type Accessor} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {ModelInfo, Provider, Selection} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {
  Box,
  InspectorActions,
  ListDetailStudio,
  ListPicker,
  MasterDetailPane,
  StudioEmptyState,
  StudioMetaGrid,
  StudioProblemCard,
  StudioSection,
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
  formatModelLimit as formatTokenLimit,
  hasBudgetHint,
  levelsFor,
  modelLimitsLabel,
  modelPriceLabel,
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

function formatModelPricing(
  pricing: ModelInfo['pricing'],
  language: UiLanguage,
): {value: string; tone?: StudioOverviewTone} | undefined {
  if (!pricing) return undefined;
  const {inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion} = pricing;
  const free = [inputPerMillion, outputPerMillion, cacheReadPerMillion, cacheWritePerMillion].every(rate => !rate);
  return {value: modelPriceLabel(pricing, language)!, tone: free ? 'success' : undefined};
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

const budgetHint = (t: ReturnType<typeof useTranslateText>, model?: ModelInfo | null, provider?: Provider | null) =>
  hasBudgetHint(model, provider) ? (
    <TextLine wrap="truncate-end">
      {t('Budget-based thinking: level sets the token budget', 'Mức suy luận quyết định ngân sách token')}
    </TextLine>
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
  const t = useTranslateText();
  const {language} = useUiLanguage();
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
      language: language(),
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
    {id: 'all', label: t('All Models', 'Tất cả mô hình'), compactLabel: t('All', 'Tất cả'), count: allModelCount()},
    {id: 'recent', label: t('Recent', 'Gần đây'), count: recentItems().length},
    {id: 'add', label: t('+ Add Model', '+ Thêm mô hình'), compactLabel: t('+ Add', '+ Thêm')},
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
      setNote(t('Press Enter to connect a custom or built-in provider.', 'Nhấn Enter để kết nối nhà cung cấp.'));
      return;
    }
    if (entry.kind === 'disconnected' || !entry.accountId || !entry.model) {
      setNote(
        t(
          'Connect this provider first to configure reasoning effort.',
          'Hãy kết nối nhà cung cấp này trước khi đặt mức suy luận.',
        ),
      );
      return;
    }
    const efforts = levelsFor(entry.model);
    if (!efforts.length) {
      setNote(effortNotice(entry.model, highlightedProvider(), language()));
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
        task.setMessage(
          t('Cancel the active response before changing model.', 'Hãy dừng lượt đang chạy trước khi đổi mô hình.'),
        );
        return;
      }
      const sessionOnly = Boolean(options?.sessionOnly);
      const activeSession = client.activeSession();
      const currentAccountId = activeSession?.selection.accountId ?? status().activeAccount?.id;
      const switchingAccount = Boolean(currentAccountId && targetAccountId !== currentAccountId);
      const hasHistory = (activeSession?.messages.length ?? 0) > 0;
      if (switchingAccount && sessionOnly) {
        task.setMessage(t('Press Enter to switch to another account.', 'Nhấn Enter để chuyển sang tài khoản khác.'));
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
        task.setMessage(
          t(
            'This model was not found in the account catalog. Refresh or add its model ID manually.',
            'Không tìm thấy mô hình trong danh mục tài khoản. Hãy làm mới danh mục hoặc nhập mã mô hình.',
          ),
        );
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
    else task.setMessage(t('Provider connected. Select a model.', 'Đã kết nối nhà cung cấp. Hãy chọn một mô hình.'));
  });

  const openAfterLogin = (selection?: Partial<Selection> & {accountId: string}) =>
    router.open('models', () => <ModelsDialog {...props} afterLogin={selection} />);

  const handleSelectEntry = (entry: ModelPickerEntry) => {
    if (task.busy()) return;
    if (input.isStreaming) {
      task.setMessage(
        t('Cancel the active response before changing model.', 'Hãy dừng lượt đang chạy trước khi đổi mô hình.'),
      );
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
    task.busy()
      ? t('Discovering models…', 'Đang tải danh sách mô hình…')
      : loading()
        ? t('Loading effort levels…', 'Đang tải các mức suy luận…')
        : task.message();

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
            label: t('Switch to All Models', 'Chuyển đến tất cả mô hình'),
            tone: 'accent',
            hint: 'Tab',
            onTrigger: () => selectStudioTab('all'),
          },
          {
            id: 'manual',
            label: t('Add custom model ID…', 'Thêm mã mô hình…'),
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
          label: t('Connect or add custom provider', 'Kết nối hoặc thêm nhà cung cấp'),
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
        label: isCurrentEntry(entry)
          ? t('Keep active (apply effort)', 'Giữ mô hình này và áp dụng mức suy luận')
          : `Use ${entry.modelId}`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => handleSelectEntry(entry),
      });
      list.push({
        id: 'use-session',
        label: t('Use for this session only', 'Chỉ dùng trong phiên này'),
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
      id: t('refresh', 'làm mới'),
      label: t('Refresh models for account', 'Làm mới mô hình của tài khoản'),
      hint: 'Ctrl+R',
      onTrigger: () => refreshModels(entry.accountId),
    });
    list.push({
      id: 'manual',
      label: t('Add custom model ID…', 'Thêm mã mô hình…'),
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
        {id: 'nav', keys: '↑/↓', label: t('action', 'thao tác')},
        {
          id: 'run',
          keys: 'Enter',
          label: t('run', 'chạy'),
          onTrigger: () => focus.invokeAction(focus.actionCursor()),
        },
        {
          id: 'back',
          keys: 'Alt+←/Esc',
          label: t('back', 'quay lại'),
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
        {
          id: t('select', 'chọn'),
          keys: 'Enter',
          label: isEmptyRecent() ? 'all' : t('select', 'chọn'),
          onTrigger: selectAction,
        },
        {id: t('effort', 'suy luận'), keys: '←/→', label: t('effort', 'suy luận')},
        {id: t('close', 'đóng'), keys: 'Esc', label: '', onTrigger: () => router.close()},
      ];
    }
    if (size.width < 68) {
      return [
        {
          id: t('select', 'chọn'),
          keys: 'Enter',
          label: isEmptyRecent() ? 'all' : t('select', 'chọn'),
          onTrigger: selectAction,
        },
        {id: t('effort', 'suy luận'), keys: '←/→', label: t('effort', 'suy luận')},
        {
          id: 'add',
          keys: 'Ctrl+A',
          label: t('add', 'thêm'),
          onTrigger: () => {
            setManual(true);
          },
        },
        {id: t('close', 'đóng'), keys: 'Esc', label: t('close', 'đóng'), onTrigger: () => router.close()},
      ];
    }
    const list: FooterActionItem[] = [
      {
        id: t('select', 'chọn'),
        keys: 'Enter',
        label: isEmptyRecent() ? t('all models', 'tất cả mô hình') : t('select', 'chọn'),
        onTrigger: selectAction,
      },
      {id: t('effort', 'suy luận'), keys: '←/→', label: t('effort', 'suy luận')},
      {
        id: 'effort-picker',
        keys: 'Ctrl+E',
        label: t('effort', 'suy luận'),
        disabled: !canPickEffort,
        onTrigger: openEffortPicker,
      },
      {id: t('refresh', 'làm mới'), keys: 'Ctrl+R', label: t('refresh', 'làm mới'), onTrigger: refreshAction},
      {
        id: 'add',
        keys: 'Ctrl+A',
        label: t('add', 'thêm'),
        onTrigger: () => {
          setManual(true);
        },
      },
    ];
    if (isSplit && inspectorActions().length > 0) {
      list.push({
        id: t('actions', 'thao tác'),
        keys: 'Alt+→',
        label: t('actions', 'thao tác'),
        onTrigger: () => focus.focusDetail(0),
      });
    }
    list.push({id: t('close', 'đóng'), keys: 'Esc', label: t('close', 'đóng'), onTrigger: () => router.close()});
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
        task.setMessage(
          t('Connect a provider first to discover models.', 'Hãy kết nối nhà cung cấp để tải danh sách mô hình.'),
        );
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
          title={`${t('Switch to', 'Chuyển sang')} ${switching.providerName} · ${switching.modelId}`}
          {...props}
          filterable={false}
          initialItem="cancel"
          message={task.message()}
          hint={t('↑/↓ move · Enter confirm · Esc back', '↑/↓ di chuyển · Enter xác nhận · Esc quay lại')}
          onCancel={() => setPendingSwitch(null)}
          items={[
            {
              id: 'fresh',
              label: t('Start fresh conversation', 'Bắt đầu hội thoại mới'),
              description: t(
                'Starts new context; previous chat is kept in /resume',
                'Bắt đầu ngữ cảnh mới. Vẫn có thể mở phiên cũ bằng /resume.',
              ),
            },
            {
              id: 'continue',
              label: t('Continue current conversation', 'Tiếp tục hội thoại hiện tại'),
              description: t(
                'Transfers committed chat history to this account',
                'Chuyển lịch sử hội thoại đã lưu sang tài khoản này',
              ),
            },
            {
              id: 'cancel',
              label: t('Cancel', 'Hủy'),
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
        <Dialog
          title={t('Manual model ID', 'Nhập mã mô hình')}
          {...props}
          onClose={() => setManual(false)}
          message={task.message()}
        >
          <TextEntry
            label={t('Model ID', 'Mã mô hình')}
            maxLength={200}
            stripWhitespace
            hint={t('Enter save model · Esc back', 'Enter lưu mô hình · Esc quay lại')}
            onCancel={() => setManual(false)}
            onSubmit={value =>
              void task.run(async () => {
                if (input.isStreaming) {
                  task.setMessage(t('Cancel the active response first.', 'Hãy dừng lượt đang chạy trước.'));
                  return;
                }
                if (!targetAccountId) {
                  task.setMessage(
                    t(
                      'Connect a provider first before adding a manual model ID.',
                      'Hãy kết nối nhà cung cấp trước khi nhập mã mô hình.',
                    ),
                  );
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
          title={`${t('Effort', 'Mức suy luận')} · ${target.model.id}`}
          {...props}
          filterable={false}
          message={
            task.message() ||
            (loading()
              ? t('Loading effort levels…', 'Đang tải các mức suy luận…')
              : effortNotice(target.model, effortTargetProvider(), language()))
          }
          hint={t(
            '↑/↓ move · Enter select · Ctrl+S session only · Esc back',
            '↑/↓ di chuyển · Enter chọn · Ctrl+S chỉ phiên này · Esc quay lại',
          )}
          onCancel={() => setEffortTarget(null)}
          items={[
            {
              id: 'default',
              label: t('Auto · provider default', 'Tự động · theo nhà cung cấp'),
            },
            ...levelsFor(target.model).map(id => ({
              id,
              label: id,
            })),
            {
              id: 'back',
              label: t('Back to models', 'Về danh sách mô hình'),
            },
          ]}
          onHighlight={item => setChosenEffort(item.id)}
          onSelect={item =>
            item.id === 'back' ? setEffortTarget(null) : applySelection(target.accountId, target.model.id, item.id)
          }
        >
          {budgetHint(t, target.model, effortTargetProvider())}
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
                ? t(
                    'No recently used models yet. Switch to All Models to choose one.',
                    'Chưa có mô hình dùng gần đây. Mở Tất cả mô hình để chọn.',
                  )
                : t(
                    'Select a model or provider to inspect limits and reasoning effort.',
                    'Chọn mô hình hoặc nhà cung cấp để xem giới hạn và mức suy luận.',
                  )}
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
              {t('Connect custom or other provider', 'Kết nối nhà cung cấp khác')}
            </Text>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <For
                each={wrapText(
                  t(
                    'Sign in to a built-in AI provider or configure a custom OpenAI-compatible or Anthropic gateway endpoint.',
                    'Đăng nhập vào nhà cung cấp tích hợp hoặc cấu hình điểm cuối tương thích với OpenAI hay Anthropic.',
                  ),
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
          {label: t('Status', 'Trạng thái'), value: t('Not connected', 'Chưa kết nối'), tone: 'warning'},
          {label: t('Provider', 'Nhà cung cấp'), value: entry.providerName},
          ...(provider?.protocol ? [{label: t('Protocol', 'Giao thức'), value: provider.protocol}] : []),
          ...(provider?.baseURL ? [{label: t('Endpoint', 'Điểm cuối API'), value: provider.baseURL}] : []),
        ];
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={ui.color('rule')} wrap="truncate-end">
              {safeText(entry.modelId ? `${entry.modelId} · ${entry.providerName}` : entry.providerName)}
            </Text>
            <StudioSection title={t('Model details', 'Chi tiết mô hình')} width={detailWidth} divider marginTop={1}>
              <StudioMetaGrid width={detailWidth} rows={disconnectedMetaRows} />
            </StudioSection>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <StudioProblemCard
                title={t('Provider not connected', 'Nhà cung cấp chưa kết nối')}
                explanation={`Sign in to ${entry.providerName} to load live models and start coding with this provider. Credentials are stored safely in your OS keyring.`}
                quickFixLabel={t('press Enter (Sign in)', 'nhấn Enter để đăng nhập')}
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
      const pricing = m ? formatModelPricing(m.pricing, language()) : undefined;
      const metaRows: StudioMetaRow[] = [
        {
          label: t('Status', 'Trạng thái'),
          value: isCurrentEntry(entry) ? t('✔ Active model', '✔ Đang dùng') : t('Connected', 'Đã kết nối'),
          tone: isCurrentEntry(entry) ? 'success' : 'foregroundMuted',
        },
        {
          label: t('Provider', 'Nhà cung cấp'),
          value: `${entry.providerName}${entry.accountAlias ? ` (${entry.accountAlias})` : ''}`,
        },
      ];
      if (m) {
        metaRows.push({
          label: t('Capabilities', 'Khả năng'),
          value: modelLimitsLabel(m, true, language()) || 'Standard text',
        });
        if (m.contextLimit !== null) {
          metaRows.push({
            label: t('Context', 'Ngữ cảnh'),
            value: `${formatTokenLimit(m.contextLimit)} tokens`,
            tone: 'info',
          });
        }
        if (m.outputLimit !== null) {
          metaRows.push({
            label: t('Max output', 'Đầu ra tối đa'),
            value: `${formatTokenLimit(m.outputLimit)} tokens`,
          });
        }
      }
      if (provider?.protocol) {
        metaRows.push({label: t('Protocol', 'Giao thức'), value: provider.protocol});
      }
      if (pricing) {
        metaRows.push({label: t('Pricing', 'Giá'), value: pricing.value, tone: pricing.tone});
      }
      return (
        <Box flexDirection="column" width={detailWidth} minWidth={0}>
          <Text bold color={ui.color('rule')} wrap="truncate-end">
            {safeText(entry.modelId ?? entry.label)}
          </Text>
          <StudioSection title={t('Model details', 'Chi tiết mô hình')} width={detailWidth} divider marginTop={1}>
            <StudioMetaGrid width={detailWidth} rows={metaRows} />
          </StudioSection>
          <Show when={m}>
            {modelInfo => (
              <>
                <Show when={modelInfo().capabilities.tools === 'unsupported'}>
                  <Box marginTop={1} flexDirection="column" minWidth={0}>
                    <StudioProblemCard
                      title={t('Tools disabled (Chat only)', 'Công cụ bị tắt (chỉ chat)')}
                      explanation={t(
                        'This model does not support tool calling; coding tools will be unavailable.',
                        'Mô hình này không hỗ trợ gọi công cụ. Các công cụ lập trình sẽ không khả dụng.',
                      )}
                      tone="warning"
                      width={Math.max(16, detailWidth - 2)}
                    />
                  </Box>
                </Show>
                <StudioSection
                  title={t('Reasoning effort (←/→ or click)', 'Mức suy luận (←/→ hoặc nhấp)')}
                  width={detailWidth}
                  marginTop={1}
                >
                  <Show
                    when={effs.length > 0}
                    fallback={
                      <For
                        each={wrapText(effortNotice(modelInfo(), provider, language()), Math.max(16, detailWidth - 2))}
                      >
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
                      {t(
                        'Budget-based thinking: level sets the token budget',
                        'Mức suy luận quyết định ngân sách token',
                      )}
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
      <ListDetailStudio
        title={t('Select model', 'Chọn mô hình')}
        width={size.width}
        focused
        onClose={() => router.close()}
        message={dialogMessage()}
        messagePlacement="body"
        footer={mainFooterItems()}
        footerActive={!task.busy()}
        tabs={{
          items: studioTabs(),
          selected: tab(),
          onSelect: selectStudioTab,
          hint: t('Tab/Shift+Tab switch · Click any tab', 'Tab/Shift+Tab đổi thẻ · Nhấp để chọn thẻ'),
          isActive: !task.busy(),
        }}
        overview={{total: `Active: ${activeModelId() || 'none'}`, segments: overviewSegments()}}
      >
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
                <TextLine wrap="truncate-end">
                  {t('Budget-based thinking: level sets the token budget', 'Mức suy luận quyết định ngân sách token')}
                </TextLine>
              </Show>
              <Show
                when={!isEmptyRecent()}
                fallback={
                  <Box flexDirection="column" minWidth={0}>
                    <StudioEmptyState
                      intro={t(
                        'No recently used models yet. Switch to All Models to choose one.',
                        'Chưa có mô hình dùng gần đây. Mở Tất cả mô hình để chọn.',
                      )}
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
                        {t('❯ Switch to All Models', '❯ Xem tất cả mô hình')}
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
                              <TextLine>
                                {note() || effortNotice(highlightedModel(), highlightedProvider(), language())}
                              </TextLine>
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
                    <TextLine>
                      {t(
                        'Open provider connection setup or add a custom endpoint',
                        'Thiết lập kết nối nhà cung cấp hoặc thêm điểm cuối API tùy chỉnh',
                      )}
                    </TextLine>
                  </Show>
                </Show>
                <ListPicker
                  items={listItems()}
                  isActive={!focus.detailFocused()}
                  filterable
                  showSearch
                  initialQuery={restoredQuery()}
                  initialCursor={initialCursor}
                  placeholder={t('Search models or providers', 'Tìm mô hình hoặc nhà cung cấp')}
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
      </ListDetailStudio>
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
  const t = useTranslateText();
  const {language} = useUiLanguage();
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
        task.setMessage(t('Cancel the active response first.', 'Hãy dừng lượt đang chạy trước.'));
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
      title={t('Reasoning effort', 'Mức suy luận')}
      {...props}
      message={
        task.message() ||
        (loading()
          ? t('Loading effort levels…', 'Đang tải các mức suy luận…')
          : effortNotice(status().activeModel, status().activeProvider, language()))
      }
      hint={
        efforts().length
          ? t(
              '←/→ to adjust · Enter to save · s session only · Esc to cancel',
              '←/→ điều chỉnh · Enter lưu · s chỉ phiên này · Esc hủy',
            )
          : t('Enter to reset · s session only · Esc to cancel', 'Enter đặt lại · s chỉ phiên này · Esc hủy')
      }
      filterable={false}
      cursor={slider()}
      onCursorChange={setSlider}
      items={[
        {
          id: 'default',
          label: t('Auto · provider default', 'Tự động · theo nhà cung cấp'),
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
            task.setMessage(t('Cancel the active response first.', 'Hãy dừng lượt đang chạy trước.'));
            return;
          }
          await callClient(client, 'setReasoningEffort', item.id);
          onChanged?.();
          router.close();
        })
      }
    >
      {budgetHint(t, status().activeModel, status().activeProvider)}
    </PickerDialog>
  );
}
