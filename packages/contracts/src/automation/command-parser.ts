import {tokenizeQuotedArgs, type QuotedToken} from './quoted-args';
import {
  AUTOMATION_LIMITS,
  type AutomationParseOptions,
  type ParsedAutomationCommand,
  type ScheduledJobKind,
} from './types';

const DEFAULT_LOOP_INTERVAL_MS = 5 * 60_000;

/** Phân tích chuỗi thời lượng ngắn gọn như `30s`, `5m`, `1h`, `1h30m`, `2m30s` thành mili-giây. */
export function parseDurationMs(raw: string, options?: AutomationParseOptions): number | undefined {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  const tokenRe = /(\d+)(ms|s|m|h)/g;
  let total = 0;
  let matchedLen = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(trimmed)) !== null) {
    if (match.index !== matchedLen) return undefined;
    matchedLen += match[0].length;
    const value = Number(match[1]);
    if (!Number.isSafeInteger(value) || value <= 0) return undefined;
    const unit = match[2];
    const mult = unit === 'ms' ? 1 : unit === 's' ? 1_000 : unit === 'm' ? 60_000 : 3_600_000;
    total += value * mult;
    if (total > Number.MAX_SAFE_INTEGER) return undefined;
  }
  if (matchedLen !== trimmed.length || total <= 0) return undefined;
  const minMs = options?.minIntervalMs ?? AUTOMATION_LIMITS.minIntervalMs;
  const maxMs = options?.maxIntervalMs ?? AUTOMATION_LIMITS.maxIntervalMs;
  if (total < minMs || total > maxMs) return undefined;
  return total;
}

export function formatDurationMs(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  const totalSec = Math.round(ms / 1_000);
  const hours = Math.floor(totalSec / 3_600);
  const mins = Math.floor((totalSec % 3_600) / 60);
  const secs = totalSec % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (mins > 0) parts.push(`${mins}m`);
  if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);
  return parts.join('');
}

interface FlagState {
  intervalMs: number;
  runImmediately: boolean;
  maxIterations: number;
  oneShot: boolean;
  maxEstimatedCostUSD?: number;
  untilSubstring?: string;
}

function consumeLeadingDuration(
  parts: readonly QuotedToken[],
  kind: ScheduledJobKind,
  first: string,
  state: FlagState,
  options?: AutomationParseOptions,
): {cursor: number} | {error: string} {
  if (kind === 'schedule' && (first === 'every' || first === 'in')) {
    const durRaw = parts[1]?.value;
    const parsedDur = durRaw ? parseDurationMs(durRaw, options) : undefined;
    if (!parsedDur) {
      const minLabel = formatDurationMs(options?.minIntervalMs ?? AUTOMATION_LIMITS.minIntervalMs);
      const maxLabel = formatDurationMs(options?.maxIntervalMs ?? AUTOMATION_LIMITS.maxIntervalMs);
      return {error: `Invalid ${first} duration. Use e.g. 30s, 5m, 1h (between ${minLabel} and ${maxLabel}).`};
    }
    state.intervalMs = parsedDur;
    state.runImmediately = false;
    if (first === 'in') {
      state.oneShot = true;
      state.maxIterations = 1;
    }
    return {cursor: 2};
  }
  const maybeDur = parseDurationMs(parts[0]!.value, options);
  if (maybeDur) {
    state.intervalMs = maybeDur;
    return {cursor: 1};
  }
  return {cursor: 0};
}

function consumeFlagOption(
  parts: readonly QuotedToken[],
  cursor: number,
  state: FlagState,
  options?: AutomationParseOptions,
): {advance: number; stop?: true} | {error: string} {
  const token = parts[cursor]!.value;
  const nextVal = parts[cursor + 1]?.value;
  switch (token) {
    case '--every':
    case '--interval': {
      const parsedDur = nextVal ? parseDurationMs(nextVal, options) : undefined;
      if (!parsedDur) return {error: `Invalid value for ${token}. Expected duration like 30s, 5m, 1h.`};
      state.intervalMs = parsedDur;
      return {advance: 2};
    }
    case '--max':
    case '--max-iterations': {
      const val = Number(nextVal);
      if (!Number.isInteger(val) || val < 1 || val > AUTOMATION_LIMITS.maxIterationsCap) {
        return {
          error: `Invalid value for ${token}. Must be an integer between 1 and ${AUTOMATION_LIMITS.maxIterationsCap}.`,
        };
      }
      state.maxIterations = val;
      return {advance: 2};
    }
    case '--max-cost':
    case '--max-budget-usd': {
      const val = Number(nextVal);
      if (!Number.isFinite(val) || val <= 0 || val > 1000) {
        return {error: `Invalid value for ${token}. Must be a positive USD number.`};
      }
      state.maxEstimatedCostUSD = val;
      return {advance: 2};
    }
    case '--until': {
      const val = nextVal?.trim();
      if (!val) return {error: 'Missing stop condition string after --until.'};
      state.untilSubstring = val.slice(0, 200);
      return {advance: 2};
    }
    case '--now':
      state.runImmediately = true;
      return {advance: 1};
    case '--':
      return {advance: 1, stop: true};
    default:
      return {advance: 0, stop: true};
  }
}

function parseSharedAutomationFlags(
  raw: string,
  kind: ScheduledJobKind,
  defaults: {intervalMs: number; runImmediately: boolean; maxIterations: number; oneShot?: boolean},
  options?: AutomationParseOptions,
): ParsedAutomationCommand {
  const parts = tokenizeQuotedArgs(raw);
  if (parts.length === 0) return {action: 'list'};

  const first = parts[0]!.value.toLowerCase();
  if (first === 'list' || first === 'status') return {action: 'list'};
  if (first === 'stop' || first === 'cancel') {
    const target = parts[1]?.value.trim() || 'all';
    return {action: 'stop', target};
  }

  const state: FlagState = {
    intervalMs: defaults.intervalMs,
    runImmediately: defaults.runImmediately,
    maxIterations: defaults.maxIterations,
    oneShot: defaults.oneShot ?? false,
  };

  const lead = consumeLeadingDuration(parts, kind, first, state, options);
  if ('error' in lead) return {action: 'error', message: lead.error};

  let cursor = lead.cursor;
  while (cursor < parts.length) {
    const step = consumeFlagOption(parts, cursor, state, options);
    if ('error' in step) return {action: 'error', message: step.error};
    cursor += step.advance;
    if (step.stop) break;
  }

  const promptStart = parts[cursor]?.start;
  const prompt = promptStart === undefined ? '' : raw.slice(promptStart).trim();
  if (!prompt) {
    return {
      action: 'error',
      message:
        kind === 'loop'
          ? 'Usage: /loop [interval] [--max N] [--max-cost USD] [--until "text"] <prompt> · /loop list · /loop stop [id|all]'
          : 'Usage: /schedule every <interval> [--max N] <prompt> · /schedule in <delay> <prompt> · /schedule list · /schedule stop [id|all]',
    };
  }
  if (prompt.length > AUTOMATION_LIMITS.maxPromptChars) {
    return {
      action: 'error',
      message: `Prompt exceeds maximum length (${AUTOMATION_LIMITS.maxPromptChars} characters).`,
    };
  }

  return {
    action: 'start',
    spec: {
      kind,
      prompt,
      intervalMs: state.intervalMs,
      runImmediately: state.runImmediately,
      maxIterations: state.oneShot ? 1 : state.maxIterations,
      ...(state.maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD: state.maxEstimatedCostUSD} : {}),
      ...(state.untilSubstring !== undefined ? {untilSubstring: state.untilSubstring} : {}),
      ...(state.oneShot ? {oneShot: true} : {}),
    },
  };
}

export function parseLoopCommand(rawArgs: string, options?: AutomationParseOptions): ParsedAutomationCommand {
  return parseSharedAutomationFlags(
    rawArgs,
    'loop',
    {
      intervalMs: DEFAULT_LOOP_INTERVAL_MS,
      runImmediately: true,
      maxIterations: AUTOMATION_LIMITS.defaultLoopMaxIterations,
    },
    options,
  );
}

export function parseScheduleCommand(rawArgs: string, options?: AutomationParseOptions): ParsedAutomationCommand {
  return parseSharedAutomationFlags(
    rawArgs,
    'schedule',
    {
      intervalMs: DEFAULT_LOOP_INTERVAL_MS,
      runImmediately: false,
      maxIterations: AUTOMATION_LIMITS.defaultScheduleMaxIterations,
    },
    options,
  );
}
