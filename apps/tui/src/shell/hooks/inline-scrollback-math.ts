import type {TranscriptItem} from '../../features/transcript/model';

export function isTranscriptItemSettled(item: TranscriptItem): boolean {
  return !item.streaming && !item.commandPending;
}

export interface InlineFooterHeightInput {
  terminalRows: number;
  ready: boolean;
  hasInContextOverlay: boolean;
  overlayId?: string;
  liveItemCount: number;
  working: boolean;
  composerVisualRows: number;
  composerMaxRows: number;
  autocompleteItems: number;
  hasShortcuts: boolean;
  hasSearch: boolean;
  hasPlan: boolean;
  planSteps: number;
  queuedCount: number;
  bannerRows: number;
  noticeRows: number;
  sideQuestionRows?: number;
}

/** Ngân sách chiều cao footer tất định, chống giật cho chế độ Inline split-footer của OpenTUI. */
export function computeInlineFooterHeight(input: InlineFooterHeightInput): number {
  const maxRows = Math.max(4, input.terminalRows - 1);
  if (!input.ready) {
    return Math.min(maxRows, Math.max(10, Math.min(20, input.terminalRows - 2)));
  }
  if (input.hasInContextOverlay) {
    const preferred =
      input.overlayId?.startsWith('plan:') || input.overlayId === 'theme'
        ? Math.floor(input.terminalRows * 0.72)
        : Math.floor(input.terminalRows * 0.6);
    return Math.min(maxRows, Math.max(11, Math.min(24, preferred)));
  }
  if (input.hasShortcuts) {
    return Math.min(maxRows, Math.max(10, Math.min(18, input.terminalRows - 3)));
  }
  if (input.hasSearch) {
    return Math.min(maxRows, Math.max(10, Math.min(16, input.terminalRows - 3)));
  }
  const editorRows = Math.max(1, Math.min(input.composerMaxRows, input.composerVisualRows));
  const autocompleteRows =
    input.autocompleteItems > 0 ? 1 + Math.min(input.autocompleteItems, input.terminalRows < 16 ? 3 : 5) : 0;
  const queuedRows = input.queuedCount > 0 ? 1 + Math.min(3, input.queuedCount) : 0;
  const spinnerRows = input.working ? 2 : 0;
  const planRows = input.hasPlan && input.working ? Math.min(6, Math.max(2, input.planSteps + 1)) : 0;
  const liveRows = input.liveItemCount > 0 ? Math.max(4, Math.min(12, Math.floor(input.terminalRows * 0.35))) : 0;
  // Đường kẻ trên + các hàng trình soạn thảo + đường kẻ dưới + gợi ý + footer trạng thái + banner/thông báo
  const chromeRows = 4 + editorRows + input.bannerRows + Math.min(3, input.noticeRows);
  const total =
    chromeRows + autocompleteRows + queuedRows + spinnerRows + planRows + liveRows + (input.sideQuestionRows ?? 0);
  return Math.max(5, Math.min(maxRows, total));
}
