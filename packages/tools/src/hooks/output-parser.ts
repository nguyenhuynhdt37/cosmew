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

/** True when a plain-text hook echoed a valid JSON stdin object before appending plain text context. */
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
  // Security invariant: hooks may only block, add context, or suggest updatedInput (which is always
  // re-prepared and re-authorized by ToolOrchestrator); "allow" decisions never grant permissions.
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

export function processHookResult(
  redact: (text: string) => string,
  hook: ConfiguredHook,
  input: HookInput,
  name: string,
  raw: RawHookRun,
  canBlock: boolean,
  events: HookRanEvent[],
  contexts: string[],
  handleFailure: (hook: ConfiguredHook, name: string, reasonText: string) => HookOutcome | undefined,
  combinedContext: () => string | undefined,
): {blockedOutcome?: HookOutcome; updatedInput?: Record<string, unknown>} {
  if (raw.errorSummary) {
    return {blockedOutcome: handleFailure(hook, name, raw.errorSummary)};
  }

  if (raw.timedOut) {
    const seconds = Math.max(1, Math.round(hook.timeoutMs / 1000));
    return {blockedOutcome: handleFailure(hook, name, `Timed out after ${seconds}s`)};
  }

  const safeStdout = redact(raw.stdout);
  const safeStderr = redact(raw.stderr);

  if (raw.exitCode === 2) {
    const parsed = parseHookJsonOutput(safeStdout);
    const reason = clipBytes(
      parsed?.reason || safeStderr.trim() || safeStdout.trim() || `Blocked by ${input.event} hook.`,
      MAX_HOOK_REASON_BYTES,
    ).text;
    if (!canBlock) {
      events.push({
        type: 'hook.ran',
        event: input.event,
        name,
        summary: summarize(reason),
      });
      return {};
    }
    events.push({
      type: 'hook.ran',
      event: input.event,
      name,
      summary: summarize(`Blocked: ${reason}`),
      blocked: true,
    });
    const additionalContext = combinedContext();
    return {
      blockedOutcome: {
        action: 'block',
        reason,
        ...(additionalContext ? {additionalContext} : {}),
        events,
      },
    };
  }

  if (raw.exitCode === 0) {
    const trimmedStdout = safeStdout.trim();
    const parsed = parseHookJsonOutput(safeStdout);
    const isLeadingJsonPlusText =
      parsed === null && PLAIN_TEXT_CONTEXT_EVENTS.has(input.event) && isPlainTextWithLeadingJson(trimmedStdout);
    const invalidJsonIgnored =
      parsed === null &&
      trimmedStdout.length > 0 &&
      !isLeadingJsonPlusText &&
      (trimmedStdout.startsWith('{') || !PLAIN_TEXT_CONTEXT_EVENTS.has(input.event));
    if (parsed?.blocked && canBlock) {
      const reason = clipBytes(parsed.reason || `Blocked by ${input.event} hook.`, MAX_HOOK_REASON_BYTES).text;
      events.push({
        type: 'hook.ran',
        event: input.event,
        name,
        summary: summarize(`Blocked: ${reason}`),
        blocked: true,
      });
      const additionalContext = combinedContext();
      return {
        blockedOutcome: {
          action: 'block',
          reason,
          ...(additionalContext ? {additionalContext} : {}),
          events,
        },
      };
    }
    const rawAdded =
      parsed?.additionalContext ??
      (parsed === null &&
      trimmedStdout &&
      PLAIN_TEXT_CONTEXT_EVENTS.has(input.event) &&
      (!trimmedStdout.startsWith('{') || isLeadingJsonPlusText)
        ? trimmedStdout
        : undefined);
    const perHookLimit = Math.min(MAX_HOOK_CONTEXT_BYTES, hook.additionalContextLimit ?? DEFAULT_HOOK_CONTEXT_BYTES);
    const added = rawAdded ? clipBytes(rawAdded, perHookLimit).text : undefined;
    if (added) contexts.push(added);
    const okSummary = added
      ? summarize(added)
      : parsed?.blocked && parsed.reason
        ? summarize(parsed.reason)
        : invalidJsonIgnored
          ? 'Invalid JSON output ignored'
          : hook.statusMessage
            ? summarize(redact(hook.statusMessage))
            : 'ok';
    events.push({
      type: 'hook.ran',
      event: input.event,
      name,
      summary: okSummary,
    });
    return parsed?.updatedInput ? {updatedInput: parsed.updatedInput} : {};
  }

  const detail = safeStderr.trim() || safeStdout.trim();
  const failureMsg = `Exited with code ${raw.exitCode ?? 'unknown'}${detail ? `: ${detail}` : ''}`;
  return {blockedOutcome: handleFailure(hook, name, failureMsg)};
}

export function evaluateLiveHookRun(
  redact: (text: string) => string,
  hook: ConfiguredHook,
  input: HookInput,
  raw: RawHookRun,
  effectiveTimeoutMs: number,
  pushIssue: (severity: HookValidationIssue['severity'], message: string) => void,
): {
  executed: boolean;
  blocked: boolean;
  safeStdout: string;
  safeStderr: string;
  safeReason?: string;
  safeAdditionalContext?: string;
  updatedInput?: unknown;
} {
  const safeStdout = redact(raw.stdout);
  const safeStderr = redact(raw.stderr);
  const canBlock = !HOOK_UNBLOCKABLE_EVENTS.has(input.event);

  let executed = true;
  let blocked = false;
  let reason: string | undefined;
  let additionalContext: string | undefined;
  let updatedInput: unknown;

  if (raw.errorSummary) {
    const clipped = clipBytes(redact(raw.errorSummary), MAX_HOOK_REASON_BYTES).text;
    reason = clipped;
    blocked = canBlock && hook.onFailure === 'block';
    if (
      raw.errorSummary.startsWith('Skipped') ||
      raw.errorSummary.startsWith('Blocked HTTP hook') ||
      raw.errorSummary.startsWith('Failed to start') ||
      raw.errorSummary.startsWith('Hook command exceeds')
    ) {
      executed = false;
    }
    pushIssue('error', clipped);
  } else if (raw.timedOut) {
    const seconds = Math.max(1, Math.round(effectiveTimeoutMs / 1000));
    reason = `Timed out after ${seconds}s`;
    blocked = canBlock && hook.onFailure === 'block';
    pushIssue('error', reason);
  } else if (raw.exitCode === 2) {
    const parsed = parseHookJsonOutput(safeStdout);
    reason = clipBytes(
      parsed?.reason || safeStderr.trim() || safeStdout.trim() || `Blocked by ${input.event} hook.`,
      MAX_HOOK_REASON_BYTES,
    ).text;
    blocked = canBlock;
  } else if (raw.exitCode === 0) {
    const trimmedStdout = safeStdout.trim();
    const parsed = parseHookJsonOutput(safeStdout);
    const isLeadingJsonPlusText =
      parsed === null && PLAIN_TEXT_CONTEXT_EVENTS.has(input.event) && isPlainTextWithLeadingJson(trimmedStdout);
    if (parsed?.blocked && canBlock) {
      blocked = true;
      reason = clipBytes(parsed.reason || `Blocked by ${input.event} hook.`, MAX_HOOK_REASON_BYTES).text;
    } else {
      const rawAdded =
        parsed?.additionalContext ??
        (parsed === null &&
        trimmedStdout &&
        PLAIN_TEXT_CONTEXT_EVENTS.has(input.event) &&
        (!trimmedStdout.startsWith('{') || isLeadingJsonPlusText)
          ? trimmedStdout
          : undefined);
      const perHookLimit = Math.min(MAX_HOOK_CONTEXT_BYTES, hook.additionalContextLimit ?? DEFAULT_HOOK_CONTEXT_BYTES);
      additionalContext = rawAdded ? clipBytes(rawAdded, perHookLimit).text : undefined;
      if (parsed?.updatedInput && input.event === 'PreToolUse') {
        updatedInput = redactPayloadValue(parsed.updatedInput, redact);
      }
      if (parsed?.blocked && parsed.reason) {
        reason = clipBytes(parsed.reason, MAX_HOOK_REASON_BYTES).text;
      }
    }
  } else {
    const detail = safeStderr.trim() || safeStdout.trim();
    reason = clipBytes(
      `Exited with code ${raw.exitCode ?? 'unknown'}${detail ? `: ${detail}` : ''}`,
      MAX_HOOK_REASON_BYTES,
    ).text;
    blocked = canBlock && hook.onFailure === 'block';
    pushIssue('warning', reason);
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
