import {
  CosmewError,
  domainAllowed,
  HOOK_NO_MCP_EVENTS,
  HOOK_NO_MODEL_EVAL_EVENTS,
  HOOK_SHORT_TIMEOUT_EVENTS,
  HOOK_UNBLOCKABLE_EVENTS,
  validateHookHttpUrl,
  type ConfiguredHook,
  type HookInput,
  type HookTestResult,
  type HookValidationIssue,
} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {
  checkExecutableExists,
  describeMatcherEvaluation,
  extractFirstCommandToken,
  HOOK_MATCHER_EVENTS,
} from './command-inspect';
import {runDirect, runSandboxed} from './command-runner';
import {
  buildHookPayloadJson,
  ensurePluginDataDirectory,
  expandPluginDataPlaceholders,
  pluginDataDirectory,
} from './env-and-payload';
import {findDisallowedHeaderEnvVars, runHttpHook} from './http-runner';
import {runMcpHook, runModelEvalHook} from './mcp-and-model-runner';
import {evaluateLiveHookRun} from './output-parser';
import {MAX_SHORT_EVENT_TIMEOUT_MS, type HookRuntimeContext, type RawHookRun} from './types';

type IssueCollector = (severity: HookValidationIssue['severity'], message: string) => void;

function validateHookSpec(params: {
  ctx: HookRuntimeContext;
  hook: ConfiguredHook;
  handlerType: NonNullable<ConfiguredHook['handlerType']>;
  pluginDataDir: string | undefined;
  effectiveCommandPreview: string;
  sandbox: {enabled: boolean; allowedDomains: readonly string[]};
  pushIssue: IssueCollector;
}): void {
  const {ctx, hook, handlerType, pluginDataDir, effectiveCommandPreview, sandbox, pushIssue} = params;
  if (hook.enabled === false) {
    pushIssue('warning', 'Hook is currently disabled (enabled: false) and will not run automatically during turns.');
  }
  if (hook.onFailure === 'block' && HOOK_UNBLOCKABLE_EVENTS.has(hook.event)) {
    pushIssue('error', `onFailure: "block" is not supported on unblockable event ${hook.event}.`);
  }
  if (hook.onFailure === 'block' && hook.async) {
    pushIssue('error', 'onFailure: "block" cannot be combined with async: true.');
  }
  if (hook.matcher?.trim() && !HOOK_MATCHER_EVENTS.has(hook.event)) {
    pushIssue('warning', `Event ${hook.event} does not filter by matcher; "${hook.matcher.trim()}" is ignored.`);
  }

  if (handlerType === 'http') {
    const rawUrl = expandPluginDataPlaceholders(hook.httpUrl ?? hook.command, pluginDataDir).trim();
    const urlCheck = validateHookHttpUrl(rawUrl);
    if (!urlCheck.ok) {
      pushIssue('error', `Invalid HTTP hook URL: ${urlCheck.reason}.`);
    } else {
      const cleanHost = urlCheck.url.hostname
        .replace(/^\[|\]$/g, '')
        .toLowerCase()
        .replace(/\.+$/, '');
      if (sandbox.enabled && !urlCheck.loopback && !domainAllowed(cleanHost, sandbox.allowedDomains)) {
        pushIssue('error', `Host "${cleanHost}" is not in sandbox.network.allowedDomains while sandbox is enabled.`);
      }
    }
    for (const {header, varName} of findDisallowedHeaderEnvVars(hook.httpHeaders, hook.allowedEnvVars)) {
      pushIssue(
        'warning',
        `Header "${header}" references $${varName} which is not listed in allowedEnvVars and will expand to empty.`,
      );
    }
    return;
  }

  if (handlerType === 'mcp_tool') {
    if (HOOK_NO_MCP_EVENTS.has(hook.event)) pushIssue('error', `mcp_tool hooks are not allowed on ${hook.event}.`);
    if (!hook.mcpServer || !hook.mcpTool) {
      pushIssue('error', 'mcp_tool hook requires both server and tool names.');
    } else {
      const qualified = `mcp__${hook.mcpServer}__${hook.mcpTool}`;
      if (ctx.options.isMcpToolDenied?.(qualified)) {
        pushIssue('error', `${qualified} is denied by permission rules.`);
      }
    }
    if (!ctx.options.mcp) pushIssue('warning', 'MCP hook runtime is unavailable in this session.');
    return;
  }

  if (handlerType === 'prompt' || handlerType === 'agent') {
    if (HOOK_NO_MODEL_EVAL_EVENTS.has(hook.event)) {
      pushIssue('error', `${handlerType} hooks are not allowed on ${hook.event}.`);
    }
    if (!(hook.promptTemplate ?? hook.command).trim()) {
      pushIssue('error', `${handlerType} hook prompt is empty.`);
    }
    const evaluator = handlerType === 'prompt' ? ctx.options.promptEvaluator : ctx.options.agentEvaluator;
    if (!evaluator) pushIssue('warning', `${handlerType} hook evaluator is unavailable in this session.`);
    return;
  }

  if (!effectiveCommandPreview.trim()) {
    pushIssue('error', 'Command hook has an empty command.');
  } else if (effectiveCommandPreview.includes('\u0000')) {
    pushIssue('error', 'Command hook contains an invalid NUL byte.');
  } else if (effectiveCommandPreview.length > MAX_COMMAND_CHARS) {
    pushIssue('error', `Command hook exceeds maximum length of ${MAX_COMMAND_CHARS} characters.`);
  } else {
    const firstToken = extractFirstCommandToken(effectiveCommandPreview);
    if (firstToken && !checkExecutableExists(firstToken, ctx.options.workspace, ctx.options.env ?? process.env)) {
      pushIssue('warning', `Executable "${firstToken}" was not found in PATH.`);
    }
  }
  if (sandbox.enabled) {
    const runtime = typeof ctx.options.commands === 'function' ? ctx.options.commands() : ctx.options.commands;
    if (!runtime) {
      pushIssue('error', 'Sandbox is enabled but no sandbox runtime is available.');
    } else {
      const availability = runtime.availability();
      if (!availability.ok) pushIssue('error', `Sandbox runtime is unavailable (${availability.reason}).`);
    }
  }
}

async function executeLiveHook(params: {
  ctx: HookRuntimeContext;
  hook: ConfiguredHook;
  handlerType: NonNullable<ConfiguredHook['handlerType']>;
  input: HookInput;
  rawCommand: string;
  pluginDataDir: string | undefined;
  effectiveTimeoutMs: number;
  sandbox: {enabled: boolean; allowedDomains: readonly string[]};
  signal?: AbortSignal;
}): Promise<{raw: RawHookRun; sandboxed?: boolean}> {
  const {ctx, hook, handlerType, input, rawCommand, pluginDataDir, effectiveTimeoutMs, sandbox, signal} = params;
  const payloadJson = buildHookPayloadJson(ctx.options.workspace, input, ctx.options.redact);
  const getPayloadJson = () => payloadJson;

  if (handlerType === 'mcp_tool') {
    return {raw: await runMcpHook(ctx, hook, getPayloadJson, effectiveTimeoutMs, pluginDataDir, signal)};
  }
  if (handlerType === 'http') {
    const effectiveHook = effectiveTimeoutMs === hook.timeoutMs ? hook : {...hook, timeoutMs: effectiveTimeoutMs};
    return {
      sandboxed: sandbox.enabled,
      raw: await runHttpHook({
        ctx,
        hook: effectiveHook,
        getPayloadJson,
        timeoutMs: effectiveTimeoutMs,
        pluginDataDir,
        sandbox,
        signal,
      }),
    };
  }
  if (handlerType === 'prompt' || handlerType === 'agent') {
    const effectiveHook = effectiveTimeoutMs === hook.timeoutMs ? hook : {...hook, timeoutMs: effectiveTimeoutMs};
    return {
      raw: await runModelEvalHook(
        ctx,
        handlerType,
        effectiveHook,
        getPayloadJson,
        effectiveTimeoutMs,
        pluginDataDir,
        signal,
      ),
    };
  }

  const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
  const effectiveCommand = expandPluginDataPlaceholders(rawCommand, preparedDataDir);
  const effectiveHook =
    effectiveCommand === hook.command && effectiveTimeoutMs === hook.timeoutMs
      ? hook
      : {...hook, command: effectiveCommand, timeoutMs: effectiveTimeoutMs};
  ctx.options.beforeCommand?.();
  const raw = sandbox.enabled
    ? await runSandboxed(ctx, effectiveHook, input, getPayloadJson, preparedDataDir, signal)
    : await runDirect(ctx, effectiveHook, input, payloadJson, preparedDataDir, signal);
  return {raw, sandboxed: sandbox.enabled};
}

/**
 * Xác thực và tuỳ chọn chạy thử trực tiếp một hook đã cấu hình ở trạng thái cô lập.
 * - Chế độ dry-run (`live !== true`) không thực thi lệnh, request HTTP, lệnh gọi MCP hay bộ đánh giá LLM.
 * - Chế độ live tuân thủ chế độ `plan` (từ chối chạy), ép buộc `sandbox.enabled` không fallback,
 *   và redact toàn bộ output trước khi trả về.
 */
export async function testHook(
  ctx: HookRuntimeContext,
  hook: ConfiguredHook,
  input: HookInput,
  options?: {live?: boolean; signal?: AbortSignal},
): Promise<HookTestResult> {
  const signal = options?.signal;
  if (signal?.aborted) throw new CosmewError('CANCELLED');

  const settings = ctx.options.getSettings();
  const handlerType = hook.handlerType ?? 'command';
  const pluginDataDir =
    hook.scope === 'plugin' ? pluginDataDirectory(ctx.options.stateDirectory, hook.pluginId) : undefined;
  const {matched, matchReason} = describeMatcherEvaluation(hook, input);
  const issues: HookValidationIssue[] = [];
  const pushIssue: IssueCollector = (severity, message) => {
    if (!issues.some(existing => existing.severity === severity && existing.message === message)) {
      issues.push({severity, message});
    }
  };

  const rawCommand = process.platform === 'win32' && hook.commandWindows ? hook.commandWindows : hook.command;
  const effectiveCommandPreview = expandPluginDataPlaceholders(rawCommand, pluginDataDir);
  validateHookSpec({
    ctx,
    hook,
    handlerType,
    pluginDataDir,
    effectiveCommandPreview,
    sandbox: settings.sandbox,
    pushIssue,
  });

  const redactIssues = (list: readonly HookValidationIssue[]): HookValidationIssue[] =>
    list.map(issue => ({...issue, message: ctx.options.redact(issue.message)}));
  const safeStatusMessage = hook.statusMessage ? ctx.options.redact(hook.statusMessage) : undefined;
  const safeMatchReason = ctx.options.redact(matchReason);
  const staticResult = (mode: 'dry-run' | 'live', valid: boolean, matchedValue = matched): HookTestResult => ({
    mode,
    matched: matchedValue,
    matchReason: safeMatchReason,
    valid,
    issues: redactIssues(issues),
    executed: false,
    ...(safeStatusMessage ? {statusMessage: safeStatusMessage} : {}),
    sampleInput: input,
  });

  if (options?.live !== true) {
    return staticResult(
      'dry-run',
      issues.every(issue => issue.severity !== 'error'),
    );
  }
  if (ctx.options.getPermissionMode?.() === 'plan') {
    pushIssue('error', 'Live hook tests are disabled in plan mode.');
    return staticResult('live', false);
  }
  if (!matched) {
    return staticResult(
      'live',
      issues.every(issue => issue.severity !== 'error'),
      false,
    );
  }

  const cannotExecute =
    (handlerType === 'mcp_tool' && HOOK_NO_MCP_EVENTS.has(hook.event)) ||
    ((handlerType === 'prompt' || handlerType === 'agent') && HOOK_NO_MODEL_EVAL_EVENTS.has(hook.event)) ||
    (handlerType === 'command' &&
      (!effectiveCommandPreview.trim() ||
        effectiveCommandPreview.includes('\u0000') ||
        effectiveCommandPreview.length > MAX_COMMAND_CHARS));
  if (cannotExecute) return staticResult('live', false);

  if (hook.async) {
    pushIssue('warning', 'Hook is configured with async: true; awaited inline during live test.');
  }

  const effectiveTimeoutMs = HOOK_SHORT_TIMEOUT_EVENTS.has(input.event)
    ? Math.min(hook.timeoutMs, MAX_SHORT_EVENT_TIMEOUT_MS)
    : hook.timeoutMs;
  const startedAt = Date.now();
  const {raw, sandboxed} = await executeLiveHook({
    ctx,
    hook,
    handlerType,
    input,
    rawCommand,
    pluginDataDir,
    effectiveTimeoutMs,
    sandbox: settings.sandbox,
    signal,
  });

  if (signal?.aborted) throw new CosmewError('CANCELLED');
  const durationMs = Math.max(0, Date.now() - startedAt);
  const evaluated = evaluateLiveHookRun({
    redact: ctx.options.redact,
    hook,
    input,
    raw,
    effectiveTimeoutMs,
    pushIssue,
  });

  return {
    mode: 'live',
    matched,
    matchReason: safeMatchReason,
    valid: issues.every(issue => issue.severity !== 'error'),
    issues: redactIssues(issues),
    executed: evaluated.executed,
    ...(sandboxed !== undefined ? {sandboxed} : {}),
    blocked: evaluated.blocked,
    ...(evaluated.safeReason ? {reason: evaluated.safeReason} : {}),
    exitCode: raw.exitCode,
    durationMs,
    stdout: evaluated.safeStdout,
    stderr: evaluated.safeStderr,
    ...(evaluated.safeAdditionalContext ? {additionalContext: evaluated.safeAdditionalContext} : {}),
    ...(evaluated.updatedInput !== undefined ? {updatedInput: evaluated.updatedInput} : {}),
    ...(safeStatusMessage ? {statusMessage: safeStatusMessage} : {}),
    sampleInput: input,
  };
}
