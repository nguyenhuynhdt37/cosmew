import {FutrynError, type PermissionResolutionScope, type PlanApprovalResolution} from '@cosmew/contracts';
import {readBoundedJsonBody, readOptionalBoundedJsonBody} from '../security';
import {normalizeUserAnswers} from '../serializers';
import {runPromptTurn} from '../turn-runner';
import {MAX_BODY_BYTES, MAX_PROMPT_CHARS, type ActiveTurn, type WebCompanionContext} from '../types';
import {decodeRouteId, readGuardedJsonBody, requireJsonContentType} from './helpers';

function parseClientMessageId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 && raw.length <= 128 ? trimmed : undefined;
}

function ensureActiveSession(ctx: WebCompanionContext): string | Response {
  const existingId = ctx.client.activeSession()?.id;
  if (existingId) return existingId;
  try {
    const sessionId = ctx.client.createSession().id;
    ctx.enforceSafeMode();
    return sessionId;
  } catch (error) {
    if (error instanceof FutrynError && ['AUTH', 'NOT_FOUND', 'POLICY'].includes(error.code)) {
      return ctx.jsonError(400, 'No active account or model selected. Run cosmew and /login first.');
    }
    return ctx.jsonError(500, 'Failed to initialize session');
  }
}

export async function handlePostPrompt(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req, {busyMessage: 'A turn is already in progress'});
  if (!parsed.ok) return parsed.response;
  const {body} = parsed;

  if (typeof body.text !== 'string') return ctx.jsonError(400, 'Expected string field "text"');
  const text = body.text.trim();
  const pendingAttachments = ctx.client.imageAttachments();
  if (!text && pendingAttachments.length === 0) return ctx.jsonError(400, 'Prompt text must not be empty');
  if (text.length > MAX_PROMPT_CHARS) {
    return ctx.jsonError(400, `Prompt text exceeds maximum length (${MAX_PROMPT_CHARS} chars)`);
  }
  const clientMessageId = parseClientMessageId(body.clientMessageId);

  ctx.state.turnStarting = true;
  try {
    const sessionOrError = ensureActiveSession(ctx);
    if (sessionOrError instanceof Response) return sessionOrError;
    const currentSessionId = sessionOrError;

    const turnController = new AbortController();
    const turnSignal = AbortSignal.any([turnController.signal, ctx.lifecycle.signal]);
    const turnEntry: ActiveTurn = {controller: turnController, done: Promise.resolve()};
    ctx.state.activeTurn = turnEntry;

    const userDisplayText = [text, ...pendingAttachments.map(item => item.label)].filter(Boolean).join('\n');
    ctx.broadcast('userMessage', {
      sessionId: currentSessionId,
      text: userDisplayText,
      ...(clientMessageId ? {clientMessageId} : {}),
    });
    turnEntry.done = runPromptTurn(ctx, {sessionId: currentSessionId, text, turnSignal, turnEntry});
    ctx.broadcast('status', ctx.buildStatus());
    return ctx.jsonResponse(202, {accepted: true, sessionId: currentSessionId});
  } finally {
    ctx.state.turnStarting = false;
  }
}

export async function handlePostCancel(ctx: WebCompanionContext, req: Request): Promise<Response> {
  await readOptionalBoundedJsonBody(req, MAX_BODY_BYTES);
  const hadActive = ctx.state.activeTurn !== undefined || ctx.client.isSending();
  if (ctx.state.activeTurn) ctx.state.activeTurn.controller.abort();

  for (const pending of ctx.client.listPendingPermissions()) {
    ctx.clearPermissionExpiry(pending.approvalId);
    try {
      ctx.client.dismissPermissionDialog(pending.approvalId);
      ctx.broadcast('permissionResolved', {approvalId: pending.approvalId, decision: 'deny'});
    } catch {
      // Bỏ qua các quyền đã được xử lý xong.
    }
  }
  for (const question of ctx.client.listPendingQuestions()) {
    try {
      ctx.client.dismissQuestion(question.questionId);
      ctx.broadcast('questionResolved', {questionId: question.questionId, outcome: 'dismissed'});
    } catch {
      // Bỏ qua các câu hỏi đã được xử lý xong.
    }
  }
  if (ctx.client.pendingPlanApproval()) ctx.cancelPendingPlan();

  ctx.broadcast('status', ctx.buildStatus());
  return ctx.jsonResponse(200, {cancelled: hadActive});
}

function handleMissingPermission(ctx: WebCompanionContext, approvalId: string): Response {
  const recorded = ctx.client.listPermissions().find(item => item.approvalId === approvalId);
  if (recorded?.status === 'expired') {
    ctx.clearPermissionExpiry(approvalId);
    ctx.broadcast('permissionExpired', {approvalId, sessionId: ctx.client.activeSession()?.id ?? null});
    ctx.broadcast('status', ctx.buildStatus());
    return ctx.jsonError(404, 'Permission request expired or no longer pending');
  }
  return ctx.jsonError(404, 'Permission request not found or no longer pending');
}

export async function handlePostPermission(ctx: WebCompanionContext, req: Request, rawId: string): Promise<Response> {
  const contentTypeErr = requireJsonContentType(ctx, req);
  if (contentTypeErr) return contentTypeErr;
  const approvalId = decodeRouteId(ctx, rawId, 'Invalid permission ID');
  if (approvalId instanceof Response) return approvalId;

  const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
  const decision = body.decision;
  if (decision !== 'once' && decision !== 'session' && decision !== 'deny') {
    return ctx.jsonError(400, 'decision must be one of: once, session, deny');
  }

  const pending = ctx.client.listPendingPermissions().find(item => item.approvalId === approvalId);
  if (!pending) return handleMissingPermission(ctx, approvalId);

  if (pending.capability === 'settings.trust') {
    ctx.clearPermissionExpiry(pending.approvalId);
    try {
      ctx.client.dismissPermissionDialog(pending.approvalId);
    } catch {
      // Bỏ qua mục đã được đóng.
    }
    return ctx.jsonError(403, 'Repository settings trust must be approved in the Cosmew TUI');
  }
  if (decision !== 'deny' && !pending.decisions.includes(decision)) {
    return ctx.jsonError(403, 'Requested decision is not permitted for this approval');
  }

  try {
    const resolution = ctx.client.resolvePermission(
      pending.approvalId,
      pending.scopeHash,
      decision as PermissionResolutionScope,
    );
    ctx.clearPermissionExpiry(pending.approvalId);
    ctx.broadcast('permissionResolved', {approvalId: pending.approvalId, decision});
    ctx.broadcast('status', ctx.buildStatus());
    return ctx.jsonResponse(200, {
      approvalId: resolution.approvalId,
      decision: resolution.decision,
      resolvedAt: resolution.resolvedAt,
    });
  } catch (error) {
    if (error instanceof FutrynError && error.code === 'NOT_FOUND') {
      return ctx.jsonError(404, 'Permission request not found or no longer pending');
    }
    return ctx.jsonError(403, 'Permission request could not be resolved');
  }
}

function dismissQuestionAction(ctx: WebCompanionContext, questionId: string): Response {
  try {
    ctx.client.dismissQuestion(questionId);
    ctx.broadcast('questionResolved', {questionId, outcome: 'dismissed'});
    ctx.broadcast('status', ctx.buildStatus());
    return ctx.jsonResponse(200, {questionId, outcome: 'dismissed'});
  } catch (error) {
    if (error instanceof FutrynError && error.code === 'NOT_FOUND') {
      return ctx.jsonError(404, 'Question not found or no longer pending');
    }
    return ctx.jsonError(400, 'Question could not be dismissed');
  }
}

function answerQuestionAction(ctx: WebCompanionContext, questionId: string, rawAnswers: unknown): Response {
  const answers = normalizeUserAnswers(rawAnswers);
  if (!answers) return ctx.jsonError(400, 'Expected answers object mapping questionId to {answers: string[]}');
  try {
    ctx.client.answerQuestion(questionId, answers);
    ctx.broadcast('questionResolved', {questionId, outcome: 'answered'});
    ctx.broadcast('status', ctx.buildStatus());
    return ctx.jsonResponse(200, {questionId, outcome: 'answered'});
  } catch (error) {
    if (error instanceof FutrynError) {
      if (error.code === 'NOT_FOUND') return ctx.jsonError(404, 'Question not found or no longer pending');
      if (error.code === 'INVALID_INPUT') return ctx.jsonError(400, 'Invalid or incomplete answers');
    }
    return ctx.jsonError(400, 'Question could not be answered');
  }
}

export async function handlePostQuestion(ctx: WebCompanionContext, req: Request, rawId: string): Promise<Response> {
  const contentTypeErr = requireJsonContentType(ctx, req);
  if (contentTypeErr) return contentTypeErr;
  const questionId = decodeRouteId(ctx, rawId, 'Invalid question ID', 128);
  if (questionId instanceof Response) return questionId;

  const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
  const action = body.action ?? (body.answers !== undefined ? 'answer' : undefined);
  if (action === 'dismiss') return dismissQuestionAction(ctx, questionId);
  if (action === 'answer') return answerQuestionAction(ctx, questionId, body.answers);
  return ctx.jsonError(400, 'action must be "answer" or "dismiss"');
}

export function handleGetPlan(ctx: WebCompanionContext): Response {
  return ctx.jsonResponse(200, {
    sessionId: ctx.client.activeSession()?.id ?? null,
    plan: ctx.client.plan(),
    proposal: ctx.client.planProposal(),
    pendingApproval: ctx.client.pendingPlanApproval(),
  });
}

function mapPlanApprovalError(ctx: WebCompanionContext, error: unknown, fallbackMessage: string): Response {
  if (error instanceof FutrynError) {
    if (error.code === 'NOT_FOUND') return ctx.jsonError(404, 'No pending plan approval');
    if (error.code === 'INVALID_INPUT') return ctx.jsonError(400, error.message);
    if (error.code === 'POLICY') return ctx.jsonError(409, error.message);
  }
  return ctx.jsonError(400, fallbackMessage);
}

function applyPlanFeedback(ctx: WebCompanionContext, proposalId: string, rawFeedback: unknown): Response {
  const feedback = typeof rawFeedback === 'string' ? rawFeedback.trim() : '';
  if (!feedback || feedback.length > 4000) {
    return ctx.jsonError(400, 'feedback must be a non-empty string up to 4000 characters');
  }
  try {
    ctx.client.resolvePlanApproval({feedback});
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {proposalId, action: 'feedback', status});
  } catch (error) {
    return mapPlanApprovalError(ctx, error, 'Plan feedback could not be applied');
  }
}

function applyPlanApproval(ctx: WebCompanionContext, proposalId: string, body: Record<string, unknown>): Response {
  const rawMode = body.mode;
  const mode = rawMode === undefined ? 'manual' : rawMode === 'manual' || rawMode === 'acceptEdits' ? rawMode : null;
  if (!mode) return ctx.jsonError(400, 'mode must be "manual" or "acceptEdits"');

  const feedback = typeof body.feedback === 'string' && body.feedback.trim() ? body.feedback.trim() : undefined;
  if (feedback && feedback.length > 4000) {
    return ctx.jsonError(400, 'feedback must be at most 4000 characters');
  }
  const resolution: PlanApprovalResolution = feedback ? {mode, feedback} : mode;
  try {
    ctx.client.resolvePlanApproval(resolution);
    ctx.state.selectedMode = mode === 'acceptEdits' ? 'acceptEdits' : 'default';
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {proposalId, action: 'approve', mode, status});
  } catch (error) {
    return mapPlanApprovalError(ctx, error, 'Plan approval failed');
  }
}

export async function handlePostPlanApproval(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const contentTypeErr = requireJsonContentType(ctx, req);
  if (contentTypeErr) return contentTypeErr;

  const body = await readBoundedJsonBody(req, MAX_BODY_BYTES);
  const pending = ctx.client.pendingPlanApproval();
  if (!pending) return ctx.jsonError(404, 'No pending plan approval');
  if (typeof body.proposalId === 'string' && body.proposalId !== pending.id) {
    return ctx.jsonError(409, 'Plan proposal has changed');
  }

  if (body.action === 'cancel') {
    ctx.cancelPendingPlan();
    const status = ctx.buildStatus();
    ctx.broadcast('status', status);
    return ctx.jsonResponse(200, {proposalId: pending.id, action: 'cancel', status});
  }
  if (body.action === 'feedback') return applyPlanFeedback(ctx, pending.id, body.feedback);
  if (body.action === 'approve') return applyPlanApproval(ctx, pending.id, body);
  return ctx.jsonError(400, 'action must be one of: approve, feedback, cancel');
}
