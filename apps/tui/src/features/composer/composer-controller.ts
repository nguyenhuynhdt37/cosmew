import {taskBreakdown} from '../background-tasks/tasks';
import {vimSelection} from './vim';
import type {CosmewClient} from '../../contexts/client';
import type {ComposerController, ComposerOptions} from './types';
import type {createComposerActions} from './composer-actions';
import type {useComposerCompletions} from './hooks/use-composer-completions';
import type {useComposerControls} from './hooks/use-composer-controls';
import type {useComposerNotices} from './hooks/use-composer-notices';
import type {useComposerSubmit} from './hooks/use-composer-submit';
import type {useDraftBuffer} from './hooks/use-draft-buffer';
import type {useHistorySearch} from './hooks/use-history-search';
import type {useImageAttachments} from './hooks/use-image-attachments';

export interface BuildComposerControllerInput {
  options: ComposerOptions;
  client: CosmewClient;
  status: () => ReturnType<CosmewClient['status']>;
  contextEstimate: () => ReturnType<CosmewClient['context']>;
  tick: () => number;
  reactiveRevision: () => unknown;
  busy: () => boolean;
  expandedContent: () => string;
  shortcutColumns: () => readonly (readonly string[])[];
  notices: ReturnType<typeof useComposerNotices>;
  draftBuffer: ReturnType<typeof useDraftBuffer>;
  historySearch: ReturnType<typeof useHistorySearch>;
  images: ReturnType<typeof useImageAttachments>;
  submitController: ReturnType<typeof useComposerSubmit>;
  controls: ReturnType<typeof useComposerControls>;
  completions: ReturnType<typeof useComposerCompletions>;
  actions: ReturnType<typeof createComposerActions>;
}

export function buildComposerController(deps: BuildComposerControllerInput): ComposerController {
  const {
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
  } = deps;

  return {
    get status() {
      return status();
    },
    get context() {
      return contextEstimate();
    },
    get shortcuts() {
      return notices.shortcuts();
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
    confirmExit: actions.confirmExit,
    pressEof: actions.pressEof,
    flash: notices.flash,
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
      return notices.slotNotice();
    },
    get exitKey() {
      return notices.notice() ? notices.exitKey() : undefined;
    },
    get toast() {
      return notices.notice();
    },
    get notice() {
      const at = controls.footer();
      const agent = controls.footerAgent();
      return at !== null && agent
        ? `${agent.kind} ${Math.min(at, controls.runningTasks().length - 1) + 1}/${controls.runningTasks().length} · enter to open · x to stop · esc to leave`
        : notices.notice();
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
    selectCompletion: actions.selectCompletion,
    moveCompletion: actions.moveCompletion,
    acceptCompletionAt: actions.acceptCompletionAt,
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
    interrupt: actions.interrupt,
    shutdown: submitController.shutdown,
  };
}
