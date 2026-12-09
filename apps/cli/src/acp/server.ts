import {realpathSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import type {Readable, Writable} from 'node:stream';
import {
  CONTEXT_COMPACTION_FRACTION,
  FutrynError,
  effectiveAutoCompactThreshold,
  type PendingQuestion,
  type PermissionPromptRequest,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type PlanProposal,
  type UserAnswers,
  type WorkspaceDiffBase,
} from '@cosmew/contracts';
import {isSlashCommandInput, parseSlashCommand, SLASH_COMMANDS, type FutrynClient} from '@cosmew/sdk';
import {version} from '../../package.json';
import {verifyHeadlessSelection, waitForHeadlessMetadata} from '../bootstrap/headless';
import {runWithMcpClient} from '../bootstrap/mcp-interactions';
import type {Application} from '../bootstrap/startup';
import {promptContent} from './prompt';
import {AcpConnection, invalidParams, object, RpcError} from './rpc';
import {chunks, planUpdate, textBlock, textContent, TurnUpdates} from './updates';

const MODES = [
  {id: 'default', name: 'Default', description: 'Ask before file edits and commands when required by policy'},
  {id: 'acceptEdits', name: 'Accept edits', description: 'Allow ordinary edits in trusted working directories'},
  {id: 'plan', name: 'Plan', description: 'Read-only mode for investigation and planning'},
] as const;
const METHODS = new Set([
  'authenticate',
  'session/new',
  'session/load',
  'session/list',
  'session/prompt',
  'session/set_mode',
  'session/set_model',
  'session/set_config_option',
  'session/cancel',
]);
const ACP_COMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = {
  '/help': 'Show commands available in this editor session',
  '/status': 'Show workspace, model, permission mode, sandbox, and session status',
  '/model': 'Show the active model and provider for this session (read-only)',
  '/diff': 'Show current workspace diff (optional: uncommitted, session, branch)',
  '/usage': 'Show session token usage and estimated cost (read-only)',
  '/context': 'Show context window usage and auto-compaction threshold (read-only)',
};
const ACP_COMMAND_ORDER = ['/help', '/status', '/model', '/diff', '/usage', '/context', '/compact'] as const;
const ACP_COMMAND_SET = new Set<string>(ACP_COMMAND_ORDER);
const DIFF_BASES = new Set<WorkspaceDiffBase>(['uncommitted', 'session', 'branch']);
const AVAILABLE_COMMANDS = ACP_COMMAND_ORDER.flatMap(name => {
  const command = SLASH_COMMANDS.find(entry => entry.command === name);
  if (!command) return [];
  return [
    {
      name: command.command.slice(1),
      description: ACP_COMMAND_DESCRIPTIONS[command.command] ?? command.description,
      ...(command.command === '/compact'
        ? {input: {hint: 'What to preserve'}}
        : command.command === '/diff'
          ? {input: {hint: 'uncommitted | session | branch'}}
          : {}),
    },
  ];
});
const MAX_ACP_DIFF_CHARS = 32 * 1024;
const MAX_LIST_SESSIONS = 100;
const DEFAULT_PERMISSION_TIMEOUT_MS = 120_000;
const DEFAULT_INTERACTION_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

type Turn = {
  controller: AbortController;
  updates: TurnUpdates;
  approvals: Set<Promise<void>>;
};

type Session = {
  id: string;
  client: FutrynClient;
  consent?: Promise<void>;
  consentController?: AbortController;
  permissions: AbortController;
  stopObserving?: () => void;
  stopPlanObserving?: () => void;
  turn?: Turn;
};

const MAX_ACP_SESSIONS = 64;
const option = (kind: 'allow_once' | 'allow_always' | 'reject_once', name: string, optionId: string = kind) => ({
  optionId,
  kind,
  name,
});
const REJECT = option('reject_once', 'Deny');
const unknownSession = () => new RpcError(-32002, 'Unknown ACP session');

function workspacePath(cwd: unknown): string {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096) throw invalidParams('cwd must be absolute');
  try {
    const path = realpathSync.native(cwd);
    if (path.length <= 4096 && statSync(path).isDirectory()) return path;
  } catch {
    // Report a fixed diagnostic without echoing the supplied path.
  }
  throw invalidParams('cwd must be an existing directory');
}

function launchMode(client: FutrynClient) {
  if (client.permissionMode() === 'bypassPermissions') client.setPermissionMode('default');
}

function stopReason(error: unknown) {
  if (!(error instanceof FutrynError)) return;
  switch (error.code) {
    case 'OUTPUT_LIMIT':
    case 'CONTEXT_LIMIT':
      return 'max_tokens';
    case 'BUDGET':
    case 'STALLED':
      return 'max_turn_requests';
    case 'CANCELLED':
      return 'cancelled';
  }
}

function completedReason(finishReason: string, budgetStop: string | undefined) {
  if (
    ['length', 'max_tokens', 'max_output_tokens'].includes(finishReason) ||
    budgetStop === 'budget_tokens' ||
    budgetStop === 'context_window'
  )
    return 'max_tokens';
  if (
    budgetStop &&
    ['budget_steps', 'budget_tool_calls', 'budget_time', 'budget_cost', 'safety_limit'].includes(budgetStop)
  )
    return 'max_turn_requests';
  if (['content_filter', 'refusal', 'safety', 'blocked'].includes(finishReason)) return 'refusal';
  return 'end_turn';
}

function formatNumber(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : 'n/a';
}

function formatUsd(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'n/a';
  if (value === 0) return '$0.00';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    return undefined;
  }
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>(resolve => {
        onAbort = () => {
          void promise.catch(() => {});
          resolve(undefined);
        };
        signal.addEventListener('abort', onAbort, {once: true});
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function formatAcpHelp(): string {
  return [
    ...AVAILABLE_COMMANDS.map(entry => `/${entry.name} — ${entry.description}`),
    '/trust — Request workspace tool access if this session is chat-only',
  ].join('\n');
}

function formatAcpStatus(session: Session): string {
  const status = session.client.status();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const provider = status.activeProvider?.name ?? status.activeProvider?.id ?? 'none';
  const sandboxState = status.sandbox.enabled
    ? status.sandbox.autoAllowBashIfSandboxed
      ? 'enabled (auto-allow sandboxed Bash)'
      : 'enabled'
    : 'disabled';
  return [
    `Session: ${session.id}${status.sessionTitle ? ` (${status.sessionTitle})` : ''}`,
    `Workspace: ${status.workspace}`,
    `Model: ${modelId} (${provider})`,
    `Permission mode: ${status.permissionMode}`,
    `Tools: ${session.client.toolsEnabled() ? 'enabled' : 'chat-only'}`,
    `Sandbox: ${sandboxState}`,
  ].join('\n');
}

function formatAcpModel(client: FutrynClient, args: string): string {
  const status = client.status();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const providerId = status.activeProvider?.id ?? 'none';
  const providerName = status.activeProvider?.name ?? providerId;
  const lines = [
    `Model: ${modelId}`,
    `Provider: ${providerName}${providerName !== providerId ? ` (${providerId})` : ''}`,
  ];
  if (status.activeAccount?.alias) lines.push(`Account: ${status.activeAccount.alias}`);
  if (status.activeModel?.contextLimit) {
    lines.push(`Context limit: ${status.activeModel.contextLimit.toLocaleString('en-US')} tokens`);
  }
  if (status.activeModel?.outputLimit) {
    lines.push(`Output limit: ${status.activeModel.outputLimit.toLocaleString('en-US')} tokens`);
  }
  if (status.reasoningEffort) lines.push(`Reasoning effort: ${status.reasoningEffort}`);
  if (status.fastModeSupported) lines.push(`Fast mode: ${status.fastMode ? 'on' : 'off'}`);
  if (args.trim()) {
    lines.push('Note: /model is read-only in ACP. Switch models via session/set_model or the Cosmew TUI/CLI.');
  }
  return lines.join('\n');
}

function formatAcpUsage(client: FutrynClient): string {
  const status = client.status();
  const usage = client.usage();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const lines = [
    `Session usage (${modelId}):`,
    `Turns: ${usage.turns} (${usage.reportedTurns} with token telemetry)`,
    `Input tokens: ${formatNumber(usage.inputTokens)}`,
    `Output tokens: ${formatNumber(usage.outputTokens)}`,
  ];
  if (usage.totalTokens !== null) {
    lines.push(`Total tokens: ${formatNumber(usage.totalTokens)}`);
  }
  lines.push(`Cache read tokens: ${formatNumber(usage.cacheReadTokens)}`);
  lines.push(`Cache write tokens: ${formatNumber(usage.cacheWriteTokens)}`);
  const costLabel =
    usage.costUSD !== null ? `${formatUsd(usage.costUSD)}${usage.estimatedCost ? ' (estimated)' : ''}` : 'n/a';
  lines.push(`Estimated cost: ${costLabel}`);
  if (usage.premiumRequests !== null && usage.premiumRequests > 0) {
    lines.push(`Premium requests: ${formatNumber(usage.premiumRequests)}`);
  }
  return lines.join('\n');
}

function formatAcpContext(client: FutrynClient): string {
  const status = client.status();
  const ctx = client.context();
  const modelId = status.activeModel?.id ?? status.selection?.modelId ?? 'none';
  const limit = ctx.limitTokens;
  const usedTokens =
    ctx.measuredCurrentHistory && ctx.lastMeasured?.usedTokens != null
      ? ctx.lastMeasured.usedTokens
      : ctx.estimateTokens;
  const usedKind =
    ctx.measuredCurrentHistory && ctx.lastMeasured?.usedTokens != null
      ? `measured (${ctx.lastMeasured.source})`
      : `estimated (${ctx.estimateSource})`;
  const usedPct = limit && limit > 0 ? `${Math.round((usedTokens / limit) * 1000) / 10}%` : 'n/a';
  const usableWindow = limit != null ? Math.max(0, limit - ctx.outputReserve) : null;
  const compactThreshold =
    usableWindow != null && usableWindow > 0 ? effectiveAutoCompactThreshold(usableWindow) : null;
  const thresholdPct =
    usableWindow && compactThreshold != null
      ? Math.round((compactThreshold / usableWindow) * 100)
      : Math.round(CONTEXT_COMPACTION_FRACTION * 100);
  const lines = [
    `Context window (${modelId}):`,
    `Usage: ${formatNumber(usedTokens)} / ${formatNumber(limit)} tokens (${usedPct}, ${usedKind})`,
    `Messages: ${ctx.messages}`,
    `Output reserve: ${formatNumber(ctx.outputReserve)} tokens${ctx.outputLimit != null ? ` (model output limit: ${formatNumber(ctx.outputLimit)})` : ''}`,
    `Auto-compaction: ${ctx.autoCompact ? 'enabled' : 'disabled'} — threshold: ${
      compactThreshold != null
        ? `${formatNumber(compactThreshold)} tokens (${thresholdPct}% of usable window)`
        : `${thresholdPct}% of usable window`
    }`,
  ];
  if (ctx.projectInstructionBytes > 0) {
    lines.push(`Project instructions: ${formatNumber(ctx.projectInstructionBytes)} bytes`);
  }
  return lines.join('\n');
}

async function formatAcpDiff(
  client: FutrynClient,
  redact: (text: string) => string,
  base?: WorkspaceDiffBase,
  signal?: AbortSignal,
): Promise<string> {
  if (!client.toolsEnabled()) {
    return 'Workspace diff is unavailable in chat-only mode (workspace access not granted). Run /trust to request workspace access.';
  }
  if (signal?.aborted) return '';
  let report = await raceWithAbort(client.refreshWorkspaceDiff({base: base ?? 'uncommitted'}), signal);
  if (signal?.aborted || !report) return '';
  if (!base && (report.state === 'not-repository' || report.state === 'git-unavailable')) {
    const sessionReport = await raceWithAbort(client.refreshWorkspaceDiff({base: 'session'}), signal);
    if (signal?.aborted) return '';
    if (sessionReport?.state === 'ready') report = sessionReport;
  }
  if (report.state !== 'ready') {
    return redact(report.message ?? 'Workspace diff is unavailable.');
  }
  if (!report.files.length) return 'No workspace changes.';

  const header = `Workspace diff (${report.base ?? base ?? 'uncommitted'}${report.branch ? ` · ${report.branch}` : ''}): ${report.files.length} file(s), +${report.totalAdditions} / -${report.totalDeletions}`;
  const out: string[] = [header];
  let chars = header.length;
  let budgetExhausted = false;
  const reportTruncated = Boolean(report.truncated) || report.files.some(file => Boolean(file.truncated));

  const append = (line: string): boolean => {
    if (chars + line.length + 1 > MAX_ACP_DIFF_CHARS) {
      budgetExhausted = true;
      return false;
    }
    out.push(line);
    chars += line.length + 1;
    return true;
  };

  for (const file of report.files) {
    if (!append('')) break;
    const oldHeader =
      file.status === 'added' || file.status === 'untracked' ? '--- /dev/null' : `--- a/${file.oldPath ?? file.path}`;
    const newHeader = file.status === 'deleted' ? '+++ /dev/null' : `+++ b/${file.path}`;
    if (!append(oldHeader)) break;
    if (!append(newHeader)) break;
    if (file.binary) {
      if (!append('Binary file changed')) break;
      continue;
    }
    for (const line of file.lines) {
      const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'context' ? ' ' : '';
      if (!append(`${prefix}${line.content}`)) break;
    }
    if (budgetExhausted) break;
  }

  if (reportTruncated || budgetExhausted) out.push('[Diff truncated]');
  return redact(out.join('\n'));
}

function modelChoices(client: FutrynClient) {
  const status = client.status();
  const cached = client.cachedModels(status.activeAccount?.id);
  const currentId = status.activeModel?.id ?? status.selection?.modelId;
  const seen = new Set<string>();
  const choices: {value: string; name: string; description?: string}[] = [];
  for (const model of cached) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    choices.push({
      value: model.id,
      name: model.name || model.id,
      ...(model.contextLimit ? {description: `${model.contextLimit.toLocaleString('en-US')} ctx`} : {}),
    });
  }
  if (currentId && !seen.has(currentId)) {
    choices.unshift({value: currentId, name: currentId});
  }
  return choices;
}

function configOptions(client: FutrynClient) {
  const status = client.status();
  const currentModelId = status.activeModel?.id ?? status.selection?.modelId ?? '';
  const options: Record<string, unknown>[] = [
    {
      id: 'mode',
      name: 'Permission Mode',
      category: 'mode',
      type: 'select',
      currentValue: status.permissionMode,
      options: MODES.map(mode => ({value: mode.id, name: mode.name, description: mode.description})),
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: currentModelId,
      options: modelChoices(client),
    },
  ];
  const efforts = status.activeModel?.reasoningEfforts;
  if (efforts?.length && status.activeModel?.capabilities.reasoning !== 'unsupported') {
    options.push({
      id: 'reasoning_effort',
      name: 'Reasoning Effort',
      category: 'thought_level',
      type: 'select',
      currentValue: status.reasoningEffort ?? 'default',
      options: [
        {value: 'default', name: 'Default', description: 'Use model default reasoning effort'},
        ...efforts.map(level => ({value: level, name: level})),
      ],
    });
  }
  return options;
}

function normalizeUserAnswers(raw: unknown, request: PendingQuestion): UserAnswers | undefined {
  const root = object(raw);
  if (!root) return undefined;
  if (root.outcome === 'dismissed' || root.outcome === 'cancelled') return undefined;
  const map = object(root.answers) ?? root;
  const normalized: UserAnswers = {};
  for (const question of request.questions) {
    const entry = map[question.id];
    let values: string[] | undefined;
    if (typeof entry === 'string') values = [entry];
    else if (Array.isArray(entry)) values = entry.map(item => String(item));
    else {
      const obj = object(entry);
      if (Array.isArray(obj?.answers)) values = obj.answers.map(item => String(item));
    }
    const clean = values?.map(v => v.trim()).filter(Boolean);
    if (!clean?.length || (!question.multiple && clean.length > 1)) return undefined;
    normalized[question.id] = {answers: clean};
  }
  return normalized;
}

function parsePlanApprovalResponse(raw: unknown): PlanApprovalResolution | 'cancel' {
  const res = object(raw);
  if (!res || res.outcome === 'cancelled' || res.decision === 'cancel' || res.mode === 'cancel') return 'cancel';
  const rawMode =
    typeof res.mode === 'string'
      ? res.mode
      : typeof res.decision === 'string'
        ? res.decision
        : res.outcome === 'approved'
          ? 'manual'
          : undefined;
  const feedback = typeof res.feedback === 'string' && res.feedback.trim() ? res.feedback.trim() : undefined;
  if (rawMode === 'manual' || rawMode === 'acceptEdits') {
    return feedback ? {mode: rawMode, feedback} : rawMode;
  }
  if (rawMode === undefined && feedback) return {feedback};
  if (rawMode === 'feedback' && feedback) return {feedback};
  return 'cancel';
}

function mapSdkConfigError(error: unknown, fallbackMessage: string): RpcError {
  if (error instanceof RpcError) return error;
  if (error instanceof FutrynError) {
    switch (error.code) {
      case 'NOT_FOUND':
      case 'INVALID_INPUT':
      case 'UNSUPPORTED':
      case 'POLICY':
        return invalidParams(error.message || fallbackMessage);
      case 'AUTH':
        return new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
      default:
        return new RpcError(-32603, new FutrynError(error.code).message);
    }
  }
  return invalidParams(fallbackMessage);
}

export function serveAcp(
  app: Application,
  input: Readable,
  output: Writable,
  signal?: AbortSignal,
  options?: {maxSessions?: number},
): Promise<void> {
  const maxSessions = Math.max(1, options?.maxSessions ?? MAX_ACP_SESSIONS);
  const rpc = new AcpConnection(input, output, value => app.redactor.text(value));
  const sessions = new Map<string, Session>();
  const loading = new Set<string>();
  const permissionTasks = new Set<Promise<void>>();
  let initialized = false;
  let clientNotices = false;
  let clientQuestions = false;
  let clientPlanApproval = false;

  const touchSession = (session: Session) => {
    if (!sessions.has(session.id)) return;
    sessions.delete(session.id);
    sessions.set(session.id, session);
  };

  const disposeSession = (session: Session) => {
    session.stopObserving?.();
    session.stopObserving = undefined;
    session.stopPlanObserving?.();
    session.stopPlanObserving = undefined;
    session.consentController?.abort();
    session.permissions.abort();
    session.client.setUserInputAvailable(false);
    session.client.setToolsEnabled(false);
    session.client.revokeToolGrants();
    session.client.clearSessionView();
    sessions.delete(session.id);
  };

  const evictIdleSessions = (limit: number, excludeId?: string) => {
    if (sessions.size <= limit) return;
    for (const [candidateId, candidate] of [...sessions.entries()]) {
      if (sessions.size <= limit) break;
      if (candidateId === excludeId) continue;
      if (candidate.turn || candidate.consent || loading.has(candidateId)) continue;
      disposeSession(candidate);
    }
  };

  const send = (sessionId: string, update: object) => rpc.notify('session/update', {sessionId, update});
  const notice = (sessionId: string, title: string, description: string) => {
    if (clientNotices) send(sessionId, {sessionUpdate: 'notice', title, description, severity: 'warning'});
    else send(sessionId, {sessionUpdate: 'agent_message_chunk', content: textBlock(title + '\n\n' + description)});
  };
  const modeState = (client: FutrynClient) => ({currentModeId: client.permissionMode(), availableModes: MODES});

  async function selectedOption(
    sessionId: string,
    toolCall: {toolCallId: string} & Record<string, unknown>,
    options: ReturnType<typeof option>[],
    signal: AbortSignal,
    aliases?: Readonly<Record<string, string>>,
  ): Promise<string | undefined> {
    const result = await rpc.request('session/request_permission', {sessionId, toolCall, options}, signal);
    const outcome = object(object(result)?.outcome);
    if (signal.aborted || outcome?.outcome !== 'selected' || typeof outcome.optionId !== 'string') return;
    const direct = options.find(opt => opt.optionId === outcome.optionId)?.optionId;
    if (direct) return direct;
    const aliased = aliases && Object.hasOwn(aliases, outcome.optionId) ? aliases[outcome.optionId] : undefined;
    return aliased && options.some(opt => opt.optionId === aliased) ? aliased : undefined;
  }

  async function workspaceConsent(session: Session, signal: AbortSignal): Promise<void> {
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
    send(id, {sessionUpdate: 'tool_call', ...toolCall});
    const answer = await selectedOption(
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
    if (answer === 'allow_session' && !signal.aborted) {
      try {
        if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
        client.setToolsEnabled(true);
        allowed = true;
      } catch {
        notice(id, 'Workspace consent could not be saved', 'This session will continue in chat-only mode.');
      }
    } else if (answer === 'allow_always' && !signal.aborted) {
      try {
        if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
        client.trustWorkspace();
        allowed = true;
      } catch {
        notice(id, 'Workspace consent could not be saved', 'This session will continue in chat-only mode.');
      }
    }
    send(id, {
      sessionUpdate: 'tool_call_update',
      toolCallId: toolCall.toolCallId,
      status: allowed ? 'completed' : 'failed',
    });
  }

  async function toolPermission(session: Session, request: PermissionPromptRequest, turnSignal?: AbortSignal) {
    const {client, id} = session;
    const parsedExpiry = Date.parse(request.expiresAt);
    const remainingMs = Number.isFinite(parsedExpiry)
      ? Math.min(MAX_TIMEOUT_MS, Math.max(1, parsedExpiry - Date.now()))
      : DEFAULT_PERMISSION_TIMEOUT_MS;
    const expires = AbortSignal.timeout(remainingMs);
    const signal = AbortSignal.any([
      rpc.signal,
      session.permissions.signal,
      expires,
      ...(turnSignal ? [turnSignal] : []),
    ]);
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
    const kind = {
      'fs.read': 'read',
      'fs.write': 'edit',
      'agent.state.write': 'edit',
      'process.execute': 'execute',
      'network.connect': 'fetch',
      'network.search': 'fetch',
      'settings.read': 'read',
    } as const;
    const toolCall = {
      toolCallId: crypto.randomUUID(),
      title: `${request.commandSandbox === 'escape' ? 'NO SANDBOX · ' : ''}${request.action} → ${request.target}`,
      status: 'pending',
      kind: Object.hasOwn(kind, request.capability) ? kind[request.capability as keyof typeof kind] : 'other',
      content: [textContent(details)],
    };
    send(id, {sessionUpdate: 'tool_call', ...toolCall});
    let allowed = false;
    try {
      const answer = await selectedOption(id, toolCall, options, signal);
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
      send(id, {
        sessionUpdate: 'tool_call_update',
        toolCallId: toolCall.toolCallId,
        status: allowed ? 'completed' : 'failed',
      });
    }
  }

  async function userQuestion(session: Session, request: PendingQuestion, turnSignal?: AbortSignal) {
    const {client, id} = session;
    if (!clientQuestions) {
      try {
        client.dismissQuestion(request.questionId);
      } catch {}
      return;
    }
    const signal = AbortSignal.any([
      rpc.signal,
      session.permissions.signal,
      AbortSignal.timeout(DEFAULT_INTERACTION_TIMEOUT_MS),
      ...(turnSignal ? [turnSignal] : []),
    ]);
    if (signal.aborted) {
      try {
        client.dismissQuestion(request.questionId);
      } catch {}
      return;
    }
    try {
      const result = await rpc.request(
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

  async function planApproval(session: Session, proposal: PlanProposal, turnSignal?: AbortSignal) {
    const {client, id} = session;
    const rejectPending = (feedback: string) => {
      try {
        if (client.pendingPlanApproval()?.id === proposal.id) {
          client.resolvePlanApproval({feedback});
        }
      } catch {}
    };
    if (!clientPlanApproval) {
      rejectPending(
        'Interactive plan approval is not supported by this ACP client. Present the plan directly in chat.',
      );
      return;
    }
    const signal = AbortSignal.any([
      rpc.signal,
      session.permissions.signal,
      AbortSignal.timeout(DEFAULT_INTERACTION_TIMEOUT_MS),
      ...(turnSignal ? [turnSignal] : []),
    ]);
    if (signal.aborted) {
      rejectPending('Plan review was cancelled.');
      return;
    }
    try {
      const result = await rpc.request(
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
        send(id, {sessionUpdate: 'current_mode_update', currentModeId});
        send(id, {sessionUpdate: 'config_option_update', configOptions: configOptions(client)});
      }
    } catch {
      rejectPending('Plan review could not be completed.');
    }
  }

  function attachObservers(opened: Session) {
    const {client} = opened;
    const seenPlans = new Set<string>();
    const trackTask = (task: Promise<void>) => {
      const turn = opened.turn;
      const tracked = task.finally(() => {
        permissionTasks.delete(tracked);
        turn?.approvals.delete(tracked);
      });
      permissionTasks.add(tracked);
      turn?.approvals.add(tracked);
    };
    opened.stopObserving = client.onInteractionEvent(event => {
      const turn = opened.turn;
      if (event.type === 'permission.requested') {
        turn?.updates.flush();
        trackTask(
          toolPermission(opened, event.request, turn?.controller.signal).catch(() => {
            try {
              client.dismissPermissionDialog(event.request.approvalId);
            } catch {}
          }),
        );
      } else if (event.type === 'question.asked') {
        turn?.updates.flush();
        trackTask(
          userQuestion(opened, event.request, turn?.controller.signal).catch(() => {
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
        planApproval(opened, proposal, turn?.controller.signal).catch(() => {
          try {
            if (client.pendingPlanApproval()?.id === proposal.id) {
              client.resolvePlanApproval({feedback: 'Plan review could not be completed.'});
            }
          } catch {}
        }),
      );
    });
  }

  function startWorkspaceConsent(opened: Session): Promise<void> {
    const controller = new AbortController();
    opened.consentController = controller;
    const consentSignal = AbortSignal.any([
      controller.signal,
      rpc.signal,
      AbortSignal.timeout(DEFAULT_PERMISSION_TIMEOUT_MS),
    ]);
    const task = workspaceConsent(opened, consentSignal).finally(() => {
      if (opened.consent === task) opened.consent = undefined;
      if (opened.consentController === controller) opened.consentController = undefined;
    });
    opened.consent = task;
    return task;
  }

  async function open(
    params: Record<string, unknown>,
    afterReply: (callback: () => void, onReplyFailed?: () => void) => void,
    load: boolean,
    requestSignal: AbortSignal,
  ) {
    const cwd = workspacePath(params.cwd);
    const {mcpServers, additionalDirectories} = params;
    if (!Array.isArray(mcpServers)) throw invalidParams('Expected mcpServers array');
    if (
      additionalDirectories !== undefined &&
      (!Array.isArray(additionalDirectories) ||
        additionalDirectories.some(dir => typeof dir !== 'string' || !isAbsolute(dir)))
    )
      throw invalidParams('additionalDirectories must contain absolute paths');

    const existingId = load ? params.sessionId : undefined;
    if (load && (typeof existingId !== 'string' || !existingId)) throw invalidParams('Expected sessionId');
    const resumeId = typeof existingId === 'string' ? existingId : undefined;
    if (resumeId && loading.has(resumeId)) throw invalidParams('Session is already loading');
    if (resumeId) loading.add(resumeId);
    const openSignal = AbortSignal.any([rpc.signal, requestSignal]);
    const checkOpenAborted = () => {
      if (rpc.signal.aborted) throw new RpcError(-32603, 'ACP connection closed');
      if (requestSignal.aborted) throw new RpcError(-32800, 'Request cancelled');
    };
    let session: Session | undefined;
    let createdClient: FutrynClient | undefined;
    const existing = resumeId ? sessions.get(resumeId) : undefined;
    try {
      checkOpenAborted();
      if (existing && (existing.client.workspace() !== cwd || existing.turn))
        throw existing.turn ? invalidParams('Session has an active turn') : unknownSession();
      const client: FutrynClient =
        existing?.client ??
        (createdClient = app.createFutrynClient(
          cwd,
          {},
          {
            deferWorkspaceDiscovery: true,
            migrateLegacyRules: 'overlay',
            waitForMcp: async () => {
              try {
                await app.connectMcp(rpc.signal);
              } catch {
                if (session && sessions.get(session.id) === session)
                  notice(session.id, 'Cosmew MCP startup failed', 'Check the user MCP configuration with cosmew mcp.');
              }
            },
          },
        ));
      client.setSettingsTrustPrompts(false);
      client.setUserInputAvailable(clientQuestions || clientPlanApproval);
      client.setPromptsAvailable(true);
      launchMode(client);
      if (!existing && resumeId) {
        try {
          client.resumeSession(resumeId);
        } catch {
          throw unknownSession();
        }
      }
      const verification = await verifyHeadlessSelection(client, openSignal);
      checkOpenAborted();
      if (!verification.ok) {
        if (verification.error.code === 'AUTH')
          throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
        throw new RpcError(-32603, new FutrynError(verification.error.code).message);
      }
      await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), openSignal);
      checkOpenAborted();
      if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
      const id = resumeId ?? client.createSession().id;
      launchMode(client); // Session creation resets the SDK mode to its settings default.
      if (load) {
        for (const message of client.activeSession()?.messages ?? []) {
          if (message.role !== 'user' && message.role !== 'assistant') continue;
          const kind = message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk';
          for (const update of chunks(kind, app.redactor.text(message.content), crypto.randomUUID())) {
            checkOpenAborted();
            send(id, update);
            await rpc.drain(openSignal);
          }
        }
      }
      checkOpenAborted();
      const opened: Session = existing ?? {id, client, permissions: new AbortController()};
      if (!existing) {
        attachObservers(opened);
        evictIdleSessions(maxSessions - 1, id);
        sessions.set(id, opened);
      } else {
        touchSession(opened);
      }
      session = opened;
      afterReply(
        () => {
          if (!existing) {
            if (client.workspaceTrusted()) client.setToolsEnabled(true);
            else startWorkspaceConsent(opened);
          }
          if (mcpServers.length)
            notice(
              id,
              'Editor MCP servers ignored',
              'Cosmew uses user-configured MCP servers. Add servers with /mcp or cosmew mcp import.',
            );
          if (Array.isArray(additionalDirectories) && additionalDirectories.length)
            notice(
              id,
              'Editor additional directories ignored',
              'Cosmew uses additional directories from trusted permission settings.',
            );
          if (client.permissionSettings().pendingTrust.length)
            notice(
              id,
              'Repository settings need approval',
              'Loosening settings require approval of the exact file in the Cosmew TUI.',
            );
          send(id, {sessionUpdate: 'available_commands_update', availableCommands: AVAILABLE_COMMANDS});
        },
        () => {
          if (!existing && sessions.get(opened.id) === opened) {
            disposeSession(opened);
          }
        },
      );
      return {...(load ? {} : {sessionId: id}), modes: modeState(client), configOptions: configOptions(client)};
    } catch (error) {
      if (!existing) {
        if (session && sessions.get(session.id) === session) {
          disposeSession(session);
        } else if (createdClient) {
          createdClient.setUserInputAvailable(false);
          createdClient.setToolsEnabled(false);
          createdClient.revokeToolGrants();
          createdClient.clearSessionView();
        }
      }
      if (requestSignal.aborted && !rpc.signal.aborted && !(error instanceof RpcError)) {
        throw new RpcError(-32800, 'Request cancelled');
      }
      throw error;
    } finally {
      if (resumeId) loading.delete(resumeId);
    }
  }

  function listSessions(args: Record<string, unknown>) {
    let cwd: string;
    if (args.cwd !== undefined) {
      cwd = workspacePath(args.cwd);
    } else {
      const activeWorkspaces = new Set([...sessions.values()].map(s => s.client.workspace()));
      if (activeWorkspaces.size === 1) cwd = [...activeWorkspaces][0]!;
      else throw invalidParams('cwd must be absolute');
    }
    const existingSession = [...sessions.values()].find(s => s.client.workspace() === cwd);
    const tempClient = existingSession
      ? undefined
      : app.createFutrynClient(cwd, {}, {deferWorkspaceDiscovery: true, migrateLegacyRules: 'overlay'});
    try {
      const sourceClient = existingSession?.client ?? tempClient!;
      const listed = sourceClient
        .listSessions()
        .slice(0, MAX_LIST_SESSIONS)
        .map(entry => ({
          sessionId: entry.id,
          cwd,
          title: app.redactor.text(entry.title),
          preview: app.redactor.text(entry.preview),
          messageCount: entry.messageCount,
          lastState: entry.lastState,
          modelId: entry.selection.modelId,
          accountId: entry.selection.accountId,
        }));
      return {sessions: listed};
    } finally {
      if (tempClient) {
        tempClient.setToolsEnabled(false);
        tempClient.revokeToolGrants();
        tempClient.clearSessionView();
      }
    }
  }

  function applyModeChange(session: Session, modeId: unknown, emitConfigUpdate: boolean) {
    const mode = MODES.find(entry => entry.id === modeId);
    if (!mode) throw invalidParams('Unsupported Cosmew permission mode');
    touchSession(session);
    const previousModeId = session.client.permissionMode();
    const currentModeId = session.client.setPermissionMode(mode.id);
    if (currentModeId !== previousModeId) {
      session.permissions.abort();
      session.permissions = new AbortController();
    }
    send(session.id, {sessionUpdate: 'current_mode_update', currentModeId});
    if (emitConfigUpdate) {
      send(session.id, {sessionUpdate: 'config_option_update', configOptions: configOptions(session.client)});
    }
    return currentModeId;
  }

  function applyModelChange(
    session: Session,
    input: {modelId: unknown; accountId?: unknown; reasoningEffort?: unknown; fastMode?: unknown},
  ) {
    if (session.turn || session.client.isSending()) throw invalidParams('Session has an active turn');
    if (typeof input.modelId !== 'string' || !input.modelId.trim()) throw invalidParams('Expected modelId');
    const modelId = input.modelId.trim();
    if (input.accountId !== undefined && (typeof input.accountId !== 'string' || !input.accountId.trim()))
      throw invalidParams('Invalid accountId');
    const requestedAccountId = typeof input.accountId === 'string' ? input.accountId.trim() : undefined;
    if (
      input.reasoningEffort !== undefined &&
      (typeof input.reasoningEffort !== 'string' || !input.reasoningEffort.trim())
    )
      throw invalidParams('Invalid reasoningEffort');
    const requestedEffort = typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : undefined;
    if (input.fastMode !== undefined && typeof input.fastMode !== 'boolean') throw invalidParams('Invalid fastMode');
    const requestedFastMode = typeof input.fastMode === 'boolean' ? input.fastMode : undefined;

    const {client} = session;
    const beforeStatus = client.status();
    const targetAccountId = requestedAccountId ?? beforeStatus.activeAccount?.id;
    if (!targetAccountId) throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
    const targetAccount = client.listAccounts().find(account => account.id === targetAccountId);
    if (!targetAccount || targetAccount.status === 'logged-out') {
      throw invalidParams('Account is unavailable or logged out');
    }
    const targetModel = client.cachedModels(targetAccount.id).find(model => model.id === modelId);
    if (!targetModel) throw invalidParams('Unknown modelId');
    if (requestedEffort !== undefined && requestedEffort !== 'default') {
      if (
        !targetModel.reasoningEfforts?.includes(requestedEffort) ||
        targetModel.capabilities.reasoning === 'unsupported'
      ) {
        throw invalidParams('Unsupported reasoningEffort for selected model');
      }
    }

    const previousSelection = beforeStatus.selection;
    const selectionChanged =
      previousSelection?.accountId !== targetAccount.id || previousSelection?.modelId !== targetModel.id;
    touchSession(session);
    try {
      client.selectModel(targetModel.id, {accountId: targetAccount.id, scope: 'session'});
      if (requestedEffort !== undefined) {
        client.setReasoningEffort(requestedEffort, {scope: 'session'});
      }
      if (requestedFastMode !== undefined) {
        client.setFastMode(requestedFastMode);
      }
    } catch (error) {
      if (selectionChanged && previousSelection) {
        try {
          client.selectModel(previousSelection.modelId, {accountId: previousSelection.accountId, scope: 'session'});
        } catch {}
      }
      throw mapSdkConfigError(error, 'Could not update session model configuration');
    }

    if (selectionChanged) {
      session.permissions.abort();
      session.permissions = new AbortController();
    }
    const updatedConfig = configOptions(client);
    send(session.id, {sessionUpdate: 'config_option_update', configOptions: updatedConfig});
    const afterStatus = client.status();
    return {
      modelId: afterStatus.activeModel?.id ?? afterStatus.selection?.modelId ?? targetModel.id,
      accountId: afterStatus.activeAccount?.id ?? afterStatus.selection?.accountId ?? targetAccount.id,
      providerId: afterStatus.activeProvider?.id ?? targetAccount.providerId,
      reasoningEffort: afterStatus.reasoningEffort,
      fastMode: afterStatus.fastMode,
      configOptions: updatedConfig,
    };
  }

  function setConfigOption(session: Session, args: Record<string, unknown>) {
    if (typeof args.configId !== 'string' || !args.configId.trim()) throw invalidParams('Expected configId');
    if (typeof args.value !== 'string' || !args.value.trim()) throw invalidParams('Expected value');
    const configId = args.configId.trim();
    const value = args.value.trim();
    switch (configId) {
      case 'mode':
        applyModeChange(session, value, true);
        return {configOptions: configOptions(session.client)};
      case 'model':
        applyModelChange(session, {modelId: value});
        return {configOptions: configOptions(session.client)};
      case 'reasoning_effort':
        if (session.turn || session.client.isSending()) throw invalidParams('Session has an active turn');
        touchSession(session);
        try {
          session.client.setReasoningEffort(value, {scope: 'session'});
        } catch (error) {
          throw mapSdkConfigError(error, 'Unsupported reasoning_effort value');
        }
        {
          const updatedConfig = configOptions(session.client);
          send(session.id, {sessionUpdate: 'config_option_update', configOptions: updatedConfig});
          return {configOptions: updatedConfig};
        }
      default:
        throw invalidParams('Unsupported config option');
    }
  }

  async function sendAgentMessage(sessionId: string, message: string, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    for (const update of chunks('agent_message_chunk', app.redactor.text(message))) {
      if (signal.aborted) return false;
      send(sessionId, update);
      await rpc.drain(signal);
    }
    return !signal.aborted;
  }

  async function prompt(session: Session, value: unknown, requestSignal: AbortSignal) {
    if (session.turn) throw invalidParams('Session already has an active prompt');
    touchSession(session);
    const {text, images, plainText} = promptContent(value);
    const {client, id} = session;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, rpc.signal, requestSignal]);
    const updates = new TurnUpdates(
      client.workspace(),
      update => send(id, update),
      () => app.redactor.stream(),
    );
    const approvals = new Set<Promise<void>>();
    session.turn = {controller, updates, approvals};
    const offPlan = client.onReactiveEvent(event => {
      if (event.kind === 'plan.updated') {
        updates.flush();
        send(id, planUpdate(client.plan()));
      }
    });
    const attached: string[] = [];
    try {
      if (session.consent) await raceWithAbort(session.consent, signal);
      if (signal.aborted) return {stopReason: 'cancelled'};
      if (plainText) {
        const trimmed = text.trim();
        if (/^\/trust(?:\s|$)/i.test(trimmed)) {
          const trustArgs = trimmed.slice('/trust'.length).trim();
          let message: string;
          if (trustArgs) {
            message = 'Usage: /trust — Request workspace tool access for this session (takes no arguments).';
          } else if (client.toolsEnabled()) {
            message = client.workspaceTrusted()
              ? 'Workspace tools are already enabled and this folder is trusted.'
              : 'Workspace tools are already enabled for this session.';
          } else {
            const consentTask = startWorkspaceConsent(session);
            const onTurnAbort = () => session.consentController?.abort();
            signal.addEventListener('abort', onTurnAbort, {once: true});
            try {
              await raceWithAbort(consentTask, signal);
            } finally {
              signal.removeEventListener('abort', onTurnAbort);
            }
            if (signal.aborted) return {stopReason: 'cancelled'};
            message = client.toolsEnabled()
              ? client.workspaceTrusted()
                ? 'Workspace tools enabled and folder trust saved.'
                : 'Workspace tools enabled for this session.'
              : 'Workspace access remains disabled (chat-only mode).';
          }
          return (await sendAgentMessage(id, message, signal)) ? {stopReason: 'end_turn'} : {stopReason: 'cancelled'};
        }

        if (isSlashCommandInput(trimmed)) {
          const command = parseSlashCommand(trimmed);
          if (command.definition?.command) {
            const name = command.definition.command;
            const argsText = command.args.trim();
            let message: string;
            if (ACP_COMMAND_SET.has(name)) {
              switch (name) {
                case '/help':
                  message = argsText ? `Usage: /help (takes no arguments).\n\n${formatAcpHelp()}` : formatAcpHelp();
                  break;
                case '/status':
                  message = argsText ? 'Usage: /status (takes no arguments).' : formatAcpStatus(session);
                  break;
                case '/usage':
                  message = argsText ? 'Usage: /usage (takes no arguments).' : formatAcpUsage(client);
                  break;
                case '/context':
                  message = argsText ? 'Usage: /context (takes no arguments).' : formatAcpContext(client);
                  break;
                case '/model':
                  message = formatAcpModel(client, command.args);
                  break;
                case '/diff': {
                  if (!argsText) {
                    message = await formatAcpDiff(client, value => app.redactor.text(value), undefined, signal);
                  } else {
                    const candidate = argsText.toLowerCase();
                    if (DIFF_BASES.has(candidate as WorkspaceDiffBase)) {
                      message = await formatAcpDiff(
                        client,
                        value => app.redactor.text(value),
                        candidate as WorkspaceDiffBase,
                        signal,
                      );
                    } else {
                      message = 'Usage: /diff [uncommitted|session|branch]';
                    }
                  }
                  break;
                }
                default:
                  message = (await runWithMcpClient(client, () => client.compact(command.args, {signal}))).compacted
                    ? 'Context compacted.'
                    : 'No older context to compact.';
                  break;
              }
            } else if (command.definition.handler === 'unavailable') {
              message = command.definition.unavailable ?? `${name} is not available in Cosmew yet.`;
            } else {
              message = `${name} is only available in the Cosmew TUI or CLI, not in ACP editor sessions. Type /help to see commands available here.`;
            }
            return (await sendAgentMessage(id, message, signal)) ? {stopReason: 'end_turn'} : {stopReason: 'cancelled'};
          }
        }
      }
      for (const image of images) attached.push((await client.attachImage(image)).id);
      if (signal.aborted) return {stopReason: 'cancelled'};
      let finishReason = '';
      await runWithMcpClient(client, async () => {
        for await (const event of client.sendMessage(text, {signal})) {
          updates.event(event);
          if (event.type === 'completed') finishReason = event.finishReason;
        }
      });
      if (signal.aborted) return {stopReason: 'cancelled'};
      return {stopReason: completedReason(finishReason, client.getSession(id)?.turns?.at(-1)?.stopReason)};
    } catch (error) {
      const reason = signal.aborted ? 'cancelled' : stopReason(error);
      if (reason) return {stopReason: reason};
      if (error instanceof FutrynError) {
        if (error.code === 'INVALID_INPUT') throw invalidParams();
        throw new RpcError(-32603, new FutrynError(error.code).message);
      }
      throw error;
    } finally {
      controller.abort();
      offPlan();
      for (const id of attached) client.removeImageAttachment(id);
      await Promise.allSettled(approvals);
      updates.finish();
      session.turn = undefined;
      evictIdleSessions(maxSessions);
    }
  }

  return rpc
    .run((method, params, afterReply, requestSignal) => {
      const args = object(params ?? {});
      if (method === 'session/cancel') {
        const session = typeof args?.sessionId === 'string' ? sessions.get(args.sessionId) : undefined;
        if (session) {
          session.consentController?.abort();
          session.turn?.controller.abort();
          session.permissions.abort();
          session.permissions = new AbortController();
        }
        return {};
      }
      if (method === 'initialize') {
        if (!Number.isInteger(args?.protocolVersion) || Number(args?.protocolVersion) < 1)
          throw invalidParams('Expected positive integer protocolVersion');
        initialized = true;
        const sessionCaps = object(object(args?.clientCapabilities)?.session);
        clientNotices = sessionCaps?.notices !== undefined && sessionCaps.notices !== false;
        clientQuestions = sessionCaps?.questions !== undefined && sessionCaps.questions !== false;
        clientPlanApproval = sessionCaps?.planApproval !== undefined && sessionCaps.planApproval !== false;
        return {
          protocolVersion: 1,
          agentInfo: {name: 'cosmew', version},
          authMethods: [],
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: {image: true, audio: false, embeddedContext: true},
            mcpCapabilities: {http: false, sse: false},
            sessionCapabilities: {list: {}},
          },
        };
      }
      if (!METHODS.has(method)) throw new RpcError(-32601, 'Method not found');
      if (!initialized) throw new RpcError(-32600, 'Initialize ACP first');
      if (!args) throw invalidParams();
      if (method === 'authenticate') return {};
      if (method === 'session/list') return listSessions(args);
      if (method === 'session/new' || method === 'session/load')
        return open(args, afterReply, method === 'session/load', requestSignal);
      if (typeof args.sessionId !== 'string') throw invalidParams('Expected sessionId');
      const session = sessions.get(args.sessionId);
      if (!session) throw unknownSession();
      if (loading.has(session.id)) throw invalidParams('Session is already loading');
      if (method === 'session/prompt') return prompt(session, args.prompt, requestSignal);
      if (method === 'session/set_model')
        return applyModelChange(session, {
          modelId: args.modelId,
          accountId: args.accountId,
          reasoningEffort: args.reasoningEffort,
          fastMode: args.fastMode,
        });
      if (method === 'session/set_config_option') return setConfigOption(session, args);
      applyModeChange(session, args.modeId, false);
      return {};
    }, signal)
    .finally(async () => {
      const remaining = [...sessions.values()];
      for (const session of remaining) {
        disposeSession(session);
      }
      await Promise.allSettled([...permissionTasks, ...remaining.map(session => session.consent)]);
    });
}
