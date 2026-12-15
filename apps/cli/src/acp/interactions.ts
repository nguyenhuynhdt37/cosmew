import type {
  PendingQuestion,
  PermissionPromptRequest,
  PermissionResolutionScope,
  PlanProposal,
} from '@cosmew/contracts';
import {configOptions, normalizeUserAnswers, parsePlanApprovalResponse} from './config-options';
import {invalidParams, object} from './rpc';
import {
  DEFAULT_INTERACTION_TIMEOUT_MS,
  DEFAULT_PERMISSION_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  workspacePath,
  type AcpRuntime,
  type AcpSession,
} from './types';
import {textContent} from './updates';

const option = (kind: 'allow_once' | 'allow_always' | 'reject_once', name: string, optionId: string = kind) => ({
  optionId,
  kind,
  name,
});
const REJECT = option('reject_once', 'Deny');

const PERMISSION_KIND = {
  'fs.read': 'read',
  'fs.write': 'edit',
  'agent.state.write': 'edit',
  'process.execute': 'execute',
  'network.connect': 'fetch',
  'network.search': 'fetch',
  'settings.read': 'read',
} as const;

function interactionSignal(
  runtime: AcpRuntime,
  session: AcpSession,
  timeoutMs: number,
  turnSignal?: AbortSignal,
): AbortSignal {
  return AbortSignal.any([
    runtime.rpc.signal,
    session.permissions.signal,
    AbortSignal.timeout(timeoutMs),
    ...(turnSignal ? [turnSignal] : []),
  ]);
}

async function selectedOption(
  runtime: AcpRuntime,
  sessionId: string,
  toolCall: {toolCallId: string} & Record<string, unknown>,
  options: ReturnType<typeof option>[],
  signal: AbortSignal,
  aliases?: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  const result = await runtime.rpc.request('session/request_permission', {sessionId, toolCall, options}, signal);
  const outcome = object(object(result)?.outcome);
  if (signal.aborted || outcome?.outcome !== 'selected' || typeof outcome.optionId !== 'string') return;
  const direct = options.find(opt => opt.optionId === outcome.optionId)?.optionId;
  if (direct) return direct;
  const aliased = aliases && Object.hasOwn(aliases, outcome.optionId) ? aliases[outcome.optionId] : undefined;
  return aliased && options.some(opt => opt.optionId === aliased) ? aliased : undefined;
}

async function workspaceConsent(runtime: AcpRuntime, session: AcpSession, signal: AbortSignal): Promise<void> {
  const {id, client} = session;
  const cwd = client.workspace();
  const toolCall = {
    toolCallId: crypto.randomUUID(),
    title: `Allow Cosmew to work in ${cwd}?`,
    kind: 'other',
    status: 'pending',
    content: [
      textContent(
        'Allow for this session enables workspace tools without saving folder trust. Remembering saves folder consent. Denying keeps this session chat-only.',
      ),
    ],
  };
  runtime.send(id, {sessionUpdate: 'tool_call', ...toolCall});
  const answer = await selectedOption(
    runtime,
    id,
    toolCall,
    [
      option('allow_once', 'Allow for this session', 'allow_session'),
      option('allow_always', 'Allow and remember this folder', 'allow_always'),
      REJECT,
    ],
    signal,
    {allow_once: 'allow_always'},
  );
  let allowed = false;
  if ((answer === 'allow_session' || answer === 'allow_always') && !signal.aborted) {
    try {
      if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
      if (answer === 'allow_session') client.setToolsEnabled(true);
      else client.trustWorkspace();
      allowed = true;
    } catch {
      runtime.notice(id, 'Workspace consent could not be saved', 'This session will continue in chat-only mode.');
    }
  }
  runtime.send(id, {
    sessionUpdate: 'tool_call_update',
    toolCallId: toolCall.toolCallId,
    status: allowed ? 'completed' : 'failed',
  });
}

async function toolPermission(
  runtime: AcpRuntime,
  session: AcpSession,
  request: PermissionPromptRequest,
  turnSignal?: AbortSignal,
) {
  const {client, id} = session;
  const parsedExpiry = Date.parse(request.expiresAt);
  const remainingMs = Number.isFinite(parsedExpiry)
    ? Math.min(MAX_TIMEOUT_MS, Math.max(1, parsedExpiry - Date.now()))
    : DEFAULT_PERMISSION_TIMEOUT_MS;
  const signal = interactionSignal(runtime, session, remainingMs, turnSignal);
  if (signal.aborted || request.capability === 'settings.trust') {
    client.dismissPermissionDialog(request.approvalId);
    return;
  }
  const options = [
    ...(request.decisions.includes('once') ? [option('allow_once', 'Allow once')] : []),
    ...(request.decisions.includes('session') ? [option('allow_always', 'Allow for this Cosmew session')] : []),
    REJECT,
  ];
  const review = request.review;
  const details = [
    request.reason.split(' "Always" saves ', 1)[0],
    review?.target && `Target: ${review.target}`,
    request.commandSandbox && `Command sandbox: ${request.commandSandbox}`,
    review?.outsideWorkspace && 'Target is outside the working directories.',
    review?.cwd && `Working directory: ${review.cwd}`,
    review?.arguments && `Arguments: ${review.arguments}`,
    review?.justification && `Justification: ${review.justification}`,
    request.subagent && `Subagent: ${request.subagent.agentType} (${request.subagent.description})`,
    request.diffPreview,
  ]
    .filter(Boolean)
    .join('\n\n');
  const toolCall = {
    toolCallId: crypto.randomUUID(),
    title: `${request.commandSandbox === 'escape' ? 'NO SANDBOX · ' : ''}${request.action} → ${request.target}`,
    status: 'pending',
    kind: Object.hasOwn(PERMISSION_KIND, request.capability)
      ? PERMISSION_KIND[request.capability as keyof typeof PERMISSION_KIND]
      : 'other',
    content: [textContent(details)],
  };
  runtime.send(id, {sessionUpdate: 'tool_call', ...toolCall});
  let allowed = false;
  try {
    const answer = await selectedOption(runtime, id, toolCall, options, signal);
    const decision: PermissionResolutionScope =
      answer === 'allow_once' ? 'once' : answer === 'allow_always' ? 'session' : 'deny';
    client.resolvePermission(request.approvalId, request.scopeHash, signal.aborted ? 'deny' : decision);
    allowed = !signal.aborted && decision !== 'deny';
  } catch {
    // Expired, rejected or revoked requests cannot authorize a tool.
    try {
      client.dismissPermissionDialog(request.approvalId);
    } catch {}
  } finally {
    runtime.send(id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: toolCall.toolCallId,
      status: allowed ? 'completed' : 'failed',
    });
  }
}

async function userQuestion(
  runtime: AcpRuntime,
  session: AcpSession,
  request: PendingQuestion,
  turnSignal?: AbortSignal,
) {
  const {client, id} = session;
  if (!runtime.capabilities.questions) {
    try {
      client.dismissQuestion(request.questionId);
    } catch {}
    return;
  }
  const signal = interactionSignal(runtime, session, DEFAULT_INTERACTION_TIMEOUT_MS, turnSignal);
  if (signal.aborted) {
    try {
      client.dismissQuestion(request.questionId);
    } catch {}
    return;
  }
  try {
    const result = await runtime.rpc.request(
      'session/request_user_input',
      {sessionId: id, questionId: request.questionId, questions: request.questions},
      signal,
    );
    if (signal.aborted) {
      client.dismissQuestion(request.questionId);
      return;
    }
    const answers = normalizeUserAnswers(result, request);
    if (answers) client.answerQuestion(request.questionId, answers);
    else client.dismissQuestion(request.questionId);
  } catch {
    try {
      client.dismissQuestion(request.questionId);
    } catch {}
  }
}

async function planApproval(
  runtime: AcpRuntime,
  session: AcpSession,
  proposal: PlanProposal,
  turnSignal?: AbortSignal,
) {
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
        options: [
          {id: 'manual', label: 'Approve (manual permission checks)'},
          {id: 'acceptEdits', label: 'Approve (accept edits in workspace)'},
          {id: 'feedback', label: 'Request changes with feedback'},
          {id: 'cancel', label: 'Cancel plan'},
        ],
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

export function attachObservers(runtime: AcpRuntime, opened: AcpSession): void {
  const {client} = opened;
  const seenPlans = new Set<string>();
  const trackTask = (task: Promise<void>) => {
    const turn = opened.turn;
    const tracked = task.finally(() => {
      runtime.permissionTasks.delete(tracked);
      turn?.approvals.delete(tracked);
    });
    runtime.permissionTasks.add(tracked);
    turn?.approvals.add(tracked);
  };
  opened.stopObserving = client.onInteractionEvent(event => {
    const turn = opened.turn;
    if (event.type === 'permission.requested') {
      turn?.updates.flush();
      trackTask(
        toolPermission(runtime, opened, event.request, turn?.controller.signal).catch(() => {
          try {
            client.dismissPermissionDialog(event.request.approvalId);
          } catch {}
        }),
      );
    } else if (event.type === 'question.asked') {
      turn?.updates.flush();
      trackTask(
        userQuestion(runtime, opened, event.request, turn?.controller.signal).catch(() => {
          try {
            client.dismissQuestion(event.request.questionId);
          } catch {}
        }),
      );
    }
  });
  opened.stopPlanObserving = client.onPlanProposed(proposal => {
    if (proposal.status !== 'proposed') return;
    const key = `${proposal.id}:${proposal.revision ?? 1}`;
    if (seenPlans.has(key)) return;
    seenPlans.add(key);
    const turn = opened.turn;
    turn?.updates.flush();
    trackTask(
      planApproval(runtime, opened, proposal, turn?.controller.signal).catch(() => {
        try {
          if (client.pendingPlanApproval()?.id === proposal.id) {
            client.resolvePlanApproval({feedback: 'Plan review could not be completed.'});
          }
        } catch {}
      }),
    );
  });
}

export function startWorkspaceConsent(runtime: AcpRuntime, opened: AcpSession): Promise<void> {
  const controller = new AbortController();
  opened.consentController = controller;
  const consentSignal = AbortSignal.any([
    controller.signal,
    runtime.rpc.signal,
    AbortSignal.timeout(DEFAULT_PERMISSION_TIMEOUT_MS),
  ]);
  const task = workspaceConsent(runtime, opened, consentSignal).finally(() => {
    if (opened.consent === task) opened.consent = undefined;
    if (opened.consentController === controller) opened.consentController = undefined;
  });
  opened.consent = task;
  return task;
}
