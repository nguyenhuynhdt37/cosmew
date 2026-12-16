import {
  CosmewError,
  type PlanApprovalOutcome,
  type PlanApprovalResolution,
  type PlanProposal,
  type PlanState,
} from '@cosmew/contracts';
import type {PlanAndQuestionsHost} from './types';

interface PendingPlanApproval {
  request: PlanProposal;
  signal?: AbortSignal;
  resolve: (outcome: PlanApprovalOutcome) => void;
  reject: (error: unknown) => void;
  cleanup: () => void;
}

/** Quản lý chuyển đổi chế độ kế hoạch, bản nháp kế hoạch Markdown và hộp thoại duyệt kế hoạch (ADR 0042, ADR 0166). */
export class PlanOperations {
  private readonly pendingPlanTitle = new Map<string, string>();
  private planApproval: PendingPlanApproval | undefined;
  private readonly planListeners = new Set<(proposal: PlanProposal) => void>();

  constructor(
    private readonly host: PlanAndQuestionsHost,
    private readonly userInputReady: () => boolean,
  ) {}

  deletePlanTitle(sessionId: string): void {
    this.pendingPlanTitle.delete(sessionId);
    if (this.planApproval?.request.sessionId === sessionId) this.cancelPlanApproval();
  }

  /** Kế hoạch của session hiện tại (`update_plan`, ADR 0042), hoặc null. */
  plan(): PlanState | null {
    const id = this.host.currentSessionId();
    return id ? (this.host.ports.getPlan?.(id) ?? null) : null;
  }

  pendingPlanApproval(): PlanProposal | null {
    return this.planApproval ? structuredClone(this.planApproval.request) : null;
  }

  /** Lịch sử rà soát bền vững; khác với pendingPlanApproval, dữ liệu này tồn tại qua lần khởi động lại. */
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
      this.userInputReady() &&
      this.host.currentMode() === 'chat' &&
      this.host.permissionMode() !== 'plan'
    );
  }

  /** Chuyển session tương tác đang chạy sang chế độ Plan chỉ đọc ngay giữa turn (ADR 0166). */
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

  /** Lưu hoặc cập nhật bản nháp kế hoạch Markdown bền vững mà chưa yêu cầu phê duyệt (ADR 0166). */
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

  /** Chỉ gọi qua dispatcher; việc phê duyệt không chạy lại bất kỳ tool nào. */
  proposePlan(plan: string, signal?: AbortSignal, title?: string): Promise<PlanApprovalOutcome> {
    if (!this.canProposePlan()) return Promise.reject(new CosmewError('POLICY'));
    if (!this.userInputReady())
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
          /* bên quan sát không có thẩm quyền */
        }
      }
    });
  }

  /** Chỉ cập nhật bản rà soát đang chờ. Việc sửa không bao giờ đổi chế độ quyền hay cấp quyền tool. */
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
        /* bên quan sát không có thẩm quyền */
      }
    }
    return structuredClone(saved);
  }

  private requirePlanApproval(): PendingPlanApproval {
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
    // Lưu bền vững trước khi cấp chuyển chế độ. Nếu lưu lỗi thì giữ nguyên hộp thoại đang chờ.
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

  /** Được composition root gọi sau khi `update_plan` lưu kế hoạch mới. */
  planUpdated(): void {
    this.host.notify('plan.updated');
  }
}
