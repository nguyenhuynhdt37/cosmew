import {AUTOMATION_LIMITS, type BatchTaskInput, type ParsedBatchCommand} from './types';

function readBatchFlagValue(raw: string, startIndex: number): {value: string; nextIndex: number} | undefined {
  let index = startIndex;
  while (index < raw.length && /\s/.test(raw[index]!)) index++;
  if (index >= raw.length) return undefined;
  const ch = raw[index]!;
  if (ch === '"' || ch === "'") {
    const quote = ch;
    index++;
    let value = '';
    while (index < raw.length && raw[index] !== quote) {
      if (raw[index] === '\\' && index + 1 < raw.length) {
        value += raw[index + 1]!;
        index += 2;
      } else {
        value += raw[index]!;
        index++;
      }
    }
    if (index < raw.length && raw[index] === quote) index++;
    return {value, nextIndex: index};
  }
  const endStart = index;
  while (index < raw.length && !/\s/.test(raw[index]!)) index++;
  return {value: raw.slice(endStart, index), nextIndex: index};
}

export function parseBatchCommand(rawArgs: string): ParsedBatchCommand {
  const input = rawArgs.trim();
  if (!input) {
    return {
      ok: false,
      message:
        'Usage: /batch [--isolation worktree|none] [--agent <type>] [--concurrency N] <task 1> ;; <task 2> | /batch --targets "a,b" <prompt with {{target}}>',
    };
  }

  let index = 0;
  let agentType: string | undefined;
  let isolation: 'worktree' | undefined;
  let concurrency: number | undefined;
  let targetsRaw: string | undefined;

  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index]!)) index++;
    if (!input.startsWith('--', index)) break;
    const tokenStart = index;
    while (index < input.length && !/\s/.test(input[index]!)) index++;
    const flag = input.slice(tokenStart, index);
    if (flag === '--') break;

    if (flag === '--isolation') {
      const val = readBatchFlagValue(input, index);
      if (!val || (val.value !== 'worktree' && val.value !== 'none')) {
        return {ok: false, message: 'Invalid --isolation value. Supported: worktree, none.'};
      }
      isolation = val.value === 'worktree' ? 'worktree' : undefined;
      index = val.nextIndex;
    } else if (flag === '--agent') {
      const val = readBatchFlagValue(input, index);
      if (!val || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(val.value)) {
        return {ok: false, message: 'Invalid --agent value.'};
      }
      agentType = val.value;
      index = val.nextIndex;
    } else if (flag === '--concurrency') {
      const val = readBatchFlagValue(input, index);
      const parsed = val ? Number(val.value) : NaN;
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > AUTOMATION_LIMITS.maxBatchItems) {
        return {
          ok: false,
          message: `Invalid --concurrency value. Must be an integer between 1 and ${AUTOMATION_LIMITS.maxBatchItems}.`,
        };
      }
      concurrency = parsed;
      index = val!.nextIndex;
    } else if (flag === '--targets') {
      const val = readBatchFlagValue(input, index);
      if (!val || !val.value.trim()) {
        return {ok: false, message: 'Missing comma-separated list after --targets.'};
      }
      targetsRaw = val.value;
      index = val.nextIndex;
    } else {
      return {ok: false, message: `Unknown /batch option "${flag}".`};
    }
  }

  const body = input.slice(index).trim();
  if (!body) {
    return {ok: false, message: 'Missing task prompt(s) for /batch.'};
  }

  const items: BatchTaskInput[] = [];
  if (targetsRaw !== undefined) {
    const targets = targetsRaw
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);
    if (targets.length === 0) {
      return {ok: false, message: 'No valid targets found in --targets.'};
    }
    if (targets.length > AUTOMATION_LIMITS.maxBatchItems) {
      return {
        ok: false,
        message: `/batch supports at most ${AUTOMATION_LIMITS.maxBatchItems} tasks per run (got ${targets.length}).`,
      };
    }
    for (const target of targets) {
      const prompt = body.includes('{{target}}')
        ? body.replaceAll('{{target}}', target)
        : `${body}\n\nTarget: ${target}`;
      if (prompt.length > AUTOMATION_LIMITS.maxPromptChars) {
        return {ok: false, message: `Task prompt for "${target}" exceeds maximum length.`};
      }
      items.push({
        label: target.slice(0, 120),
        prompt,
        ...(agentType ? {agentType} : {}),
        ...(isolation ? {isolation} : {}),
      });
    }
  } else {
    const segments = body
      .split(';;')
      .map(s => s.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      return {ok: false, message: 'No tasks provided to /batch.'};
    }
    if (segments.length > AUTOMATION_LIMITS.maxBatchItems) {
      return {
        ok: false,
        message: `/batch supports at most ${AUTOMATION_LIMITS.maxBatchItems} tasks per run (got ${segments.length}).`,
      };
    }
    for (let i = 0; i < segments.length; i++) {
      const prompt = segments[i]!;
      if (prompt.length > AUTOMATION_LIMITS.maxPromptChars) {
        return {ok: false, message: `Task #${i + 1} exceeds maximum prompt length.`};
      }
      items.push({
        label: prompt.replace(/\s+/g, ' ').slice(0, 80),
        prompt,
        ...(agentType ? {agentType} : {}),
        ...(isolation ? {isolation} : {}),
      });
    }
  }

  return {
    ok: true,
    request: {
      items,
      ...(agentType ? {agentType} : {}),
      ...(isolation ? {isolation} : {}),
      ...(concurrency !== undefined ? {concurrency} : {}),
    },
  };
}
