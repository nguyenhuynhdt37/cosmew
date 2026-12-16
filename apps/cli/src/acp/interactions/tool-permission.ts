import type {PermissionPromptRequest, PermissionResolutionScope} from '@cosmew/contracts';
import {object} from '../transport/errors';
import {DEFAULT_PERMISSION_TIMEOUT_MS, MAX_TIMEOUT_MS, type AcpRuntime, type AcpSession} from '../types';
import {textContent} from '../update-helpers';

export type PermissionOption = {
  optionId: string;
  kind: 'allow_once' | 'allow_always' | 'reject_once';
  name: string;
};

export const permissionOption = (
  kind: 'allow_once' | 'allow_always' | 'reject_once',
  name: string,
  optionId: string = kind,
): PermissionOption => ({optionId, kind, name});

export const REJECT_OPTION = permissionOption('reject_once', 'Deny');

const PERMISSION_KIND = {
  'fs.read': 'read',
  'fs.write': 'edit',
  'agent.state.write': 'edit',
  'process.execute': 'execute',
  'network.connect': 'fetch',
  'network.search': 'fetch',
  'settings.read': 'read',
} as const;

export function interactionSignal(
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

export async function selectedOption(
  runtime: AcpRuntime,
  sessionId: string,
  toolCall: {toolCallId: string} & Record<string, unknown>,
  options: PermissionOption[],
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

function buildPermissionDetails(request: PermissionPromptRequest): string {
  const review = request.review;
  return [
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
}

function buildPermissionToolCall(request: PermissionPromptRequest) {
  return {
    toolCallId: crypto.randomUUID(),
    title: `${request.commandSandbox === 'escape' ? 'NO SANDBOX · ' : ''}${request.action} → ${request.target}`,
    status: 'pending',
    kind: Object.hasOwn(PERMISSION_KIND, request.capability)
      ? PERMISSION_KIND[request.capability as keyof typeof PERMISSION_KIND]
      : 'other',
    content: [textContent(buildPermissionDetails(request))],
  };
}

export async function requestToolPermission(
  runtime: AcpRuntime,
  session: AcpSession,
  request: PermissionPromptRequest,
  turnSignal?: AbortSignal,
): Promise<void> {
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
    ...(request.decisions.includes('once') ? [permissionOption('allow_once', 'Allow once')] : []),
    ...(request.decisions.includes('session')
      ? [permissionOption('allow_always', 'Allow for this Cosmew session')]
      : []),
    REJECT_OPTION,
  ];
  const toolCall = buildPermissionToolCall(request);
  runtime.send(id, {sessionUpdate: 'tool_call', ...toolCall});
  let allowed = false;
  try {
    const answer = await selectedOption(runtime, id, toolCall, options, signal);
    const decision: PermissionResolutionScope =
      answer === 'allow_once' ? 'once' : answer === 'allow_always' ? 'session' : 'deny';
    client.resolvePermission(request.approvalId, request.scopeHash, signal.aborted ? 'deny' : decision);
    allowed = !signal.aborted && decision !== 'deny';
  } catch {
    // Các yêu cầu đã hết hạn, bị từ chối hoặc đã thu hồi không thể cấp quyền cho tool.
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
