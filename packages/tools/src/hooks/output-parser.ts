import {
  HOOK_UNBLOCKABLE_EVENTS,
  type ConfiguredHook,
  type HookInput,
  type HookOutcome,
  type HookRanEvent,
  type HookValidationIssue,
} from '@cosmew/contracts';
import {clipBytes} from '../limits';
import {redactPayloadValue, summarize} from './env-and-payload';
import {
  DEFAULT_HOOK_CONTEXT_BYTES,
  MAX_HOOK_CONTEXT_BYTES,
  MAX_HOOK_REASON_BYTES,
  PLAIN_TEXT_CONTEXT_EVENTS,
  type RawHookRun,
} from './types';

/** Trả về true khi hook văn bản thuần in lại JSON stdin hợp lệ trước khi nối thêm ngữ cảnh văn bản. */
export function isPlainTextWithLeadingJson(trimmedStdout: string): boolean {
  if (!trimmedStdout.startsWith('{')) return false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < trimmedStdout.length; i++) {
    const ch = trimmedStdout[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const rest = trimmedStdout.slice(i + 1).trim();
        if (!rest) return false;
        try {
          const parsed = JSON.parse(trimmedStdout.slice(0, i + 1));
          return Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
        } catch {
          return false;
        }
      }
    }
  }
  return false;
}

export function parseHookJsonOutput(rawStdout: string): {
  blocked: boolean;
  reason?: string;
  additionalContext?: string;
  updatedInput?: Record<string, unknown>;
} | null {
  const trimmed = rawStdout.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const specific =
    obj.hookSpecificOutput && typeof obj.hookSpecificOutput === 'object' && !Array.isArray(obj.hookSpecificOutput)
      ? (obj.hookSpecificOutput as Record<string, unknown>)
      : undefined;
  const nestedDecision =
    specific?.decision && typeof specific.decision === 'object' && !Array.isArray(specific.decision)
      ? (specific.decision as Record<string, unknown>)
      : undefined;
  // Bất biến bảo mật: hook chỉ được chặn, thêm ngữ cảnh hoặc đề xuất updatedInput (luôn được
  // ToolOrchestrator chuẩn bị và cấp quyền lại); quyết định "allow" không bao giờ cấp quyền.
  const blocked =
    obj.decision === 'block' ||
    obj.continue === false ||
    obj.ok === false ||
    specific?.permissionDecision === 'deny' ||
    nestedDecision?.behavior === 'deny';
  const reason = [nestedDecision?.message, specific?.permissionDecisionReason, obj.reason, obj.stopReason].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );
  const contextParts = [specific?.additionalContext, obj.additionalContext, obj.systemMessage].filter(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );
  const updatedInput =
    !blocked &&
    specific?.updatedInput &&
    typeof specific.updatedInput === 'object' &&
    !Array.isArray(specific.updatedInput)
      ? (specific.updatedInput as Record<string, unknown>)
      : undefined;
  return {
    blocked,
    ...(reason ? {reason: reason.trim()} : {}),
    ...(contextParts.length ? {additionalContext: contextParts.join('\n')} : {}),
    ...(updatedInput ? {updatedInput} : {}),
  };
}

type ClassifiedHookExit =
  | {kind: 'error'; summary: string}
  | {kind: 'timeout'; seconds: number}
  | {kind: 'exit-block'; blocked: boolean; reason: string}
  | {
      kind: 'ok';
      blocked: boolean;
      reason?: string;
      addedContext?: string;
      updatedInput?: Record<string, unknown>;
      invalidJsonIgnored: boolean;
    }
  | {kind: 'nonzero'; message: string};

function classifyHookExit(params: {
  hook: ConfiguredHook;
  event: HookInput['event'];
  raw: RawHookRun;
  safeStdout: string;
  safeStderr: string;
  canBlock: boolean;
  timeoutMs: number;
}): ClassifiedHookExit {
  const {hook, event, raw, safeStdout, safeStderr, canBlock, timeoutMs} = params;
  if (raw.errorSummary) return {kind: 'error', summary: raw.errorSummary};
  if (raw.timedOut) return {kind: 'timeout', seconds: Math.max(1, Math.round(timeoutMs / 1000))};

  if (raw.exitCode === 2) {
    const parsed = parseHookJsonOutput(safeStdout);
    const reason = clipBytes(
      parsed?.reason || safeStderr.trim() || safeStdout.trim() || `Blocked by ${event} hook.`,
      MAX_HOOK_REASON_BYTES,
    ).text;
    return {kind: 'exit-block', blocked: canBlock, reason};
  }

  if (raw.exitCode === 0) {
    const trimmedStdout = safeStdout.trim();
    const parsed = parseHookJsonOutput(safeStdout);
    const isLeadingJsonPlusText =
      parsed === null && PLAIN_TEXT_CONTEXT_EVENTS.has(event) && isPlainTextWithLeadingJson(trimmedStdout);
    const invalidJsonIgnored =
      parsed === null &&
      trimmedStdout.length > 0 &&
      !isLeadingJsonPlusText &&
      (trimmedStdout.startsWith('{') || !PLAIN_TEXT_CONTEXT_EVENTS.has(event));

    if (parsed?.blocked && canBlock) {
      return {
        kind: 'ok',
        blocked: true,
        reason: clipBytes(parsed.reason || `Blocked by ${event} hook.`, MAX_HOOK_REASON_BYTES).text,
        invalidJsonIgnored: false,
      };
    }

    const rawAdded =
      parsed?.additionalContext ??
      (parsed === null &&
      trimmedStdout &&
      PLAIN_TEXT_CONTEXT_EVENTS.has(event) &&
      (!trimmedStdout.startsWith('{') || isLeadingJsonPlusText)
        ? trimmedStdout
        : undefined);
    const perHookLimit = Math.min(MAX_HOOK_CONTEXT_BYTES, hook.additionalContextLimit ?? DEFAULT_HOOK_CONTEXT_BYTES);
    const addedContext = rawAdded ? clipBytes(rawAdded, perHookLimit).text : undefined;
    return {
      kind: 'ok',
      blocked: false,
      ...(parsed?.blocked && parsed.reason ? {reason: clipBytes(parsed.reason, MAX_HOOK_REASON_BYTES).text} : {}),
      ...(addedContext ? {addedContext} : {}),
      ...(parsed?.updatedInput ? {updatedInput: parsed.updatedInput} : {}),
      invalidJsonIgnored,
    };
  }

  const detail = safeStderr.trim() || safeStdout.trim();
  return {
    kind: 'nonzero',
    message: `Exited with code ${raw.exitCode ?? 'unknown'}${detail ? `: ${detail}` : ''}`,
  };
}

export interface ProcessHookResultParams {
  redact: (text: string) => string;
  hook: ConfiguredHook;
  input: HookInput;
  name: string;
  raw: RawHookRun;
  canBlock: boolean;
  events: HookRanEvent[];
  contexts: string[];
  handleFailure: (hook: ConfiguredHook, name: string, reasonText: string) => HookOutcome | undefined;
  combinedContext: () => string | undefined;
}

export function processHookResult(params: ProcessHookResultParams): {
  blockedOutcome?: HookOutcome;
  updatedInput?: Record<string, unknown>;
} {
  const {redact, hook, input, name, raw, canBlock, events, contexts, handleFailure, combinedContext} = params;
  const safeStdout = redact(raw.stdout);
  const safeStderr = redact(raw.stderr);
  const classified = classifyHookExit({
    hook,
    event: input.event,
    raw,
    safeStdout,
    safeStderr,
    canBlock,
    timeoutMs: hook.timeoutMs,
  });

  if (classified.kind === 'error') return {blockedOutcome: handleFailure(hook, name, classified.summary)};
  if (classified.kind === 'timeout') {
    return {blockedOutcome: handleFailure(hook, name, `Timed out after ${classified.seconds}s`)};
  }
  if (classified.kind === 'nonzero') return {blockedOutcome: handleFailure(hook, name, classified.message)};

  const emitBlocked = (reason: string): {blockedOutcome: HookOutcome} => {
    events.push({type: 'hook.ran', event: input.event, name, summary: summarize(`Blocked: ${reason}`), blocked: true});
    const additionalContext = combinedContext();
    return {blockedOutcome: {action: 'block', reason, ...(additionalContext ? {additionalContext} : {}), events}};
  };

  if (classified.kind === 'exit-block') {
    if (classified.blocked) return emitBlocked(classified.reason);
    events.push({type: 'hook.ran', event: input.event, name, summary: summarize(classified.reason)});
    return {};
  }
  if (classified.blocked) return emitBlocked(classified.reason ?? `Blocked by ${input.event} hook.`);

  if (classified.addedContext) contexts.push(classified.addedContext);
  const okSummary = classified.addedContext
    ? summarize(classified.addedContext)
    : classified.reason
      ? summarize(classified.reason)
      : classified.invalidJsonIgnored
        ? 'Invalid JSON output ignored'
        : hook.statusMessage
          ? summarize(redact(hook.statusMessage))
          : 'ok';
  events.push({type: 'hook.ran', event: input.event, name, summary: okSummary});
  return classified.updatedInput ? {updatedInput: classified.updatedInput} : {};
}

export interface EvaluateLiveHookRunParams {
  redact: (text: string) => string;
  hook: ConfiguredHook;
  input: HookInput;
  raw: RawHookRun;
  effectiveTimeoutMs: number;
  pushIssue: (severity: HookValidationIssue['severity'], message: string) => void;
}

export function evaluateLiveHookRun(params: EvaluateLiveHookRunParams): {
  executed: boolean;
  blocked: boolean;
  safeStdout: string;
  safeStderr: string;
  safeReason?: string;
  safeAdditionalContext?: string;
  updatedInput?: unknown;
} {
  const {redact, hook, input, raw, effectiveTimeoutMs, pushIssue} = params;
  const safeStdout = redact(raw.stdout);
  const safeStderr = redact(raw.stderr);
  const canBlock = !HOOK_UNBLOCKABLE_EVENTS.has(input.event);
  const classified = classifyHookExit({
    hook,
    event: input.event,
    raw,
    safeStdout,
    safeStderr,
    canBlock,
    timeoutMs: effectiveTimeoutMs,
  });

  let executed = true;
  let blocked = false;
  let reason: string | undefined;
  let additionalContext: string | undefined;
  let updatedInput: unknown;

  switch (classified.kind) {
    case 'error': {
      const clipped = clipBytes(redact(classified.summary), MAX_HOOK_REASON_BYTES).text;
      reason = clipped;
      blocked = canBlock && hook.onFailure === 'block';
      if (
        classified.summary.startsWith('Skipped') ||
        classified.summary.startsWith('Blocked HTTP hook') ||
        classified.summary.startsWith('Failed to start') ||
        classified.summary.startsWith('Hook command exceeds')
      ) {
        executed = false;
      }
      pushIssue('error', clipped);
      break;
    }
    case 'timeout':
      reason = `Timed out after ${classified.seconds}s`;
      blocked = canBlock && hook.onFailure === 'block';
      pushIssue('error', reason);
      break;
    case 'exit-block':
      reason = classified.reason;
      blocked = classified.blocked;
      break;
    case 'ok':
      blocked = classified.blocked;
      reason = classified.reason;
      if (!blocked) {
        additionalContext = classified.addedContext;
        if (classified.updatedInput && input.event === 'PreToolUse') {
          updatedInput = redactPayloadValue(classified.updatedInput, redact);
        }
      }
      break;
    case 'nonzero':
      reason = clipBytes(classified.message, MAX_HOOK_REASON_BYTES).text;
      blocked = canBlock && hook.onFailure === 'block';
      pushIssue('warning', reason);
      break;
  }

  return {
    executed,
    blocked,
    safeStdout,
    safeStderr,
    safeReason: reason ? redact(reason) : undefined,
    safeAdditionalContext: additionalContext ? redact(additionalContext) : undefined,
    updatedInput,
  };
}
