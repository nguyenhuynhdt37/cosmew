import {
  CosmewError,
  type PendingQuestion,
  type UserAnswers,
  type UserInputOutcome,
  type UserQuestion,
} from '@cosmew/contracts';
import type {PlanAndQuestionsHost} from './types';

interface PendingQuestionEntry {
  sessionId: string | undefined;
  request: PendingQuestion;
  settle: (outcome: UserInputOutcome) => void;
}

/** Quản lý các câu hỏi chờ của `request_user_input` và trạng thái sẵn sàng của UI tương tác (ADR 0042). */
export class QuestionsOperations {
  private readonly questions = new Map<string, PendingQuestionEntry>();
  private userInputAvailable = false;

  constructor(private readonly host: PlanAndQuestionsHost) {}

  dismissSessionQuestions(sessionId: string | undefined, includeUnscoped = false): void {
    for (const [questionId, entry] of [...this.questions.entries()]) {
      if (entry.sessionId === sessionId || (includeUnscoped && entry.sessionId === undefined)) {
        this.settleQuestion(questionId, {kind: 'dismissed'});
      }
    }
  }

  setUserInputAvailable(available: boolean): void {
    this.userInputAvailable = available;
    if (!available) {
      for (const id of [...this.questions.keys()]) this.settleQuestion(id, {kind: 'dismissed'});
    }
  }

  /** Bằng true khi có UI tương tác sẵn sàng trả lời câu hỏi. */
  userInputReady(): boolean {
    return this.userInputAvailable;
  }

  listPendingQuestions(): PendingQuestion[] {
    const currentSessionId = this.host.currentSessionId();
    return [...this.questions.values()]
      .filter(entry => entry.sessionId === undefined || entry.sessionId === currentSessionId)
      .map(entry => structuredClone(entry.request));
  }

  /**
   * Hỏi người dùng và chờ phản hồi. Nếu thiếu UI sẽ trả `unavailable` ngay; turn bị huỷ sẽ xoá
   * câu hỏi và reject bằng CANCELLED. Câu trả lời chỉ là văn bản cho mô hình, không cấp quyền gì.
   */
  askUser(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome> {
    if (!this.userInputAvailable)
      return Promise.resolve({kind: 'unavailable', reason: 'no interactive user is attached (non-interactive run)'});
    if (signal?.aborted) return Promise.reject(new CosmewError('CANCELLED'));
    const questionId = crypto.randomUUID();
    const currentSessionId = this.host.currentSessionId();
    const sessionId = currentSessionId ?? '';
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        this.questions.delete(questionId);
        this.host.notifyStateChange();
        reject(new CosmewError('CANCELLED'));
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      this.questions.set(questionId, {
        sessionId: currentSessionId,
        request: {
          questionId,
          questions: questions.map(question => ({
            ...question,
            header: this.host.ports.sanitizeText(question.header),
            question: this.host.ports.sanitizeText(question.question),
            options: question.options.map(option => ({
              label: this.host.ports.sanitizeText(option.label),
              description: this.host.ports.sanitizeText(option.description),
            })),
          })),
          createdAt: new Date().toISOString(),
        },
        settle: outcome => {
          signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        },
      });
      this.host.notify('question.asked', questions.map(q => q.header).join(', '));
      const request = this.questions.get(questionId)?.request;
      if (request) this.host.emitInteraction({type: 'question.asked', request}, sessionId);
    });
  }

  /** Trả lời theo id câu hỏi; mỗi câu hỏi cần ít nhất một câu trả lời (nhãn chọn hoặc văn bản tự do). */
  answerQuestion(questionId: string, answers: UserAnswers): void {
    const entry = this.questions.get(questionId);
    const currentSessionId = this.host.currentSessionId();
    if (!entry || (entry.sessionId !== undefined && entry.sessionId !== currentSessionId))
      throw new CosmewError('NOT_FOUND');
    const clean: UserAnswers = {};
    for (const question of entry.request.questions) {
      const given = answers[question.id]?.answers
        ?.map(answer =>
          String(answer)
            .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
            .trim()
            .slice(0, 2000),
        )
        .filter(Boolean);
      if (!given?.length || (!question.multiple && given.length > 1)) throw new CosmewError('INVALID_INPUT');
      clean[question.id] = {answers: given};
    }
    this.settleQuestion(questionId, {kind: 'answered', answers: clean});
  }

  /** Đóng hộp thoại cũng tính là một phản hồi: mô hình sẽ tiếp tục mà không có câu trả lời. */
  dismissQuestion(questionId: string): void {
    const entry = this.questions.get(questionId);
    const currentSessionId = this.host.currentSessionId();
    if (!entry || (entry.sessionId !== undefined && entry.sessionId !== currentSessionId))
      throw new CosmewError('NOT_FOUND');
    this.settleQuestion(questionId, {kind: 'dismissed'});
  }

  private settleQuestion(questionId: string, outcome: UserInputOutcome): void {
    const entry = this.questions.get(questionId);
    if (!entry) return;
    this.questions.delete(questionId);
    entry.settle(outcome);
    this.host.notify('question.answered', outcome.kind);
  }
}
