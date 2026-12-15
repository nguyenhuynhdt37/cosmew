import {
  AUTOMATION_LIMITS,
  type AutomationParseOptions,
  type ParsedAutomationCommand,
  type ScheduledJobKind,
} from './types';

const DEFAULT_LOOP_INTERVAL_MS = 5 * 60_000;

/** Parse compact durations like `30s`, `5m`, `1h`, `1h30m`, `2m30s` into milliseconds. */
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

function tokenizeLeadingArgs(raw: string): {tokens: string[]; restStart: number}[] {
  const out: {tokens: string[]; restStart: number}[] = [];
  let index = 0;
  const len = raw.length;
  while (index < len) {
    while (index < len && /\s/.test(raw[index]!)) index++;
    if (index >= len) break;
    const start = index;
    const ch = raw[index]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      index++;
      let value = '';
      while (index < len && raw[index] !== quote) {
        if (raw[index] === '\\' && index + 1 < len) {
          value += raw[index + 1]!;
          index += 2;
        } else {
          value += raw[index]!;
          index++;
        }
      }
      if (index < len && raw[index] === quote) index++;
      out.push({tokens: [value], restStart: start});
    } else {
      while (index < len && !/\s/.test(raw[index]!)) index++;
      out.push({tokens: [raw.slice(start, index)], restStart: start});
    }
  }
  return out;
}

function parseSharedAutomationFlags(
  raw: string,
  kind: ScheduledJobKind,
  defaults: {intervalMs: number; runImmediately: boolean; maxIterations: number; oneShot?: boolean},
  options?: AutomationParseOptions,
): ParsedAutomationCommand {
  const parts = tokenizeLeadingArgs(raw);
  if (parts.length === 0) return {action: 'list'};

  const first = parts[0]!.tokens[0]!.toLowerCase();
  if (first === 'list' || first === 'status') return {action: 'list'};
  if (first === 'stop' || first === 'cancel') {
    const target = parts[1]?.tokens[0]?.trim() || 'all';
    return {action: 'stop', target};
  }

  let intervalMs = defaults.intervalMs;
  let runImmediately = defaults.runImmediately;
  let maxIterations = defaults.maxIterations;
  let oneShot = defaults.oneShot ?? false;
  let maxEstimatedCostUSD: number | undefined;
  let untilSubstring: string | undefined;

  let cursor = 0;
  if (kind === 'schedule') {
    if (first === 'every' || first === 'in') {
      const durRaw = parts[1]?.tokens[0];
      const parsedDur = durRaw ? parseDurationMs(durRaw, options) : undefined;
      if (!parsedDur) {
        return {
          action: 'error',
          message: `Invalid ${first} duration. Use e.g. 30s, 5m, 1h (between ${formatDurationMs(options?.minIntervalMs ?? AUTOMATION_LIMITS.minIntervalMs)} and ${formatDurationMs(options?.maxIntervalMs ?? AUTOMATION_LIMITS.maxIntervalMs)}).`,
        };
      }
      intervalMs = parsedDur;
      if (first === 'in') {
        oneShot = true;
        maxIterations = 1;
        runImmediately = false;
      } else {
        runImmediately = false;
      }
      cursor = 2;
    } else {
      const maybeDur = parseDurationMs(parts[0]!.tokens[0]!, options);
      if (maybeDur) {
        intervalMs = maybeDur;
        cursor = 1;
      }
    }
  } else {
    const maybeDur = parseDurationMs(parts[0]!.tokens[0]!, options);
    if (maybeDur) {
      intervalMs = maybeDur;
      cursor = 1;
    }
  }

  while (cursor < parts.length) {
    const token = parts[cursor]!.tokens[0]!;
    if (token === '--every' || token === '--interval') {
      const val = parts[cursor + 1]?.tokens[0];
      const parsedDur = val ? parseDurationMs(val, options) : undefined;
      if (!parsedDur) {
        return {action: 'error', message: `Invalid value for ${token}. Expected duration like 30s, 5m, 1h.`};
      }
      intervalMs = parsedDur;
      cursor += 2;
    } else if (token === '--max' || token === '--max-iterations') {
      const val = Number(parts[cursor + 1]?.tokens[0]);
      if (!Number.isInteger(val) || val < 1 || val > AUTOMATION_LIMITS.maxIterationsCap) {
        return {
          action: 'error',
          message: `Invalid value for ${token}. Must be an integer between 1 and ${AUTOMATION_LIMITS.maxIterationsCap}.`,
        };
      }
      maxIterations = val;
      cursor += 2;
    } else if (token === '--max-cost' || token === '--max-budget-usd') {
      const val = Number(parts[cursor + 1]?.tokens[0]);
      if (!Number.isFinite(val) || val <= 0 || val > 1000) {
        return {action: 'error', message: `Invalid value for ${token}. Must be a positive USD number.`};
      }
      maxEstimatedCostUSD = val;
      cursor += 2;
    } else if (token === '--until') {
      const val = parts[cursor + 1]?.tokens[0]?.trim();
      if (!val) {
        return {action: 'error', message: 'Missing stop condition string after --until.'};
      }
      untilSubstring = val.slice(0, 200);
      cursor += 2;
    } else if (token === '--now') {
      runImmediately = true;
      cursor += 1;
    } else if (token === '--') {
      cursor += 1;
      break;
    } else {
      break;
    }
  }

  const promptStart = parts[cursor]?.restStart;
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
      intervalMs,
      runImmediately,
      maxIterations: oneShot ? 1 : maxIterations,
      ...(maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD} : {}),
      ...(untilSubstring !== undefined ? {untilSubstring} : {}),
      ...(oneShot ? {oneShot: true} : {}),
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
