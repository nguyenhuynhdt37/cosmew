import type {PendingQuestion, PlanProposal} from '@cosmew/contracts';
import {configOptions, normalizeUserAnswers, parsePlanApprovalResponse} from '../config-options';
import {DEFAULT_INTERACTION_TIMEOUT_MS, type AcpRuntime, type AcpSession} from '../types';
import {interactionSignal} from './tool-permission';

const PLAN_APPROVAL_OPTIONS = [
  {id: 'manual', label: 'Approve (manual permission checks)'},
  {id: 'acceptEdits', label: 'Approve (accept edits in workspace)'},
  {id: 'feedback', label: 'Request changes with feedback'},
  {id: 'cancel', label: 'Cancel plan'},
] as const;

function safeDismissQuestion(session: AcpSession, questionId: string): void {
  try {
    session.client.dismissQuestion(questionId);
  } catch {}
}

export async function requestUserQuestion(
  runtime: AcpRuntime,
  session: AcpSession,
  request: PendingQuestion,
  turnSignal?: AbortSignal,
): Promise<void> {
  if (!runtime.capabilities.questions) {
    safeDismissQuestion(session, request.questionId);
    return;
  }
  const signal = interactionSignal(runtime, session, DEFAULT_INTERACTION_TIMEOUT_MS, turnSignal);
  if (signal.aborted) {
    safeDismissQuestion(session, request.questionId);
    return;
  }
  try {
    const result = await runtime.rpc.request(
      'session/request_user_input',
      {sessionId: session.id, questionId: request.questionId, questions: request.questions},
      signal,
    );
    if (signal.aborted) {
      session.client.dismissQuestion(request.questionId);
      return;
    }
    const answers = normalizeUserAnswers(result, request);
    if (answers) session.client.answerQuestion(request.questionId, answers);
    else session.client.dismissQuestion(request.questionId);
  } catch {
    safeDismissQuestion(session, request.questionId);
  }
}

export async function requestPlanApproval(
  runtime: AcpRuntime,
  session: AcpSession,
  proposal: PlanProposal,
  turnSignal?: AbortSignal,
): Promise<void> {
  const {client, id} = session;
  const rejectPending = (feedback: string) => {
    try {
      if (client.pendingPlanApproval()?.id === proposal.id) {
        client.resolvePlanApproval({feedback});
      }
    } catch {}
  };
  if (!runtime.capabilities.planApproval) {
    rejectPending('Interactive plan approval is not supported by this ACP client. Present the plan directly in chat.');
    return;
  }
  const signal = interactionSignal(runtime, session, DEFAULT_INTERACTION_TIMEOUT_MS, turnSignal);
  if (signal.aborted) {
    rejectPending('Plan review was cancelled.');
    return;
  }
  try {
    const result = await runtime.rpc.request(
      'session/request_plan_approval',
      {
        sessionId: id,
        planId: proposal.id,
        revision: proposal.revision ?? 1,
        ...(proposal.title ? {title: proposal.title} : {}),
        plan: proposal.plan,
        options: PLAN_APPROVAL_OPTIONS,
      },
      signal,
    );
    if (signal.aborted) {
      rejectPending('Plan review was cancelled or timed out.');
      return;
    }
    const parsed = parsePlanApprovalResponse(result);
    if (parsed === 'cancel') {
      rejectPending('Plan review was cancelled by the user.');
      return;
    }
    if (client.pendingPlanApproval()?.id !== proposal.id) return;
    const previousModeId = client.permissionMode();
    client.resolvePlanApproval(parsed);
    const currentModeId = client.permissionMode();
    if (currentModeId !== previousModeId) {
      runtime.send(id, {sessionUpdate: 'current_mode_update', currentModeId});
      runtime.send(id, {sessionUpdate: 'config_option_update', configOptions: configOptions(client)});
    }
  } catch {
    rejectPending('Plan review could not be completed.');
  }
}
