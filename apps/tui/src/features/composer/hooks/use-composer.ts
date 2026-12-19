import type {RemoteCosmewClient} from '@cosmew/sdk';
import {createEffect, createMemo, createSignal, on, onCleanup} from 'solid-js';
import {keymapStore} from '../../../keymap/store';
import {useClientEvents, useClientState, type CosmewClient} from '../../../contexts/client';
import {useUiLanguage, useTranslateText} from '../../../contexts/ui-language';
import {expandPastes} from '../../paste/main';
import {footerShortcutColumns} from '../../help/logic';
import {useVoiceDictation} from '../../voice/main';
import {createComposerActions} from '../composer-actions';
import {buildComposerController} from '../composer-controller';
import type {ComposerController, ComposerOptions, SubmitAcceptance} from '../types';
import {useDraftBuffer} from './use-draft-buffer';
import {useHistorySearch} from './use-history-search';
import {useImageAttachments} from './use-image-attachments';
import {useComposerSubmit} from './use-composer-submit';
import {useComposerCompletions} from './use-composer-completions';
import {useComposerControls} from './use-composer-controls';
import {useComposerKeys} from './use-composer-keys';
import {useComposerNotices} from './use-composer-notices';

export type {ComposerController, ComposerOptions, SubmitAcceptance};

export function useComposer(options: ComposerOptions) {
  const {client, revision: reactiveRevision, status} = useClientState();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const [keymapRevision, setKeymapRevision] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => setKeymapRevision(n => n + 1)));

  let mounted = true;
  let sessionId = status().activeSessionId ?? undefined;
  let escapeAt: number | null = null;
  const [tick, setTick] = createSignal(0);
  const rerender = () => setTick(n => n + 1);
  const [taskRevision, setTaskRevision] = createSignal(0);
  const refreshTasks = () => setTaskRevision(n => n + 1);

  const notices = useComposerNotices({
    onNotice: options.onNotice,
    isMounted: () => mounted,
  });

  const draftBuffer = useDraftBuffer({
    client,
    initialValue: options.initialValue,
    inputWidth: () => options.inputWidth ?? 74,
    rerender,
    report: notices.report,
    onEscapeAtClear: () => {
      escapeAt = null;
    },
    onDraftUpdated: (_previous, _next, showMenu) => {
      historySearch.resetNavigation();
      completions.menu.setSelected(null);
      completions.menu.setExpanded(false);
      completions.menu.setDismissed(!showMenu);
    },
    onVimCommand: {
      dismissShortcuts: notices.dismissShortcuts,
      isBlocked: () => historySearch.isOpen() || controls.footer() !== null,
      clearSelectedImage: () => images.setSelectedImage(null),
      dismissMenu: () => completions.menu.setDismissed(true),
      onSubmit: () => {
        void actions.enter();
      },
      onSearchOpen: () => historySearch.searchOpen(),
      onOlderHistory: () => historySearch.navigate(-1, true),
      onNewerHistory: current => {
        if (!current.value && !historySearch.isNavigating() && controls.runningTasks().length) controls.setFooter(0);
        else historySearch.navigate(1, true);
      },
      onHelp: notices.openShortcuts,
    },
  });

  const historySearch = useHistorySearch({
    client,
    initialHistory: options.initialHistory,
    activeSessionId: () => status().activeSessionId ?? undefined,
    inputWidth: () => options.inputWidth ?? 74,
    isMounted: () => mounted,
    tick,
    reactiveRevision,
    getDraft: () => draftBuffer.current,
    updateDraft: draftBuffer.update,
    changeDraft: (next, showMenu) => draftBuffer.change(next, showMenu),
    reconcileDraft: draftBuffer.reconcileDraft,
    clearVimColumn: draftBuffer.clearVimColumn,
    dismissMenu: () => completions.menu.setDismissed(true),
    report: notices.report,
    rerender,
    clearNotice: () => notices.setNotice(''),
  });

  const [shellBusy, setShellBusy] = createSignal(false);
  const busy = createMemo(() => !!options.busy || shellBusy());

  const images = useImageAttachments({
    client,
    busy,
    isMounted: () => mounted,
    isSearchOpen: historySearch.isOpen,
    tick,
    reactiveRevision,
    rerender,
    report: notices.report,
    flashSlot: notices.flashSlot,
    pasteText: text => {
      images.setSelectedImage(null);
      if (historySearch.isOpen()) {
        historySearch.pasteSearch(text);
        return;
      }
      draftBuffer.pasteIntoDraft(text);
    },
    onPasteImage: options.onPasteImage,
    onReadClipboardImage: options.onReadClipboardImage,
    onReadDroppedImages: options.onReadDroppedImages,
  });

  createEffect(
    on(
      () => status().activeSessionId,
      () => {
        images.setSelectedImage(null);
      },
      {defer: true},
    ),
  );

  const submitController = useComposerSubmit({
    client,
    busy,
    setShellBusy,
    workspaceAccess: () => !!options.workspaceAccess,
    isAttaching: images.isAttaching,
    isMounted: () => mounted,
    getDraft: () => draftBuffer.current,
    onSubmit: options.onSubmit,
    onCommand: options.onCommand,
    onRemember: options.onRemember,
    onShellStart: options.onShellStart,
    onShellError: options.onShellError,
    onShellResult: options.onShellResult,
    onShellOutput: options.onShellOutput,
    onSendQueuedNow: options.onSendQueuedNow,
    dismissMenu: () => completions.menu.setDismissed(true),
    clearSelectedImage: () => images.setSelectedImage(null),
    report: notices.report,
    setNotice: notices.setNotice,
    rerender,
    onAccepted: (snapshot, content) => {
      images.setSelectedImage(null);
      historySearch.record(content);
      notices.setNotice('');
      draftBuffer.resetAfterSubmit(snapshot);
    },
  });

  const controls = useComposerControls({
    client,
    status,
    busy,
    isMounted: () => mounted,
    isSearchOpen: historySearch.isOpen,
    taskRevision,
    flash: notices.flash,
    flashSlot: notices.flashSlot,
    report: notices.report,
    onOpenAgents: options.onOpenAgents,
    onOpenBackgroundTasks: options.onOpenBackgroundTasks,
  });

  const completions = useComposerCompletions({
    client,
    reactiveRevision,
    tick,
    busy,
    workspaceAccess: () => !!options.workspaceAccess,
    messageCount: () => status().messageCount,
    startupSuggestionProp: () => options.startupSuggestion,
    draft: draftBuffer.draft,
    getDraft: () => draftBuffer.current,
    changeDraft: (next, showMenu) => draftBuffer.change(next, showMenu),
    vimEnabled: draftBuffer.vimEnabled,
    vimMode: () => draftBuffer.vim.mode,
    isSearchOpen: () => !!historySearch.search(),
    hasShortcuts: notices.shortcuts,
    isFooterActive: () => controls.footer() !== null,
  });

  // Làm mới khi yêu cầu kết thúc. Chỉnh sửa hay cuộn không làm đổi ngữ cảnh đang sử dụng.
  const contextEstimate = createMemo(() => {
    reactiveRevision();
    busy();
    return client.context();
  });
  const remote = client as CosmewClient & Partial<Pick<RemoteCosmewClient, 'onSnapshotChanged'>>;
  if (remote.onSnapshotChanged)
    onCleanup(
      remote.onSnapshotChanged(fields => {
        if (fields.has('backgroundTasks') || fields.has('subagents')) refreshTasks();
      }),
    );
  onCleanup(() => {
    mounted = false;
    submitController.abortShell();
  });
  useClientEvents({
    background: event => {
      if (!remote.onSnapshotChanged && event.type !== 'task.updated') refreshTasks();
    },
    subagent: () => {
      if (!remote.onSnapshotChanged) refreshTasks();
    },
    reactive: event => {
      if (!remote.onSnapshotChanged && (event.kind === 'subagent.started' || event.kind === 'subagent.finished'))
        refreshTasks();
      // Thay đổi session sẽ phát sự kiện idle. Không sao chép toàn bộ session SDK cho các sự kiện token.
      if (event.kind !== 'idle') return;
      const id = client.status().activeSessionId ?? undefined;
      if (id !== sessionId) {
        sessionId = id;
        images.bumpGeneration();
        // Giữ lại bản nháp khi chuyển session, nhưng không bao giờ duyệt theo chỉ mục lịch sử cũ.
        historySearch.syncSessionHistory();
      }
    },
  });

  const voice = useVoiceDictation({
    client,
    reactiveRevision,
    isActive: () => options.isActive !== false,
    isBlocked: () => historySearch.isOpen() || controls.footer() !== null || notices.hasShortcutsRef(),
    getDraft: () => draftBuffer.current,
    changeDraft: (next, showMenu) => draftBuffer.change(next, showMenu),
    submitDraft: () => {
      void submitController.submit();
    },
    report: notices.report,
    flash: notices.flash,
  });

  const actions = createComposerActions({
    options,
    tr,
    busy,
    draftBuffer,
    historySearch,
    images,
    submitController,
    completions,
    dismissShortcuts: notices.dismissShortcuts,
    flash: notices.flash,
    report: notices.report,
    setNotice: notices.setNotice,
    setExitKey: notices.setExitKey,
    getEscapeAt: () => escapeAt,
    setEscapeAt: value => {
      escapeAt = value;
    },
    cancelVoice: () => voice.cancel(),
    finishVoiceOnEnter: () => voice.finishOnEnter(),
  });

  useComposerKeys({
    options,
    client,
    draftBuffer,
    historySearch,
    images,
    submitController,
    completions,
    controls,
    enter: actions.enter,
    voice,
    dismissShortcuts: notices.dismissShortcuts,
    hasShortcutsRef: notices.hasShortcutsRef,
    openShortcuts: notices.openShortcuts,
    report: notices.report,
  });

  const expandedContent = createMemo(() => expandPastes(draftBuffer.draft()));
  const shortcutColumns = createMemo(() => {
    keymapRevision();
    return footerShortcutColumns(
      !!status().activeModel?.reasoningEfforts?.length,
      options.transcriptItems,
      draftBuffer.vimEnabled(),
      language(),
    );
  });

  return buildComposerController({
    options,
    client,
    status,
    contextEstimate,
    tick,
    reactiveRevision,
    busy,
    expandedContent,
    shortcutColumns,
    notices,
    draftBuffer,
    historySearch,
    images,
    submitController,
    controls,
    completions,
    actions,
    voiceIndicator: voice.indicator,
  });
}
