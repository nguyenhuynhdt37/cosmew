import type {PendingQuestion, UserAnswers, UserQuestion} from '@cosmew/contracts';
import type {QuestionAnswerState, QuestionDialogState} from './types';

export type QuestionTranslator = (en: string, vi: string) => string;

export interface QuestionOptionItem {
  id: string;
  label: string;
  prefix?: string;
  muted?: boolean;
  numbered?: boolean;
}

/** Trạng thái khởi tạo mới cho một yêu cầu vừa hiển thị. */
export function stateFor(request: PendingQuestion): QuestionDialogState {
  return {
    questionId: request.questionId,
    tab: 0,
    answers: request.questions.map(() => ({cursor: 0, chosen: [], other: ''})),
  };
}

/** Các câu trả lời mà một câu hỏi sẽ gửi ngay bây giờ (nhãn tùy chọn, sau đó là văn bản tự do). */
export function answersFor(question: UserQuestion, state: QuestionAnswerState): string[] {
  const labels = state.chosen.map(index => question.options[index]?.label).filter((l): l is string => !!l);
  const other = state.other.trim();
  if (!question.multiple) return other && !labels.length ? [other] : labels.slice(0, 1);
  return other ? [...labels, other] : labels;
}

/** Bật/tắt hoặc chọn tùy chọn tại `index` (chọn đơn sẽ thay thế văn bản tự do). */
export function choose(question: UserQuestion, state: QuestionAnswerState, index: number): QuestionAnswerState {
  if (index < 0 || index >= question.options.length) return state;
  if (question.multiple) {
    const chosen = state.chosen.includes(index) ? state.chosen.filter(i => i !== index) : [...state.chosen, index];
    return {...state, cursor: index, chosen: chosen.sort((a, b) => a - b)};
  }
  return {...state, cursor: index, chosen: [index], other: ''};
}

/** Mọi câu hỏi đã trả lời: trả về payload cho `answerQuestion`, ngược lại trả về tab đầu tiên chưa trả lời. */
export function collect(
  request: PendingQuestion,
  dialog: QuestionDialogState,
): {ok: true; answers: UserAnswers} | {ok: false; missing: number} {
  const answers: UserAnswers = {};
  for (const [index, question] of request.questions.entries()) {
    const given = answersFor(question, dialog.answers[index]!);
    if (!given.length) return {ok: false, missing: index};
    answers[question.id] = {answers: given};
  }
  return {ok: true, answers};
}

export function buildQuestionChips(
  request: PendingQuestion,
  state: QuestionDialogState,
  several: boolean,
  tr: QuestionTranslator,
): string[] {
  return [
    ...request.questions.map((q, i) => `${answersFor(q, state.answers[i]!).length ? '☒' : '☐'} ${q.header}`),
    ...(several ? [tr('Submit', 'Gửi')] : []),
  ];
}

export function buildQuestionTabLabels(
  request: PendingQuestion,
  state: QuestionDialogState,
  chips: readonly string[],
  tr: QuestionTranslator,
): Record<string, string> {
  return Object.fromEntries(
    chips.map((chip, i) => [
      chip,
      i === request.questions.length
        ? tr('Send', 'Gửi')
        : `${answersFor(request.questions[i]!, state.answers[i]!).length ? '✓' : ''}${i + 1}`,
    ]),
  );
}

export function buildQuestionOptionItems(params: {
  question: UserQuestion;
  answer: QuestionAnswerState;
  typing: boolean;
  otherCursor: number;
  width: number;
  tr: QuestionTranslator;
  sliceOtherWindow: (text: string, cursor: number, maxWidth: number) => string;
}): QuestionOptionItem[] {
  const {question, answer, typing, otherCursor, width, tr, sliceOtherWindow} = params;
  return [
    ...question.options.map((option, i) => ({
      id: String(i),
      label: option.label,
      prefix: question.multiple ? (answer.chosen.includes(i) ? '[✔] ' : '[ ] ') : undefined,
    })),
    {
      id: 'other',
      label: answer.other
        ? typing
          ? sliceOtherWindow(answer.other, otherCursor, Math.max(4, width - 6 - (question.multiple ? 4 : 0)))
          : answer.other
        : tr('Type something.', 'Nhập câu trả lời.'),
      muted: !answer.other,
      prefix: question.multiple && answer.other ? '[✔] ' : undefined,
    },
    ...(question.multiple ? [{id: 'done', label: tr('Next', 'Tiếp'), numbered: false}] : []),
  ];
}

export function formatQuestionPosition(tab: number, total: number): string {
  return `${tab + 1}/${total}`;
}
