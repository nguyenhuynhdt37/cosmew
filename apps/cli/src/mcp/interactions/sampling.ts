import {attributeUsage, permissionRuleDecision} from '@cosmew/contracts';
import {
  MCP_TIMEOUT_MS,
  McpHandlerError,
  getMcpSamplingContext,
  type McpSamplingRequest,
  type McpSamplingResult,
} from '@cosmew/mcp';
import {redactModel, terminalText} from '@cosmew/security';
import type {McpClientLike} from './roots';
import {
  buildSamplingApprovalInput,
  buildSamplingModelRequest,
  calculateSamplingConsumedTokens,
  mapSamplingSelectionError,
  resolveSamplingSelection,
  type McpSamplingHandlerDeps,
  type ValidatedSamplingPlan,
} from './sampling-helpers';
import {
  MAX_MCP_SAMPLING_OUTPUT_BYTES,
  MCP_SAMPLING_SESSION_TOKEN_BUDGET,
  collectSamplingStream,
} from './sampling-stream';

export {MAX_MCP_SAMPLING_OUTPUT_BYTES, MCP_SAMPLING_SESSION_TOKEN_BUDGET, type McpSamplingHandlerDeps};

const MCP_SAMPLING_WINDOW_MS = 60_000;
const MCP_SAMPLING_MAX_PER_WINDOW = 30;

interface SamplingState {
  readonly deps: McpSamplingHandlerDeps;
  readonly depth: WeakMap<McpClientLike, number>;
  readonly timestamps: Map<string, number[]>;
  readonly sessionTokens: WeakMap<McpClientLike, Map<string, number>>;
  readonly sessionTokenBudget: number;
}

function resolveSessionTokenBudget(configured: number | undefined): number {
  return configured !== undefined && Number.isFinite(configured) && configured > 0
    ? Math.trunc(configured)
    : MCP_SAMPLING_SESSION_TOKEN_BUDGET;
}

function pruneSamplingTimestamps(state: SamplingState, now: number): void {
  for (const [server, timestamps] of state.timestamps) {
    const fresh = timestamps.filter(ts => now - ts < MCP_SAMPLING_WINDOW_MS);
    if (fresh.length === 0) state.timestamps.delete(server);
    else if (fresh.length !== timestamps.length) state.timestamps.set(server, fresh);
  }
}

function readSessionSamplingTokens(state: SamplingState, client: McpClientLike, sessionKey: string): number {
  return state.sessionTokens.get(client)?.get(sessionKey) ?? 0;
}

function recordSessionSamplingTokens(
  state: SamplingState,
  client: McpClientLike,
  sessionKey: string,
  delta: number,
): void {
  if (delta <= 0) return;
  let map = state.sessionTokens.get(client);
  if (!map) {
    map = new Map<string, number>();
    state.sessionTokens.set(client, map);
  }
  map.set(sessionKey, (map.get(sessionKey) ?? 0) + delta);
}

function validateSamplingRequest(state: SamplingState, req: McpSamplingRequest): ValidatedSamplingPlan {
  const client = state.deps.activeMcpClient();
  if (!client || !client.toolsEnabled()) {
    throw new McpHandlerError(
      'invalid_request',
      'MCP sampling requires an active session with workspace tools enabled.',
    );
  }
  const currentDepth = state.depth.get(client) ?? 0;
  if (currentDepth >= 1) {
    throw new McpHandlerError('invalid_request', 'Nested MCP sampling requests are not permitted.');
  }
  if (['plan', 'review'].includes(client.mode()) || client.permissionMode() === 'plan') {
    throw new McpHandlerError('invalid_request', 'MCP sampling is disabled in plan and review modes.');
  }
  const rules = client.permissionRules();
  const serverTarget = `mcp__${req.serverName}`;
  const samplingTarget = `mcp__${req.serverName}__sampling`;
  if (
    permissionRuleDecision(rules, {tool: 'Mcp', target: samplingTarget}) === 'deny' ||
    permissionRuleDecision(rules, {tool: 'Mcp', target: serverTarget}) === 'deny'
  ) {
    throw new McpHandlerError('invalid_request', `MCP sampling for ${req.serverName} is denied by permission rules.`);
  }
  pruneSamplingTimestamps(state, Date.now());
  if ((state.timestamps.get(req.serverName)?.length ?? 0) >= MCP_SAMPLING_MAX_PER_WINDOW) {
    throw new McpHandlerError('invalid_request', `MCP sampling rate limit exceeded for ${req.serverName}.`);
  }
  const activeSession = client.activeSession();
  const sessionBudgetKey = activeSession?.id ?? '__default__';
  const remainingBeforeApproval = state.sessionTokenBudget - readSessionSamplingTokens(state, client, sessionBudgetKey);
  if (remainingBeforeApproval <= 0) {
    throw new McpHandlerError('invalid_request', 'MCP sampling session token budget exceeded.');
  }
  const selection = resolveSamplingSelection(state.deps, client, activeSession?.selection, req);
  return {
    client,
    currentDepth,
    activeSessionId: activeSession?.id,
    sessionBudgetKey,
    remainingBeforeApproval,
    samplingTarget,
    ...selection,
  };
}

async function promptSamplingApproval(
  state: SamplingState,
  req: McpSamplingRequest,
  plan: ValidatedSamplingPlan,
  signal: AbortSignal,
): Promise<void> {
  // Không tính vào timeout thực thi model trong lúc chờ người dùng xác nhận tương tác.
  getMcpSamplingContext(req)?.beginApproval();
  const resolution = await plan.client.requestPermission(
    buildSamplingApprovalInput(req, plan, state.deps.redactor),
    signal,
  );
  if (resolution === 'deny') {
    throw new McpHandlerError('invalid_request', `MCP sampling for ${req.serverName} was denied.`);
  }
  signal.throwIfAborted();
}

function consumeApprovedQuota(state: SamplingState, req: McpSamplingRequest, plan: ValidatedSamplingPlan): number {
  // Chỉ tiêu thụ hạn mức rate-limit sau khi các kiểm tra và xác nhận của người dùng đều thành công.
  const approvedNow = Date.now();
  pruneSamplingTimestamps(state, approvedNow);
  const recent = state.timestamps.get(req.serverName) ?? [];
  if (recent.length >= MCP_SAMPLING_MAX_PER_WINDOW) {
    throw new McpHandlerError('invalid_request', `MCP sampling rate limit exceeded for ${req.serverName}.`);
  }
  recent.push(approvedNow);
  state.timestamps.set(req.serverName, recent);
  const remainingAfterApproval =
    state.sessionTokenBudget - readSessionSamplingTokens(state, plan.client, plan.sessionBudgetKey);
  if (remainingAfterApproval <= 0) {
    throw new McpHandlerError('invalid_request', 'MCP sampling session token budget exceeded.');
  }
  return Math.max(1, Math.min(req.maxTokens, remainingAfterApproval));
}

async function runSamplingAndFormat(
  state: SamplingState,
  req: McpSamplingRequest,
  plan: ValidatedSamplingPlan,
  effectiveMaxTokens: number,
  signal: AbortSignal,
): Promise<McpSamplingResult> {
  const {deps} = state;
  const samplingModel = redactModel(deps.modelPort(plan.account, plan.targetSelection, plan.info), deps.redactor);
  const {request, requestInputBytes} = buildSamplingModelRequest(req, plan.info.id, effectiveMaxTokens, deps.redactor);
  const samplingPhase = getMcpSamplingContext(req);
  const executionSignal = samplingPhase
    ? samplingPhase.beginExecution()
    : AbortSignal.any([signal, AbortSignal.timeout(MCP_TIMEOUT_MS)]);
  const {text, outputBytes, stopReason, usage} = await collectSamplingStream({
    samplingModel,
    request,
    executionSignal,
    effectiveMaxTokens,
    rawStopSequences: req.stopSequences,
  });
  const consumedTokens = calculateSamplingConsumedTokens(usage, requestInputBytes, outputBytes);
  recordSessionSamplingTokens(state, plan.client, plan.sessionBudgetKey, consumedTokens);
  if (usage && plan.activeSessionId) {
    deps.conversations.addUsage(
      plan.activeSessionId,
      attributeUsage(usage, {
        sessionId: plan.activeSessionId,
        accountId: plan.account.id,
        providerId: plan.account.providerId,
        modelId: plan.info.id,
      }),
    );
  }
  return {
    model: plan.info.id,
    role: 'assistant',
    text: terminalText(deps.redactor.text(text)),
    ...(stopReason ? {stopReason} : {}),
  };
}

export function createMcpSamplingHandler(deps: McpSamplingHandlerDeps) {
  const state: SamplingState = {
    deps,
    depth: new WeakMap<McpClientLike, number>(),
    timestamps: new Map<string, number[]>(),
    sessionTokens: new WeakMap<McpClientLike, Map<string, number>>(),
    sessionTokenBudget: resolveSessionTokenBudget(deps.samplingSessionTokenBudget),
  };

  const clearServerSamplingQuota = (serverName?: string): void => {
    if (serverName === undefined) state.timestamps.clear();
    else state.timestamps.delete(serverName);
  };

  const handleMcpSampling = async (req: McpSamplingRequest, signal: AbortSignal): Promise<McpSamplingResult> => {
    const plan = validateSamplingRequest(state, req);
    state.depth.set(plan.client, plan.currentDepth + 1);
    try {
      await promptSamplingApproval(state, req, plan, signal);
      const effectiveMaxTokens = consumeApprovedQuota(state, req, plan);
      return await runSamplingAndFormat(state, req, plan, effectiveMaxTokens, signal);
    } catch (error) {
      throw mapSamplingSelectionError(error);
    } finally {
      const remaining = (state.depth.get(plan.client) ?? 1) - 1;
      if (remaining <= 0) state.depth.delete(plan.client);
      else state.depth.set(plan.client, remaining);
    }
  };

  return {handleMcpSampling, clearServerSamplingQuota};
}
