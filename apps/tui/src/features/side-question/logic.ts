import {CosmewError, type ErrorCode} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {safeText, stringCells, truncateText, wrapText} from '../../ui/primitives/text-layout';
import type {SideQuestionPhase, SideQuestionState} from './types';

export const INITIAL_SIDE_QUESTION_STATE: SideQuestionState = {
  phase: 'idle',
  question: '',
  answer: '',
  error: '',
  copied: false,
  startedAt: null,
};

export interface SideQuestionLayout {
  readonly outerWidth: number;
  readonly innerWidth: number;
  readonly compact: boolean;
  readonly chromeRows: number;
  readonly maxBodyRows: number;
}

export interface SideQuestionBodyView {
  readonly lines: readonly string[];
  readonly truncatedTop: number;
  readonly truncatedBottom: number;
  readonly isPlaceholder: boolean;
  readonly isError: boolean;
}

export interface SideQuestionHeaderParts {
  readonly prefix: string;
  readonly question: string;
  readonly badge: string;
}

export interface SideQuestionShortcutContext {
  readonly state: SideQuestionState;
  readonly overlayActive: boolean;
  readonly detailed: boolean;
  readonly composerEmpty: boolean;
  readonly hasAttachments: boolean;
  readonly autocompleteOpen: boolean;
  readonly searchOpen: boolean;
  readonly shortcutsOpen: boolean;
  readonly inlineShellActive: boolean;
  readonly footerFocused: boolean;
  readonly diffFocused: boolean;
}

export interface SideQuestionShortcutEligibility {
  readonly canDismiss: boolean;
  readonly canCopy: boolean;
}

const ERROR_MESSAGES: Partial<Record<ErrorCode, readonly [string, string]>> = {
  AUTH: ['Sign in or select a model before using /btw.', 'Hãy đăng nhập hoặc chọn mô hình trước khi dùng /btw.'],
  UNSUPPORTED: ['/btw is unavailable for this backend.', 'Backend hiện tại chưa hỗ trợ /btw.'],
  INVALID_INPUT: ['Usage: /btw <question>', 'Cách dùng: /btw <câu hỏi>'],
  RATE_LIMIT: [
    'Rate limit reached. Try /btw again shortly.',
    'Đã chạm giới hạn tần suất. Hãy thử lại /btw sau ít giây.',
  ],
  CONTEXT_LIMIT: ['Context window limit reached for /btw.', 'Đã vượt giới hạn cửa sổ ngữ cảnh cho /btw.'],
};

function pickFittingLabel(candidates: readonly string[], maxWidth: number): string {
  const limit = Math.max(1, Math.floor(maxWidth));
  for (const candidate of candidates) if (stringCells(candidate) <= limit) return candidate;
  return truncateText(candidates.at(-1) ?? '', limit);
}

function clipSettledBody(
  lines: readonly string[],
  maxBodyRows: number,
  width: number,
  isError: boolean,
  tr: (en: string, vi: string) => string,
): SideQuestionBodyView {
  if (lines.length <= maxBodyRows) {
    return {lines, truncatedTop: 0, truncatedBottom: 0, isPlaceholder: false, isError};
  }
  if (maxBodyRows < 3) {
    return {
      lines: lines.slice(0, maxBodyRows),
      truncatedTop: 0,
      truncatedBottom: lines.length - maxBodyRows,
      isPlaceholder: false,
      isError,
    };
  }
  const hidden = lines.length - (maxBodyRows - 1);
  const notice = isError
    ? truncateText(tr(`… (+${hidden} more lines)`, `… (+${hidden} dòng nữa)`), width)
    : pickFittingLabel(
        [
          tr(`… (+${hidden} more lines · c to copy)`, `… (+${hidden} dòng nữa · nhấn c để sao chép)`),
          tr(`… (+${hidden} lines · c copy)`, `… (+${hidden} dòng · c sao chép)`),
          `… (+${hidden})`,
        ],
        width,
      );
  return {
    lines: [...lines.slice(0, maxBodyRows - 1), notice],
    truncatedTop: 0,
    truncatedBottom: hidden,
    isPlaceholder: false,
    isError,
  };
}

/** Tính kích thước khung và số dòng nội dung tối đa để hộp `/btw` không bao giờ tràn trên terminal nhỏ. */
export function computeSideQuestionLayout(terminalColumns: number, terminalRows: number): SideQuestionLayout {
  const outerWidth = Math.max(1, Math.floor(terminalColumns || 80));
  const rows = Math.max(1, Math.floor(terminalRows || 24));
  const compact = rows < 12 || outerWidth < 24;
  const innerWidth = compact ? outerWidth : Math.max(1, outerWidth - 4);
  const chromeRows = compact ? 2 : 4;
  const maxBodyRows =
    rows < 12
      ? Math.max(1, rows - 7)
      : rows < 20
        ? Math.max(1, Math.min(5, rows - 10))
        : Math.max(6, Math.min(14, Math.floor(rows * 0.4)));
  return {outerWidth, innerWidth, compact, chromeRows, maxBodyRows};
}

/** Ngắt dòng và cắt gọn nội dung trả lời: bám đuôi khi đang stream và chừa dòng tóm tắt khi quá dài. */
export function formatSideQuestionBody(input: {
  phase: SideQuestionPhase;
  answer: string;
  error: string;
  width: number;
  maxBodyRows: number;
  language: UiLanguage;
}): SideQuestionBodyView {
  const width = Math.max(1, Math.floor(input.width));
  const maxBodyRows = Math.max(1, Math.floor(input.maxBodyRows));
  const tr = (en: string, vi: string) => (input.language === 'vi' ? vi : en);

  if (input.phase === 'idle') {
    return {lines: [], truncatedTop: 0, truncatedBottom: 0, isPlaceholder: false, isError: false};
  }
  if (input.phase === 'error') {
    const cleanError =
      safeText(input.error).replace(/\r\n?/g, '\n').trim() || tr('Request failed.', 'Yêu cầu thất bại.');
    const wrapped = wrapText(cleanError, width);
    return clipSettledBody(wrapped.length ? wrapped : [cleanError], maxBodyRows, width, true, tr);
  }

  const cleanAnswer = safeText(input.answer).replace(/\r\n?/g, '\n');
  if (input.phase === 'streaming' && !cleanAnswer) {
    return {
      lines: [truncateText(tr('Answering…', 'Đang trả lời…'), width)],
      truncatedTop: 0,
      truncatedBottom: 0,
      isPlaceholder: true,
      isError: false,
    };
  }
  if (input.phase === 'answered' && !cleanAnswer.trim()) {
    return {
      lines: [truncateText(tr('(No response)', '(Không có nội dung phản hồi)'), width)],
      truncatedTop: 0,
      truncatedBottom: 0,
      isPlaceholder: true,
      isError: false,
    };
  }

  const wrapped = wrapText(cleanAnswer, width);
  const lines = wrapped.length ? wrapped : [''];
  if (input.phase === 'streaming' && lines.length > maxBodyRows) {
    return {
      lines: lines.slice(-maxBodyRows),
      truncatedTop: lines.length - maxBodyRows,
      truncatedBottom: 0,
      isPlaceholder: false,
      isError: false,
    };
  }
  return clipSettledBody(lines, maxBodyRows, width, false, tr);
}

/** Tính chính xác số hàng terminal của card (dùng cho ngân sách chiều cao Inline split-footer). */
export function computeSideQuestionCardRows(input: {
  state: SideQuestionState;
  terminalColumns: number;
  terminalRows: number;
  language: UiLanguage;
}): number {
  if (input.state.phase === 'idle') return 0;
  const layout = computeSideQuestionLayout(input.terminalColumns, input.terminalRows);
  const body = formatSideQuestionBody({
    phase: input.state.phase,
    answer: input.state.answer,
    error: input.state.error,
    width: layout.innerWidth,
    maxBodyRows: layout.maxBodyRows,
    language: input.language,
  });
  return layout.chromeRows + body.lines.length;
}

export function sideQuestionHeaderParts(input: {
  question: string;
  phase: SideQuestionPhase;
  copied: boolean;
  truncatedTop: number;
  width: number;
  language: UiLanguage;
}): SideQuestionHeaderParts {
  const width = Math.max(1, Math.floor(input.width));
  const tr = (en: string, vi: string) => (input.language === 'vi' ? vi : en);
  const prefix = '/btw';
  const cleanQuestion = safeText(input.question).replace(/\s+/g, ' ').trim();

  let badge = '';
  if (input.copied) badge = tr('Copied', 'Đã sao chép');
  else if (input.phase === 'streaming') {
    badge =
      input.truncatedTop > 0
        ? tr(`↑${input.truncatedTop} · Answering…`, `↑${input.truncatedTop} · Đang trả lời…`)
        : tr('Answering…', 'Đang trả lời…');
  } else if (input.phase === 'error') badge = tr('Error', 'Lỗi');

  const prefixCells = stringCells(prefix);
  if (width <= prefixCells) return {prefix: truncateText(prefix, width), question: '', badge: ''};
  if (badge && prefixCells + 1 + stringCells(badge) > width) {
    badge = truncateText(badge, Math.max(0, width - prefixCells - 1));
  }
  const questionRoom = width - prefixCells - 1 - (badge ? stringCells(badge) + 2 : 0);
  const question = questionRoom >= 3 && cleanQuestion ? truncateText(cleanQuestion, questionRoom) : '';
  return {prefix, question, badge};
}

export function sideQuestionShortcutHint(input: {
  phase: SideQuestionPhase;
  hasAnswer: boolean;
  submissionBusy: boolean;
  language: UiLanguage;
  maxWidth: number;
}): string {
  const tr = (en: string, vi: string) => (input.language === 'vi' ? vi : en);
  if (input.phase === 'streaming') {
    return pickFittingLabel(
      input.submissionBusy
        ? [tr('Esc cancel · main turn continues', 'Esc hủy · lượt chính vẫn chạy'), tr('Esc cancel', 'Esc hủy')]
        : [tr('Esc cancel', 'Esc hủy')],
      input.maxWidth,
    );
  }
  if (input.phase === 'answered' && input.hasAnswer) {
    return pickFittingLabel(
      [
        tr('Esc / Enter / Space dismiss · c copy', 'Esc / Enter / Space đóng · c sao chép'),
        tr('Esc/Enter/Space close · c copy', 'Esc/Enter/Space đóng · c chép'),
        tr('Esc dismiss · c copy', 'Esc đóng · c chép'),
      ],
      input.maxWidth,
    );
  }
  return pickFittingLabel(
    [
      tr('Esc / Enter / Space dismiss', 'Esc / Enter / Space đóng'),
      tr('Esc/Enter/Space close', 'Esc/Enter/Space đóng'),
      tr('Esc dismiss', 'Esc đóng'),
    ],
    input.maxWidth,
  );
}

export function availableSideQuestionActions(state: SideQuestionState): {
  dismiss: boolean;
  cancel: boolean;
  copy: boolean;
} {
  if (state.phase === 'idle') return {dismiss: false, cancel: false, copy: false};
  if (state.phase === 'streaming') return {dismiss: true, cancel: true, copy: false};
  return {dismiss: true, cancel: false, copy: state.phase === 'answered' && state.answer.trim().length > 0};
}

export function canHandleSideQuestionShortcut(context: SideQuestionShortcutContext): SideQuestionShortcutEligibility {
  const actions = availableSideQuestionActions(context.state);
  const blocked =
    context.overlayActive ||
    context.detailed ||
    !context.composerEmpty ||
    context.hasAttachments ||
    context.autocompleteOpen ||
    context.searchOpen ||
    context.shortcutsOpen ||
    context.inlineShellActive ||
    context.footerFocused ||
    context.diffFocused;
  if (blocked || context.state.phase === 'streaming') return {canDismiss: false, canCopy: false};
  return {
    canDismiss: actions.dismiss && (context.state.phase === 'answered' || context.state.phase === 'error'),
    canCopy: actions.copy,
  };
}

export function formatSideQuestionError(error: unknown, language: UiLanguage): string {
  const tr = (en: string, vi: string) => (language === 'vi' ? vi : en);
  if (error instanceof CosmewError) {
    const mapped = ERROR_MESSAGES[error.code];
    if (mapped) return tr(mapped[0], mapped[1]);
    const detail = safeText(error.message ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    return detail
      ? truncateText(detail, 220)
      : tr(`Side question failed [${error.code}].`, `Hỏi bên lề thất bại [${error.code}].`);
  }
  const detail = error instanceof Error ? safeText(error.message).replace(/\s+/g, ' ').trim() : '';
  return detail ? truncateText(detail, 220) : tr('Side question failed.', 'Hỏi bên lề thất bại.');
}
