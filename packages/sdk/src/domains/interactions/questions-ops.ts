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

/** Owns `request_user_input` pending questions and interactive UI availability (ADR 0042). */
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

  /** True while an interactive UI can answer questions. */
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
   * Ask the user and wait. Without a UI it resolves `unavailable` at once; an aborted turn removes
   * the question and rejects with CANCELLED. Answers are text for the model and never grant anything.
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

  /** Answer by question id; every question needs at least one answer (a label or free text). */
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

  /** Closing the dialog is an answer too: the model continues without one. */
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
