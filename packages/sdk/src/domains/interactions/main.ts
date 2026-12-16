import type {
  PendingQuestion,
  PlanApprovalOutcome,
  PlanApprovalResolution,
  PlanProposal,
  PlanState,
  UserAnswers,
  UserInputOutcome,
  UserQuestion,
} from '@cosmew/contracts';
import {PlanOperations} from './plan-ops';
import {QuestionsOperations} from './questions-ops';
import type {PlanAndQuestionsHost} from './types';

export type {PlanAndQuestionsHost};

/**
 * Quản lý chuyển đổi chế độ kế hoạch, bản nháp kế hoạch Markdown, hộp thoại duyệt kế hoạch
 * và các câu hỏi chờ của `request_user_input` (ADR 0042, ADR 0166).
 */
export class PlanAndQuestionsController {
  private readonly questions: QuestionsOperations;
  private readonly plans: PlanOperations;

  constructor(host: PlanAndQuestionsHost) {
    this.questions = new QuestionsOperations(host);
    this.plans = new PlanOperations(host, () => this.questions.userInputReady());
  }

  deletePlanTitle(sessionId: string): void {
    this.plans.deletePlanTitle(sessionId);
  }

  dismissSessionQuestions(sessionId: string | undefined, includeUnscoped = false): void {
    this.questions.dismissSessionQuestions(sessionId, includeUnscoped);
  }

  plan(): PlanState | null {
    return this.plans.plan();
  }

  pendingPlanApproval(): PlanProposal | null {
    return this.plans.pendingPlanApproval();
  }

  planProposal(): PlanProposal | null {
    return this.plans.planProposal();
  }

  onPlanProposed(listener: (proposal: PlanProposal) => void): () => void {
    return this.plans.onPlanProposed(listener);
  }

  canEnterPlanMode(): boolean {
    return this.plans.canEnterPlanMode();
  }

  enterPlanMode(options?: {reason?: string; title?: string}): {mode: 'plan'; path?: string} {
    return this.plans.enterPlanMode(options);
  }

  canProposePlan(): boolean {
    return this.plans.canProposePlan();
  }

  savePlanDraft(text: string, options?: {title?: string; source?: 'agent' | 'user'}): PlanProposal {
    return this.plans.savePlanDraft(text, options);
  }

  proposePlan(plan: string, signal?: AbortSignal, title?: string): Promise<PlanApprovalOutcome> {
    return this.plans.proposePlan(plan, signal, title);
  }

  editPlanProposal(text: string, expected?: {id: string; expectedRevision: number}): PlanProposal {
    return this.plans.editPlanProposal(text, expected);
  }

  resolvePlanApproval(resolution: PlanApprovalResolution): void {
    this.plans.resolvePlanApproval(resolution);
  }

  cancelPlanApproval(): void {
    this.plans.cancelPlanApproval();
  }

  /** UI tương tác đang gắn kết và có thể trả lời câu hỏi (TUI bật cờ này; `exec` thì không). */
  setUserInputAvailable(available: boolean): void {
    if (!available) this.plans.cancelPlanApproval();
    this.questions.setUserInputAvailable(available);
  }

  userInputReady(): boolean {
    return this.questions.userInputReady();
  }

  listPendingQuestions(): PendingQuestion[] {
    return this.questions.listPendingQuestions();
  }

  askUser(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome> {
    return this.questions.askUser(questions, signal);
  }

  answerQuestion(questionId: string, answers: UserAnswers): void {
    this.questions.answerQuestion(questionId, answers);
  }

  dismissQuestion(questionId: string): void {
    this.questions.dismissQuestion(questionId);
  }

  planUpdated(): void {
    this.plans.planUpdated();
  }
}
