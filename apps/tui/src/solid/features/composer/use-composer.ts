import type {RemoteCosmewClient} from '@cosmew/sdk';
import {createEffect, createMemo, createSignal, on, onCleanup} from 'solid-js';
import {parseSlashCommand} from '@cosmew/sdk';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {useClientEvents, useClientState, type CosmewClient} from '../../contexts/client';
import {useUiLanguage, useTranslateText} from '../../contexts/ui-language';
import {safeText} from '../../ui';
import {createPasteState, expandPastes, replaceRange} from '../paste';
import {footerShortcutColumns} from '../../../core/features/help/logic';
import {edit} from '../../../core/features/composer/logic';
import {taskBreakdown} from '../../../core/features/background-tasks/tasks';
import {vimSelection} from '../../../core/features/composer/vim';
import {useDraftBuffer} from './use-draft-buffer';
import {useHistorySearch} from './use-history-search';
import {useImageAttachments} from './use-image-attachments';
import {useComposerSubmit} from './use-composer-submit';
import {useComposerCompletions} from './use-composer-completions';
import {useComposerControls} from './use-composer-controls';
import {useComposerKeys} from './use-composer-keys';
import type {ComposerOptions, SubmitAcceptance} from './types';

export type {ComposerOptions, SubmitAcceptance};

export function useComposer(options: ComposerOptions) {
  const {client, revision: reactiveRevision, status} = useClientState();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const [keymapRevision, setKeymapRevision] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => setKeymapRevision(n => n + 1)));

  const [shortcuts, setShortcuts] = createSignal(false);
  let shortcutsRef = false;
  const openShortcuts = () => {
    shortcutsRef = true;
    setShortcuts(true);
  };
  const dismissShortcuts = () => {
    if (!shortcutsRef) return false;
    shortcutsRef = false;
    setShortcuts(false);
    return true;
  };
  const [tick, setTick] = createSignal(0);
  const rerender = () => setTick(n => n + 1);
  const [taskRevision, setTaskRevision] = createSignal(0);
  const refreshTasks = () => setTaskRevision(n => n + 1);
  /** Transient message right above the input's top rule (where the effort line sits). */
  const [slotNotice, setSlotNotice] = createSignal('');
  let slotTimer: ReturnType<typeof setTimeout> | undefined;
  let exitDAt: number | null = null;
  let noticeTtl = 2500;
  let escapeAt: number | null = null;
  let exitAt: number | null = null;
  const [notice, setNotice] = createSignal('');
  const [exitKey, setExitKey] = createSignal<'Ctrl+C' | 'Ctrl+D'>();
  createEffect(() => {
    const current = notice();
    if (!current) return;
    const timer = setTimeout(() => {
      setNotice('');
      setExitKey(undefined);
    }, noticeTtl);
    onCleanup(() => clearTimeout(timer));
  });
  let mounted = true;
  let sessionId = status().activeSessionId ?? undefined;

  /** Short footer message that disappears after `ms` (the default is the usual notice time). */
  const flashSlot = (message: string, ms = 2500) => {
    clearTimeout(slotTimer);
    setSlotNotice(message);
    slotTimer = setTimeout(() => setSlotNotice(''), ms);
  };
  const flash = (message: string, ms = 2500) => {
    noticeTtl = ms;
    if (mounted) {
      setExitKey(undefined);
      setNotice(message);
    }
  };
  const report = (message: string) => {
    flash(message);
    options.onNotice?.(message);
  };

  const draftBuffer = useDraftBuffer({
    client,
    initialValue: options.initialValue,
    inputWidth: () => options.inputWidth ?? 74,
    rerender,
    report,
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
      dismissShortcuts,
      isBlocked: () => historySearch.isOpen() || controls.footer() !== null,
      clearSelectedImage: () => images.setSelectedImage(null),
      dismissMenu: () => completions.menu.setDismissed(true),
      onSubmit: () => {
        void enter();
      },
      onSearchOpen: () => historySearch.searchOpen(),
      onOlderHistory: () => historySearch.navigate(-1, true),
      onNewerHistory: current => {
        if (!current.value && !historySearch.isNavigating() && controls.runningTasks().length) controls.setFooter(0);
        else historySearch.navigate(1, true);
      },
      onHelp: openShortcuts,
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
    report,
    rerender,
    clearNotice: () => setNotice(''),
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
    report,
    flashSlot,
    pasteText: text => {
      images.setSelectedImage(null);
      if (historySearch.isOpen()) {
        historySearch.searchQuery((historySearch.search()?.query ?? '') + safeText(text.replace(/\r\n?/g, '\n')));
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
    report,
    setNotice,
    rerender,
    onAccepted: (snapshot, content) => {
      images.setSelectedImage(null);
      historySearch.record(content);
      setNotice('');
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
    flash,
    flashSlot,
    report,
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
    hasShortcuts: shortcuts,
    isFooterActive: () => controls.footer() !== null,
  });

  // Refresh when the request ends. Editing or scrolling does not change the context already in use.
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
    clearTimeout(slotTimer);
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
      // Session changes emit idle. Do not clone the full SDK session for token events.
      if (event.kind !== 'idle') return;
      const id = client.status().activeSessionId ?? undefined;
      if (id !== sessionId) {
        sessionId = id;
        images.bumpGeneration();
        // Keep the draft when moving sessions, but never navigate a stale history index.
        historySearch.syncSessionHistory();
      }
    },
  });

  const enter = () => {
    if (dismissShortcuts()) return;
    if (historySearch.isOpen()) {
      historySearch.acceptSearch();
      return;
    }
    const current = draftBuffer.current;
    if (current.value.slice(0, current.cursor).endsWith('\\')) {
      draftBuffer.change(replaceRange(current, current.cursor - 1, current.cursor, '\n'), false);
      return;
    }
    const chosen = completions.items()[completions.selected()];
    const ctx = completions.context();
    if (chosen && ctx && (ctx.prefix !== '/' || ctx.midPrompt)) {
      completions.acceptCompletion(chosen);
      return;
    }
    if (chosen && ctx?.prefix === '/') {
      const typed = expandPastes(current);
      const parsed = parseSlashCommand(typed);
      // Preserve exact aliases and existing arguments unless the user chose a different command.
      if (chosen.kind === 'command' && parsed.definition?.command === chosen.label) void submitController.submit(typed);
      else void submitController.submit(expandPastes(completions.complete(current, chosen)));
      return;
    }
    void submitController.submit();
  };

  useComposerKeys({
    options,
    client,
    draftBuffer,
    historySearch,
    images,
    submitController,
    completions,
    controls,
    enter,
    dismissShortcuts,
    hasShortcutsRef: () => shortcutsRef,
    openShortcuts,
    report,
  });

  /** Wire to Shell.onInterrupt; Shell is the sole owner of Esc. */
  const interrupt = () => {
    if (dismissShortcuts()) return true;
    if (images.selectedImage() !== null) {
      images.setSelectedImage(null);
      return true;
    }
    if (draftBuffer.applyVim('escape')) return true;
    if (submitController.abortShell()) return true;
    if (busy()) return false; // Host owns the active generation AbortController.
    if (historySearch.isOpen()) {
      historySearch.closeSearch(true);
      return true;
    }
    if (completions.items().length) {
      completions.menu.setDismissed(true);
      return true;
    }
    const now = Date.now();
    if (escapeAt !== null && now - escapeAt < 1500) {
      escapeAt = null;
      if (draftBuffer.current.value) {
        // The cleared draft goes to the history (Up brings it back) and to the kill ring (Ctrl+Y).
        historySearch.record(expandPastes(draftBuffer.current));
        draftBuffer.remember(draftBuffer.current);
        draftBuffer.change(createPasteState(), false);
        setNotice('');
        draftBuffer.setDeletedHint(true);
      } else if (options.onRewind) options.onRewind();
      else
        report(
          tr(
            'Not implemented: conversation rewind is not connected.',
            'Chưa hỗ trợ quay lại trong cuộc trò chuyện này.',
          ),
        );
    } else {
      escapeAt = now;
      flash(tr('Esc again to clear', 'Nhấn Esc lần nữa để xóa'), 1500);
    }
    return true;
  };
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
  return {
    get status() {
      return status();
    },
    get context() {
      return contextEstimate();
    },
    get shortcuts() {
      return shortcuts();
    },
    get vimMode() {
      tick();
      return draftBuffer.vimEnabled() ? draftBuffer.vim.mode : undefined;
    },
    get vimPending() {
      tick();
      return draftBuffer.vimPending;
    },
    get vimRange() {
      tick();
      return draftBuffer.vimEnabled() ? vimSelection(draftBuffer.vim, draftBuffer.draft()) : undefined;
    },
    get shortcutColumns() {
      return shortcutColumns();
    },
    /** Shell must call this before exit; its startup/teardown lifecycle stays authoritative. */
    confirmExit: () => {
      dismissShortcuts();
      if (historySearch.isOpen()) {
        historySearch.closeSearch(true);
        return false;
      }
      if (draftBuffer.current.value) {
        // Ctrl+C on text clears it (Ctrl+Y brings it back); it does not arm the exit.
        draftBuffer.remember(draftBuffer.current);
        draftBuffer.change(createPasteState(), false);
        setNotice('');
        draftBuffer.setDeletedHint(true);
        exitAt = null;
        return false;
      }
      const now = Date.now();
      if (exitAt !== null && now - exitAt < 1500) {
        exitAt = null;
        return true;
      }
      exitAt = now;
      draftBuffer.setDeletedHint(false);
      flash(tr('Ctrl+C again to exit', 'Nhấn Ctrl+C lần nữa để thoát'), 1500);
      setExitKey('Ctrl+C');
      return false;
    },
    /**
     * Ctrl+D: with text it deletes the character after the cursor; on an empty input the first press shows a hint and a
     * second one within 1500 ms returns true (the shell then exits).
     */
    pressEof: () => {
      dismissShortcuts();
      const current = draftBuffer.current;
      if (current.value) {
        exitDAt = null;
        draftBuffer.change(edit(current, 'delete'));
        return false;
      }
      const now = Date.now();
      if (exitDAt !== null && now - exitDAt < 1500) {
        exitDAt = null;
        return true;
      }
      exitDAt = now;
      draftBuffer.setDeletedHint(false);
      flash(tr('Ctrl+D again to exit', 'Nhấn Ctrl+D lần nữa để thoát'), 1500);
      setExitKey('Ctrl+D');
      return false;
    },
    flash,
    /** Right-aligned hint above the input: set after Ctrl+C / Esc Esc removed text. */
    get pasteDeletedHint() {
      return draftBuffer.deletedHint();
    },
    /** Messages waiting behind the running turn, oldest first. */
    get queued() {
      return historySearch.queued();
    },
    get tasks() {
      return controls.runningTasks();
    },
    get selectedTask() {
      return controls.footerAgent()?.id;
    },
    get agents() {
      return controls.runningTasks().filter(task => task.kind === 'agent').length;
    },
    /** Running agents / plain shell commands / dev servers, for the header pill. */
    get taskBreakdown() {
      return taskBreakdown(controls.runningTasks());
    },
    get backgroundShells() {
      return controls.activeTasks().filter(task => task.kind === 'shell').length + (options.backgroundShells ?? 0);
    },
    get images() {
      tick();
      reactiveRevision();
      return client.imageAttachments();
    },
    get selectedImage() {
      return images.selectedImage();
    },
    get draft() {
      return draftBuffer.draft();
    },
    setDraft: draftBuffer.change,
    get content() {
      return expandedContent();
    },
    get history() {
      return historySearch.entries();
    },
    get search() {
      return historySearch.search();
    },
    get searchFound() {
      return historySearch.found();
    },
    searchSelect: historySearch.searchSelect,
    searchMove: historySearch.searchMove,
    acceptSearch: historySearch.acceptSearch,
    get slotNotice() {
      return slotNotice();
    },
    get exitKey() {
      return notice() ? exitKey() : undefined;
    },
    get toast() {
      return notice();
    },
    get notice() {
      const at = controls.footer();
      const agent = controls.footerAgent();
      return at !== null && agent
        ? `${agent.kind} ${Math.min(at, controls.runningTasks().length - 1) + 1}/${controls.runningTasks().length} · enter to open · x to stop · esc to leave`
        : notice();
    },
    get busy() {
      return busy();
    },
    get items() {
      return completions.items();
    },
    get selected() {
      return completions.selected();
    },
    get completionQuery() {
      return completions.context()?.query ?? '';
    },
    selectCompletion: (index: number) => {
      const list = completions.items();
      if (!list.length) return;
      completions.menu.setSelected(Math.max(0, Math.min(list.length - 1, index)));
    },
    moveCompletion: (delta: number) => {
      const list = completions.items();
      if (!list.length) return;
      const current = completions.selected();
      const base = current < 0 ? 0 : current;
      completions.menu.setSelected(Math.max(0, Math.min(list.length - 1, base + delta)));
    },
    acceptCompletionAt: (index: number) => {
      const item = completions.items()[index];
      if (item) completions.acceptCompletion(item);
    },
    get completionRunsCommand() {
      return completions.completionRunsCommand();
    },
    get completionError() {
      return completions.completionError();
    },
    get startupSuggestion() {
      return completions.startupSuggestion();
    },
    get workspaceAccess() {
      return !!options.workspaceAccess;
    },
    submit: submitController.submit,
    paste: images.pasteDroppedImages,
    interrupt,
    shutdown: submitController.shutdown,
  };
}

export type ComposerController = ReturnType<typeof useComposer>;
