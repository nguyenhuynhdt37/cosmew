import {createMemo, createSignal, onMount} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {useOverlay} from '../../contexts/overlay';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {canSplitMasterDetail, useMasterDetailFocus} from '../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../ui/dialog/dialog-layout';
import {useDialogRefresh, useDialogSize, useDialogTask} from '../../ui/dialog/picker-dialog';
import type {ModelPickerEntry} from './logic';
import {buildModelInspectorActions, buildModelsFooterItems} from './actions-builder';
import {useModelsKeybindings} from './keybindings';
import {
  computeModelsVisibleRows,
  countDistinctModelGroups,
  filterModelEntriesByQuery,
  isCurrentModelEntry,
  MODEL_HIGHLIGHT_STATE_KEY,
  MODEL_QUERY_RESTORE_FLAG,
  MODEL_QUERY_STATE_KEY,
  resolveCurrentEffort,
} from './list-model';
import {createModelsActions, type ModelsNavigationHooks} from './model-actions';
import type {EffortTarget, ModelsActiveTab, ModelsDialogProps, ModelsStudioTab, PendingAccountSwitch} from './types';
import {useEffortMetadata} from './use-effort-metadata';
import {useModelsCatalog} from './use-models-catalog';

export function useModels(props: ModelsDialogProps, navigation: ModelsNavigationHooks) {
  const client = useClient();
  const router = useOverlay();
  const t = useTranslateText();
  const {language} = useUiLanguage();
  const terminal = useTerminalSize();
  const availableRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const {revision} = useDialogRefresh();
  const status = createMemo(() => {
    revision();
    return client.status();
  });
  const task = useDialogTask();

  const [manual, setManual] = createSignal(false);
  const [effortTarget, setEffortTarget] = createSignal<EffortTarget | null>(null);
  const [chosenEffort, setChosenEffort] = createSignal('default');
  const [pendingSwitch, setPendingSwitch] = createSignal<PendingAccountSwitch | null>(null);
  const [showAll, setShowAll] = createSignal(false);
  const [tab, setTab] = createSignal<ModelsActiveTab>('all');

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

  const catalog = useModelsCatalog({
    client,
    revision,
    t,
    language,
    accountIdProp: () => props.accountId,
    status,
    tab,
    showAll,
    searchQuery,
    highlightId,
    effortTarget,
  });

  const loading = useEffortMetadata(
    () => effortTarget()?.accountId ?? catalog.highlightedEntry()?.accountId,
    () => effortTarget()?.model.id ?? catalog.highlightedEntry()?.modelId,
    () => effortTarget()?.model ?? catalog.highlightedModel(),
  );

  const isCurrentEntry = (entry?: ModelPickerEntry): boolean => isCurrentModelEntry(entry, status().selection);

  const currentEffortFor = (entry?: ModelPickerEntry): string =>
    resolveCurrentEffort({
      entry,
      effortPick: effortPick(),
      selection: status().selection,
      statusReasoningEffort: status().reasoningEffort,
    });

  const actions = createModelsActions({
    props,
    client,
    closeDialog: () => router.close(),
    selections: router.selections,
    task,
    t,
    language,
    activeAccountId: () => status().activeAccount?.id,
    activeSelection: () => status().selection,
    highlightedEntry: catalog.highlightedEntry,
    highlightedProvider: catalog.highlightedProvider,
    activeProviderFor: catalog.activeProviderFor,
    searchQuery,
    effortPick,
    setEffortPick,
    currentEffortFor,
    setNote,
    setManual,
    setPendingSwitch,
    setEffortTarget,
    navigation,
  });

  onMount(() => {
    const target = props.afterLogin;
    if (!target) return;
    if (target.modelId) actions.applySelection(target.accountId, target.modelId);
    else task.setMessage(t('Provider connected. Select a model.', 'Đã kết nối nhà cung cấp. Hãy chọn một mô hình.'));
  });

  const canShowMainSplit = createMemo(
    () =>
      !manual() &&
      !effortTarget() &&
      !pendingSwitch() &&
      canSplitMasterDetail(Math.max(20, size.width - 4), availableRows() ?? terminal().rows, 88, 18),
  );

  const listItems = createMemo(() => {
    const source = catalog.activeTabItems();
    return canShowMainSplit() ? source.map(item => ({...item, description: undefined})) : source;
  });

  const distinctGroupCount = createMemo(() => countDistinctModelGroups(listItems()));

  const dialogMessage = () =>
    task.busy()
      ? t('Discovering models…', 'Đang tải danh sách mô hình…')
      : loading()
        ? t('Loading effort levels…', 'Đang tải các mức suy luận…')
        : task.message();

  const listVisibleRows = () =>
    computeModelsVisibleRows({
      fullScreen: fullScreen(),
      screenBudget: availableRows(),
      width: size.width,
      hiddenCount: catalog.hidden(),
      hasSearchQuery: Boolean(searchQuery()),
      tab: tab(),
      canShowMainSplit: canShowMainSplit(),
      isEmptyRecent: catalog.isEmptyRecent(),
      highlightedEntry: catalog.highlightedEntry(),
      highlightedModel: catalog.highlightedModel(),
      highlightedProvider: catalog.highlightedProvider(),
      hasDialogMessage: Boolean(dialogMessage()),
      distinctGroupCount: distinctGroupCount(),
      propsVisibleRows: props.visibleRows,
      sizeVisibleRows: size.visibleRows,
    });

  const openEffortPicker = () => {
    const entry = catalog.highlightedEntry();
    if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.model) {
      setEffortTarget({accountId: entry.accountId, model: entry.model});
    }
  };

  const inspectorActions = createMemo(() =>
    buildModelInspectorActions({
      entry: catalog.highlightedEntry(),
      isEmptyRecent: catalog.isEmptyRecent(),
      isCurrent: isCurrentEntry(catalog.highlightedEntry()),
      currentEffort: currentEffortFor(catalog.highlightedEntry()),
      t,
      onSelectStudioTab: selectStudioTab,
      onOpenManual: () => setManual(true),
      onSelectEntry: actions.handleSelectEntry,
      onApplySessionOnly: actions.applySessionOnly,
      onOpenEffortTarget: entry => {
        if (entry.accountId && entry.model) setEffortTarget({accountId: entry.accountId, model: entry.model});
      },
      onRefreshAccount: id => actions.refreshModels(id),
    }),
  );

  const focus = useMasterDetailFocus({
    enabled: canShowMainSplit,
    actions: inspectorActions,
    isInputBusy: () => task.busy(),
  });

  function selectStudioTab(next: ModelsStudioTab) {
    if (task.busy()) return;
    if (next === 'add') {
      setManual(true);
      return;
    }
    focus.focusMaster();
    setRestoredQuery('');
    setTab(next);
    setNote('');
  }

  const toggleStudioTab = () => selectStudioTab(tab() === 'all' ? 'recent' : 'all');

  const mainFooterItems = createMemo(() =>
    buildModelsFooterItems({
      isSplit: canShowMainSplit(),
      detailFocused: focus.detailFocused(),
      actionCursor: focus.actionCursor(),
      hasInspectorActions: inspectorActions().length > 0,
      entry: catalog.highlightedEntry(),
      isEmptyRecent: catalog.isEmptyRecent(),
      width: size.width,
      t,
      onInvokeAction: idx => focus.invokeAction(idx),
      onFocusMaster: () => focus.focusMaster(),
      onFocusDetail: () => focus.focusDetail(0),
      onSelectStudioTab: selectStudioTab,
      onSelectEntry: actions.handleSelectEntry,
      onOpenEffortPicker: openEffortPicker,
      onRefresh: () =>
        actions.refreshModels(catalog.highlightedEntry()?.accountId ?? props.accountId ?? status().activeAccount?.id),
      onOpenManual: () => setManual(true),
      onClose: () => router.close(),
    }),
  );

  useModelsKeybindings({
    isMainActive: () => !manual() && !effortTarget() && !pendingSwitch() && !task.busy() && !focus.detailFocused(),
    isRefreshActive: () => !manual() && !effortTarget() && !pendingSwitch() && !focus.detailFocused(),
    isEmptyRecent: catalog.isEmptyRecent,
    effortTarget,
    chosenEffort,
    isBusy: () => task.busy(),
    highlightedEntry: catalog.highlightedEntry,
    onStepEffort: actions.stepEffort,
    onApplySessionOnly: actions.applySessionOnly,
    onToggleShowAll: () => setShowAll(value => !value),
    onToggleStudioTab: toggleStudioTab,
    onSelectStudioTab: selectStudioTab,
    onApplyEffortSessionOnly: (target, effort) =>
      actions.applySelection(target.accountId, target.model.id, effort, {sessionOnly: true}),
    onRefresh: () =>
      actions.refreshModels(catalog.highlightedEntry()?.accountId ?? props.accountId ?? status().activeAccount?.id),
    onOpenManual: () => setManual(true),
    onOpenEffortPicker: entry => {
      if (entry.accountId && entry.model) setEffortTarget({accountId: entry.accountId, model: entry.model});
    },
  });

  const initialCursor = () => {
    const savedSelectionId = router.selections.get(MODEL_HIGHLIGHT_STATE_KEY);
    const initialFiltered = filterModelEntriesByQuery(catalog.activeTabItems(), restoredQuery());
    return Math.max(
      0,
      initialFiltered.findIndex(item => item.id === savedSelectionId),
    );
  };

  return {
    t,
    language,
    router,
    terminal,
    availableRows,
    size,
    task,
    loading,
    manual,
    setManual,
    effortTarget,
    setEffortTarget,
    setChosenEffort,
    pendingSwitch,
    setPendingSwitch,
    showAll,
    tab,
    restoredQuery,
    searchQuery,
    setSearchQuery,
    note,
    mainInputEnabled,
    ...catalog,
    isCurrentEntry,
    currentEffortFor,
    pickEffortLevel: actions.pickEffortLevel,
    applySelection: actions.applySelection,
    submitManualModel: actions.submitManualModel,
    handleSelectEntry: actions.handleSelectEntry,
    listItems,
    dialogMessage,
    listVisibleRows,
    inspectorActions,
    focus,
    selectStudioTab,
    mainFooterItems,
    initialCursor,
    onHighlightItem: (id: string) => {
      router.selections.set(MODEL_HIGHLIGHT_STATE_KEY, id);
      setHighlightId(id);
      setNote('');
    },
  };
}
