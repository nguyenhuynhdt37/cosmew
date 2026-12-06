import {
  CosmewError,
  type DesktopNotificationEvent,
  type PendingQuestion,
  type PermissionMode,
  type PlanApprovalOutcome,
  type PlanApprovalResolution,
  type PlanProposal,
  type PlanState,
  type UserAnswers,
  type UserInputOutcome,
  type UserQuestion,
  type InteractionEvent,
} from '@cosmew/contracts';
import type {AgentMode, CosmewBackendPorts, ReactiveAgentEventKind} from './types';

export interface PlanAndQuestionsHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  currentMode(): AgentMode;
  setCurrentMode(mode: AgentMode): void;
  rememberSessionMode(sessionId: string, mode: AgentMode): void;
  deleteTransientSessionMode(sessionId: string): void;
  toolsEnabled(): boolean;
  permissionMode(): PermissionMode;
  setPermissionMode(mode: PermissionMode): PermissionMode;
  notify(kind: ReactiveAgentEventKind, detail?: string): void;
  notifyStateChange(): void;
  notifyDesktop(input: Pick<DesktopNotificationEvent, 'id' | 'kind' | 'sessionId' | 'body'>): void;
  emitInteraction(event: InteractionEvent, sessionId?: string): void;
}

/**
 * Owns plan mode transitions, Markdown plan drafts, plan approval dialogs,
 * and `request_user_input` pending questions (ADR 0042, ADR 0166).
 */
export class PlanAndQuestionsController {
  private readonly pendingPlanTitle = new Map<string, string>();
  private planApproval:
    | {
        request: PlanProposal;
        signal?: AbortSignal;
        resolve: (outcome: PlanApprovalOutcome) => void;
        reject: (error: unknown) => void;
        cleanup: () => void;
      }
    | undefined;
  private readonly planListeners = new Set<(proposal: PlanProposal) => void>();
  private readonly questions = new Map<
    string,
    {sessionId: string | undefined; request: PendingQuestion; settle: (outcome: UserInputOutcome) => void}
  >();
  private userInputAvailable = false;

  constructor(private readonly host: PlanAndQuestionsHost) {}

  deletePlanTitle(sessionId: string): void {
    this.pendingPlanTitle.delete(sessionId);
    if (this.planApproval?.request.sessionId === sessionId) this.cancelPlanApproval();
  }

  dismissSessionQuestions(sessionId: string | undefined, includeUnscoped = false): void {
    for (const [questionId, entry] of [...this.questions.entries()]) {
      if (entry.sessionId === sessionId || (includeUnscoped && entry.sessionId === undefined)) {
        this.settleQuestion(questionId, {kind: 'dismissed'});
      }
    }
  }

  /** The active session's plan (`update_plan`, ADR 0042), or null. */
  plan(): PlanState | null {
    const id = this.host.currentSessionId();
    return id ? (this.host.ports.getPlan?.(id) ?? null) : null;
  }

  pendingPlanApproval(): PlanProposal | null {
    return this.planApproval ? structuredClone(this.planApproval.request) : null;
  }

  /** Durable review history; unlike pendingPlanApproval it may survive restart. */
  planProposal(): PlanProposal | null {
    const id = this.host.currentSessionId();
    const proposal = id ? this.host.ports.getPlanProposal?.(id) : null;
    return proposal ? structuredClone(proposal) : null;
  }

  onPlanProposed(listener: (proposal: PlanProposal) => void): () => void {
    this.planListeners.add(listener);
    return () => this.planListeners.delete(listener);
  }

  canEnterPlanMode(): boolean {
    return (
      this.host.toolsEnabled() &&
      this.userInputAvailable &&
      this.host.currentMode() === 'chat' &&
      this.host.permissionMode() !== 'plan'
    );
  }

  /** Transitions an active interactive session into read-only Plan mode mid-turn (ADR 0166). */
  enterPlanMode(options?: {reason?: string; title?: string}): {mode: 'plan'; path?: string} {
    const sessionId = this.host.currentSessionId();
    if (!this.canEnterPlanMode() || !sessionId) throw new CosmewError('POLICY');
    this.host.setPermissionMode('plan');
    this.host.rememberSessionMode(sessionId, 'plan');
    this.host.deleteTransientSessionMode(sessionId);
    this.host.setCurrentMode('plan');
    const cleanTitle = options?.title ? this.host.ports.sanitizeText(options.title.trim()).slice(0, 200) : undefined;
    if (cleanTitle) this.pendingPlanTitle.set(sessionId, cleanTitle);
    const existing = this.planProposal();
    this.host.notifyStateChange();
    return {mode: 'plan', ...(existing?.path ? {path: existing.path} : {})};
  }

  canProposePlan(): boolean {
    return (
      this.host.toolsEnabled() &&
      (this.host.permissionMode() === 'plan' || this.host.currentMode() === 'plan') &&
      this.host.currentMode() !== 'review'
    );
  }

  /** Saves or updates a durable Markdown plan draft without requesting approval yet (ADR 0166). */
  savePlanDraft(text: string, options?: {title?: string; source?: 'agent' | 'user'}): PlanProposal {
    const source = options?.source ?? 'agent';
    const sessionId = this.host.currentSessionId();
    if (!sessionId) throw new CosmewError('NOT_FOUND');
    if (source !== 'user' && (!this.canProposePlan() || this.planApproval)) throw new CosmewError('POLICY');
    if (source === 'user' && this.planApproval) return this.editPlanProposal(text);
    if (typeof text !== 'string' || !text.trim() || text.length > 32000) throw new CosmewError('INVALID_INPUT');
    const cleanPlan = this.host.ports.sanitizeText(text.trim());
    if (!cleanPlan || cleanPlan.length > 32000) throw new CosmewError('INVALID_INPUT');
    const existing = this.planProposal();
    const rawTitle = options?.title?.trim();
    const cleanTitle = rawTitle
      ? this.host.ports.sanitizeText(rawTitle).slice(0, 200)
      : (existing?.title ?? this.pendingPlanTitle.get(sessionId));
    if (cleanTitle) this.pendingPlanTitle.delete(sessionId);
    const isReusableExisting = !!existing && existing.status === 'draft';
    const unchanged = isReusableExisting && existing.plan === cleanPlan && existing.title === cleanTitle;
    if (unchanged) return structuredClone(existing);
    const record: PlanProposal = {
      id: isReusableExisting ? existing.id : crypto.randomUUID(),
      sessionId,
      ...(cleanTitle ? {title: cleanTitle} : {}),
      plan: cleanPlan,
      createdAt: new Date().toISOString(),
      revision: existing ? (existing.revision ?? 1) + 1 : 1,
      status: 'draft',
      source,
    };
    const saved = this.host.ports.savePlanProposal?.(record.sessionId, record) ?? record;
    this.host.notifyStateChange();
    return structuredClone(saved);
  }

  /** Called only through the dispatcher; approval does not replay any tool. */
  proposePlan(plan: string, signal?: AbortSignal, title?: string): Promise<PlanApprovalOutcome> {
    if (!this.canProposePlan()) return Promise.reject(new CosmewError('POLICY'));
    if (!this.userInputAvailable)
      return Promise.resolve({kind: 'unavailable', reason: 'no interactive user is attached'});
    if (signal?.aborted) return Promise.reject(new CosmewError('CANCELLED'));
    const sessionId = this.host.currentSessionId();
    if (!sessionId || this.planApproval) return Promise.reject(new CosmewError('POLICY'));
    if (typeof plan !== 'string' || !plan.trim() || plan.length > 32000)
      return Promise.reject(new CosmewError('INVALID_INPUT'));
    const cleanPlan = this.host.ports.sanitizeText(plan.trim());
    const existing = this.planProposal();
    const rawTitle = title?.trim();
    const cleanTitle = rawTitle
      ? this.host.ports.sanitizeText(rawTitle).slice(0, 200)
      : ((existing?.status === 'draft' ? existing.title : undefined) ?? this.pendingPlanTitle.get(sessionId));
    this.pendingPlanTitle.delete(sessionId);
    const fromDraft = existing?.status === 'draft';
    const revision = fromDraft
      ? cleanPlan === existing.plan && cleanTitle === existing.title
        ? (existing.revision ?? 1)
        : (existing.revision ?? 1) + 1
      : 1;
    let request: PlanProposal = {
      id: fromDraft ? existing.id : crypto.randomUUID(),
      sessionId,
      ...(cleanTitle ? {title: cleanTitle} : {}),
      plan: cleanPlan,
      createdAt: new Date().toISOString(),
      status: 'proposed',
      source: 'agent',
      revision,
    };
    request = this.host.ports.savePlanProposal?.(request.sessionId, request) ?? request;
    return new Promise((resolve, reject) => {
      const onAbort = () => this.cancelPlanApproval();
      this.planApproval = {
        request,
        signal,
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      this.host.notify('plan.proposed');
      if (this.planApproval?.request === request) {
        this.host.notifyDesktop({
          id: `plan:${request.sessionId}:${request.id}:${request.revision ?? 'pending'}`,
          kind: 'input_needed',
          sessionId: request.sessionId,
          body: 'Plan review needed',
        });
      }
      for (const listener of [...this.planListeners]) {
        try {
          listener(structuredClone(request));
        } catch {
          /* observers have no authority */
        }
      }
    });
  }

  /** Update only a live pending review. Editing never changes permission mode or grants tools. */
  editPlanProposal(text: string, expected?: {id: string; expectedRevision: number}): PlanProposal {
    const pending = this.requirePlanApproval();
    if (typeof text !== 'string' || !text.trim() || text.length > 32000) throw new CosmewError('INVALID_INPUT');
    if (
      expected &&
      (expected.id !== pending.request.id || expected.expectedRevision !== (pending.request.revision ?? 1))
    )
      throw new CosmewError('POLICY');
    const plan = this.host.ports.sanitizeText(text.trim());
    if (!plan || plan.length > 32000) throw new CosmewError('INVALID_INPUT');
    if (plan === pending.request.plan) return structuredClone(pending.request);
    const record: PlanProposal = {...pending.request, plan, revision: (pending.request.revision ?? 1) + 1};
    delete record.path;
    const saved = this.host.ports.savePlanProposal?.(record.sessionId, record) ?? record;
    if (this.requirePlanApproval() !== pending) throw new CosmewError('POLICY');
    pending.request = saved;
    this.host.notify('plan.proposed');
    for (const listener of [...this.planListeners]) {
      try {
        listener(structuredClone(saved));
      } catch {
        /* observers have no authority */
      }
    }
    return structuredClone(saved);
  }

  private requirePlanApproval() {
    const pending = this.planApproval;
    if (!pending) throw new CosmewError('NOT_FOUND');
    if (
      pending.signal?.aborted ||
      !this.canProposePlan() ||
      pending.request.sessionId !== this.host.currentSessionId()
    ) {
      this.cancelPlanApproval();
      throw new CosmewError('POLICY');
    }
    return pending;
  }

  resolvePlanApproval(resolution: PlanApprovalResolution): void {
    const pending = this.requirePlanApproval();
    const object = typeof resolution === 'object' && resolution !== null ? resolution : undefined;
    const mode = typeof resolution === 'string' ? resolution : object && 'mode' in object ? object.mode : undefined;
    const feedback = object?.feedback;
    if (
      (mode !== undefined && mode !== 'manual' && mode !== 'acceptEdits') ||
      (object && (typeof feedback !== 'string' || !feedback.trim() || feedback.length > 4000)) ||
      (!mode && !object)
    )
      throw new CosmewError('INVALID_INPUT');
    const cleanFeedback = feedback === undefined ? undefined : this.host.ports.sanitizeText(feedback.trim());
    const outcome: PlanApprovalOutcome = mode
      ? {
          kind: 'approved',
          mode,
          ...(pending.request.revision! > 1 ? {plan: pending.request.plan} : {}),
          ...(cleanFeedback !== undefined ? {feedback: cleanFeedback} : {}),
        }
      : {
          kind: 'feedback',
          feedback: cleanFeedback!,
          ...(pending.request.revision! > 1 ? {plan: pending.request.plan} : {}),
        };
    const record: PlanProposal = {
      ...pending.request,
      status: outcome.kind === 'feedback' ? 'feedback' : 'approved',
      ...(cleanFeedback !== undefined ? {feedback: cleanFeedback} : {}),
      ...(outcome.kind === 'approved' ? {resolution: outcome.mode} : {}),
    };
    // Persist before granting a mode transition. Storage failure leaves the dialog pending.
    this.host.ports.savePlanProposal?.(record.sessionId, record);
    if (this.requirePlanApproval() !== pending) throw new CosmewError('POLICY');
    if (outcome.kind === 'approved') this.host.rememberSessionMode(record.sessionId, 'chat');
    if (this.requirePlanApproval() !== pending) throw new CosmewError('POLICY');
    this.planApproval = undefined;
    pending.cleanup();
    if (outcome.kind === 'approved') {
      this.host.setPermissionMode(outcome.mode === 'manual' ? 'default' : 'acceptEdits');
      this.host.setCurrentMode('chat');
    }
    pending.resolve(outcome);
    this.host.notify('plan.resolved');
  }

  cancelPlanApproval(): void {
    const pending = this.planApproval;
    if (!pending) return;
    this.planApproval = undefined;
    pending.cleanup();
    try {
      this.host.ports.savePlanProposal?.(pending.request.sessionId, {...pending.request, status: 'cancelled'});
      pending.reject(new CosmewError('CANCELLED'));
    } catch (error) {
      pending.reject(error);
    }
    this.host.notify('plan.resolved');
  }

  // ---- request_user_input (ADR 0042) -------------------------------------------------------
  /** An interactive UI is attached and can answer questions (the TUI sets it; `exec` never does). */
  setUserInputAvailable(available: boolean): void {
    if (!available) this.cancelPlanApproval();
    this.userInputAvailable = available;
    if (!available) for (const id of [...this.questions.keys()]) this.settleQuestion(id, {kind: 'dismissed'});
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

  /** Called by the composition root after `update_plan` stored a new plan. */
  planUpdated(): void {
    this.host.notify('plan.updated');
  }
}
