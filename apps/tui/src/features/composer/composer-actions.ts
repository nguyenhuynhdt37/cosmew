import {parseSlashCommand} from '@cosmew/sdk';
import {edit} from './logic';
import {createPasteState, expandPastes, replaceRange} from '../paste/main';
import type {ComposerOptions} from './types';
import type {useComposerCompletions} from './hooks/use-composer-completions';
import type {useComposerSubmit} from './hooks/use-composer-submit';
import type {useDraftBuffer} from './hooks/use-draft-buffer';
import type {useHistorySearch} from './hooks/use-history-search';
import type {useImageAttachments} from './hooks/use-image-attachments';

export interface ComposerActionsDeps {
  options: ComposerOptions;
  tr: (en: string, vi: string) => string;
  busy: () => boolean;
  draftBuffer: ReturnType<typeof useDraftBuffer>;
  historySearch: ReturnType<typeof useHistorySearch>;
  images: ReturnType<typeof useImageAttachments>;
  submitController: ReturnType<typeof useComposerSubmit>;
  completions: ReturnType<typeof useComposerCompletions>;
  dismissShortcuts: () => boolean;
  flash: (message: string, ms?: number) => void;
  report: (message: string) => void;
  setNotice: (message: string) => void;
  setExitKey: (key: 'Ctrl+C' | 'Ctrl+D' | undefined) => void;
  getEscapeAt: () => number | null;
  setEscapeAt: (value: number | null) => void;
  cancelVoice?: () => boolean;
  finishVoiceOnEnter?: () => boolean;
}

export function createComposerActions(deps: ComposerActionsDeps) {
  const {
    options,
    tr,
    busy,
    draftBuffer,
    historySearch,
    images,
    submitController,
    completions,
    dismissShortcuts,
    flash,
    report,
    setNotice,
    setExitKey,
    getEscapeAt,
    setEscapeAt,
  } = deps;
  let exitAt: number | null = null;
  let exitDAt: number | null = null;

  const enter = () => {
    if (deps.finishVoiceOnEnter?.()) return;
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
      // Giữ nguyên bí danh chính xác và các tham số hiện có trừ khi người dùng chọn lệnh khác.
      if (chosen.kind === 'command' && parsed.definition?.command === chosen.label) void submitController.submit(typed);
      else void submitController.submit(expandPastes(completions.complete(current, chosen)));
      return;
    }
    void submitController.submit();
  };

  /** Gắn vào Shell.onInterrupt; Shell là chủ sở hữu duy nhất của phím Esc. */
  const interrupt = () => {
    if (deps.cancelVoice?.()) return true;
    if (dismissShortcuts()) return true;
    if (images.selectedImage() !== null) {
      images.setSelectedImage(null);
      return true;
    }
    if (draftBuffer.applyVim('escape')) return true;
    if (submitController.abortShell()) return true;
    if (busy()) return false; // Host sở hữu AbortController của lượt sinh đang chạy.
    if (historySearch.isOpen()) {
      historySearch.closeSearch(true);
      return true;
    }
    if (completions.items().length) {
      completions.menu.setDismissed(true);
      return true;
    }
    const now = Date.now();
    const escapeAt = getEscapeAt();
    if (escapeAt !== null && now - escapeAt < 1500) {
      setEscapeAt(null);
      if (draftBuffer.current.value) {
        // Bản nháp bị xóa được đưa vào lịch sử (phím Lên gọi lại) và kill ring (Ctrl+Y).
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
      setEscapeAt(now);
      flash(tr('Esc again to clear', 'Nhấn Esc lần nữa để xóa'), 1500);
    }
    return true;
  };

  /** Shell phải gọi hàm này trước khi thoát; vòng đời khởi động/dọn dẹp của nó vẫn là nguồn chuẩn. */
  const confirmExit = () => {
    if (deps.cancelVoice?.()) return false;
    dismissShortcuts();
    if (historySearch.isOpen()) {
      historySearch.closeSearch(true);
      return false;
    }
    if (draftBuffer.current.value) {
      // Nhấn Ctrl+C trên văn bản sẽ xóa văn bản (Ctrl+Y khôi phục lại) và không kích hoạt chờ thoát.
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
  };

  /**
   * Ctrl+D: khi có chữ thì xóa ký tự sau con trỏ; khi ô nhập rỗng, lần đầu hiện gợi ý và lần
   * thứ hai trong vòng 1500 ms trả về true (shell sẽ thoát).
   */
  const pressEof = () => {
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
  };

  const selectCompletion = (index: number) => {
    const list = completions.items();
    if (!list.length) return;
    completions.menu.setSelected(Math.max(0, Math.min(list.length - 1, index)));
  };

  const moveCompletion = (delta: number) => {
    const list = completions.items();
    if (!list.length) return;
    const current = completions.selected();
    const base = current < 0 ? 0 : current;
    completions.menu.setSelected(Math.max(0, Math.min(list.length - 1, base + delta)));
  };

  const acceptCompletionAt = (index: number) => {
    const item = completions.items()[index];
    if (item) completions.acceptCompletion(item);
  };

  return {
    enter,
    interrupt,
    confirmExit,
    pressEof,
    selectCompletion,
    moveCompletion,
    acceptCompletionAt,
  };
}
