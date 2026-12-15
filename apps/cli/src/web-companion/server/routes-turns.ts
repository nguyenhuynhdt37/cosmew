import {FutrynError, type PermissionResolutionScope, type PlanApprovalResolution} from '@cosmew/contracts';
import {isJsonContentType, readBoundedJsonBody, readOptionalBoundedJsonBody} from './security';
import {normalizeUserAnswers} from './serializers';
import {runPromptTurn} from './turn-runner';
import {MAX_BODY_BYTES, MAX_PROMPT_CHARS, type ActiveTurn, type WebCompanionContext} from './types';

export interface TurnRoutes {
  handlePostPrompt(req: Request): Promise<Response>;
  handlePostCancel(req: Request): Promise<Response>;
  handlePostPermission(req: Request, rawId: string): Promise<Response>;
  handlePostQuestion(req: Request, rawId: string): Promise<Response>;
  handleGetPlan(): Response;
  handlePostPlanApproval(req: Request): Promise<Response>;
}

export function createTurnRoutes(ctx: WebCompanionContext): TurnRoutes {
  const {client, state, isBusy, enforceSafeMode, buildStatus, cancelPendingPlan, broadcast} = ctx;
  const {clearPermissionExpiry, jsonResponse, jsonError} = ctx;

  const handlePostPrompt = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is already in progress');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    // Re-check synchronously right after awaiting the body to prevent TOCTOU races.
    if (state.closing) return jsonError(503, 'Server is shutting down');
    if (isBusy()) {
      return jsonError(409, 'A turn is already in progress');
    }

    if (typeof body.text !== 'string') return jsonError(400, 'Expected string field "text"');
    const text = body.text.trim();
    const pendingAttachments = client.imageAttachments();
    if (!text && pendingAttachments.length === 0) return jsonError(400, 'Prompt text must not be empty');
    if (text.length > MAX_PROMPT_CHARS) {
      return jsonError(400, `Prompt text exceeds maximum length (${MAX_PROMPT_CHARS} chars)`);
    }
    const clientMessageId =
      typeof body.clientMessageId === 'string' &&
      body.clientMessageId.trim().length > 0 &&
      body.clientMessageId.length <= 128
        ? body.clientMessageId.trim()
        : undefined;

    state.turnStarting = true;
    try {
      let sessionId = client.activeSession()?.id;
      if (!sessionId) {
        try {
          sessionId = client.createSession().id;
          enforceSafeMode();
        } catch (error) {
          if (error instanceof FutrynError && ['AUTH', 'NOT_FOUND', 'POLICY'].includes(error.code)) {
            return jsonError(400, 'No active account or model selected. Run cosmew and /login first.');
          }
          return jsonError(500, 'Failed to initialize session');
        }
      }

      const turnController = new AbortController();
      const turnSignal = AbortSignal.any([turnController.signal, ctx.lifecycle.signal]);
      const currentSessionId = sessionId;

      const turnEntry: ActiveTurn = {controller: turnController, done: Promise.resolve()};
      state.activeTurn = turnEntry;
      const userDisplayText = [text, ...pendingAttachments.map(item => item.label)].filter(Boolean).join('\n');
      broadcast('userMessage', {
        sessionId: currentSessionId,
        text: userDisplayText,
        ...(clientMessageId ? {clientMessageId} : {}),
      });
      turnEntry.done = runPromptTurn(ctx, {sessionId: currentSessionId, text, turnSignal, turnEntry});
      broadcast('status', buildStatus());
      return jsonResponse(202, {accepted: true, sessionId: currentSessionId});
    } finally {
      state.turnStarting = false;
    }
  };

  const handlePostCancel = async (req: Request): Promise<Response> => {
    await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
    const hadActive = state.activeTurn !== undefined || client.isSending();
    if (state.activeTurn) state.activeTurn.controller.abort();
    for (const pending of client.listPendingPermissions()) {
      clearPermissionExpiry(pending.approvalId);
      try {
        client.dismissPermissionDialog(pending.approvalId);
        broadcast('permissionResolved', {approvalId: pending.approvalId, decision: 'deny'});
      } catch {
        // Ignore already settled permissions.
      }
    }
    for (const q of client.listPendingQuestions()) {
      try {
        client.dismissQuestion(q.questionId);
        broadcast('questionResolved', {questionId: q.questionId, outcome: 'dismissed'});
      } catch {
        // Ignore already settled questions.
      }
    }
    if (client.pendingPlanApproval()) {
      cancelPendingPlan();
    }
    broadcast('status', buildStatus());
    return jsonResponse(200, {cancelled: hadActive});
  };

  const handlePostPermission = async (req: Request, rawId: string): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    let approvalId: string;
    try {
      approvalId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid permission ID');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const decision = body.decision;
    if (decision !== 'once' && decision !== 'session' && decision !== 'deny') {
      return jsonError(400, 'decision must be one of: once, session, deny');
    }
    const pending = client.listPendingPermissions().find(item => item.approvalId === approvalId);
    if (!pending) {
      const recorded = client.listPermissions().find(item => item.approvalId === approvalId);
      if (recorded?.status === 'expired') {
        clearPermissionExpiry(approvalId);
        broadcast('permissionExpired', {approvalId, sessionId: client.activeSession()?.id ?? null});
        broadcast('status', buildStatus());
        return jsonError(404, 'Permission request expired or no longer pending');
      }
      return jsonError(404, 'Permission request not found or no longer pending');
    }
    if (pending.capability === 'settings.trust') {
      clearPermissionExpiry(pending.approvalId);
      try {
        client.dismissPermissionDialog(pending.approvalId);
      } catch {
        // Ignore already dismissed.
      }
      return jsonError(403, 'Repository settings trust must be approved in the Cosmew TUI');
    }
    if (decision !== 'deny' && !pending.decisions.includes(decision)) {
      return jsonError(403, 'Requested decision is not permitted for this approval');
    }
    try {
      const resolution = client.resolvePermission(
        pending.approvalId,
        pending.scopeHash,
        decision as PermissionResolutionScope,
      );
      clearPermissionExpiry(pending.approvalId);
      broadcast('permissionResolved', {approvalId: pending.approvalId, decision});
      broadcast('status', buildStatus());
      return jsonResponse(200, {
        approvalId: resolution.approvalId,
        decision: resolution.decision,
        resolvedAt: resolution.resolvedAt,
      });
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'NOT_FOUND') {
        return jsonError(404, 'Permission request not found or no longer pending');
      }
      return jsonError(403, 'Permission request could not be resolved');
    }
  };

  const handlePostQuestion = async (req: Request, rawId: string): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    let questionId: string;
    try {
      questionId = decodeURIComponent(rawId);
    } catch {
      return jsonError(400, 'Invalid question ID');
    }
    if (!questionId || questionId.length > 128) return jsonError(400, 'Invalid question ID');
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const action = body.action ?? (body.answers !== undefined ? 'answer' : undefined);

    if (action === 'dismiss') {
      try {
        client.dismissQuestion(questionId);
        broadcast('questionResolved', {questionId, outcome: 'dismissed'});
        broadcast('status', buildStatus());
        return jsonResponse(200, {questionId, outcome: 'dismissed'});
      } catch (error) {
        if (error instanceof FutrynError && error.code === 'NOT_FOUND') {
          return jsonError(404, 'Question not found or no longer pending');
        }
        return jsonError(400, 'Question could not be dismissed');
      }
    }

    if (action === 'answer') {
      const answers = normalizeUserAnswers(body.answers);
      if (!answers) return jsonError(400, 'Expected answers object mapping questionId to {answers: string[]}');
      try {
        client.answerQuestion(questionId, answers);
        broadcast('questionResolved', {questionId, outcome: 'answered'});
        broadcast('status', buildStatus());
        return jsonResponse(200, {questionId, outcome: 'answered'});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'Question not found or no longer pending');
          if (error.code === 'INVALID_INPUT') return jsonError(400, 'Invalid or incomplete answers');
        }
        return jsonError(400, 'Question could not be answered');
      }
    }

    return jsonError(400, 'action must be "answer" or "dismiss"');
  };

  const handleGetPlan = (): Response =>
    jsonResponse(200, {
      sessionId: client.activeSession()?.id ?? null,
      plan: client.plan(),
      proposal: client.planProposal(),
      pendingApproval: client.pendingPlanApproval(),
    });

  const handlePostPlanApproval = async (req: Request): Promise<Response> => {
    if (!isJsonContentType(req.headers.get('content-type'))) {
      return jsonError(415, 'Content-Type must be application/json');
    }
    const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
    const pending = client.pendingPlanApproval();
    if (!pending) return jsonError(404, 'No pending plan approval');
    if (typeof body.proposalId === 'string' && body.proposalId !== pending.id) {
      return jsonError(409, 'Plan proposal has changed');
    }

    const action = body.action;
    if (action === 'cancel') {
      cancelPendingPlan();
      const status = buildStatus();
      broadcast('status', status);
      return jsonResponse(200, {proposalId: pending.id, action: 'cancel', status});
    }

    if (action === 'feedback') {
      const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
      if (!feedback || feedback.length > 4000) {
        return jsonError(400, 'feedback must be a non-empty string up to 4000 characters');
      }
      try {
        client.resolvePlanApproval({feedback});
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(200, {proposalId: pending.id, action: 'feedback', status});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'No pending plan approval');
          if (error.code === 'INVALID_INPUT') return jsonError(400, error.message);
          if (error.code === 'POLICY') return jsonError(409, error.message);
        }
        return jsonError(400, 'Plan feedback could not be applied');
      }
    }

    if (action === 'approve') {
      const rawMode = body.mode;
      const mode =
        rawMode === undefined ? 'manual' : rawMode === 'manual' || rawMode === 'acceptEdits' ? rawMode : null;
      if (!mode) return jsonError(400, 'mode must be "manual" or "acceptEdits"');
      const feedback = typeof body.feedback === 'string' && body.feedback.trim() ? body.feedback.trim() : undefined;
      if (feedback && feedback.length > 4000) {
        return jsonError(400, 'feedback must be at most 4000 characters');
      }
      const resolution: PlanApprovalResolution = feedback ? {mode, feedback} : mode;
      try {
        client.resolvePlanApproval(resolution);
        state.selectedMode = mode === 'acceptEdits' ? 'acceptEdits' : 'default';
        const status = buildStatus();
        broadcast('status', status);
        return jsonResponse(200, {proposalId: pending.id, action: 'approve', mode, status});
      } catch (error) {
        if (error instanceof FutrynError) {
          if (error.code === 'NOT_FOUND') return jsonError(404, 'No pending plan approval');
          if (error.code === 'INVALID_INPUT') return jsonError(400, error.message);
          if (error.code === 'POLICY') return jsonError(409, error.message);
        }
        return jsonError(400, 'Plan approval failed');
      }
    }

    return jsonError(400, 'action must be one of: approve, feedback, cancel');
  };

  return {
    handlePostPrompt,
    handlePostCancel,
    handlePostPermission,
    handlePostQuestion,
    handleGetPlan,
    handlePostPlanApproval,
  };
}
