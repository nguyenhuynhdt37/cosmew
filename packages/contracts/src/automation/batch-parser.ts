import {readQuotedToken} from './quoted-args';
import {AUTOMATION_LIMITS, type BatchTaskInput, type ParsedBatchCommand} from './types';

interface ParsedBatchFlags {
  agentType?: string;
  isolation?: 'worktree';
  concurrency?: number;
  targetsRaw?: string;
  bodyStart: number;
}

function parseBatchFlags(input: string): {ok: true; flags: ParsedBatchFlags} | {ok: false; message: string} {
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

    const val = readQuotedToken(input, index);
    switch (flag) {
      case '--isolation':
        if (!val || (val.value !== 'worktree' && val.value !== 'none')) {
          return {ok: false, message: 'Invalid --isolation value. Supported: worktree, none.'};
        }
        isolation = val.value === 'worktree' ? 'worktree' : undefined;
        index = val.nextIndex;
        break;
      case '--agent':
        if (!val || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(val.value)) {
          return {ok: false, message: 'Invalid --agent value.'};
        }
        agentType = val.value;
        index = val.nextIndex;
        break;
      case '--concurrency': {
        const parsed = val ? Number(val.value) : NaN;
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > AUTOMATION_LIMITS.maxBatchItems) {
          return {
            ok: false,
            message: `Invalid --concurrency value. Must be an integer between 1 and ${AUTOMATION_LIMITS.maxBatchItems}.`,
          };
        }
        concurrency = parsed;
        index = val!.nextIndex;
        break;
      }
      case '--targets':
        if (!val || !val.value.trim()) {
          return {ok: false, message: 'Missing comma-separated list after --targets.'};
        }
        targetsRaw = val.value;
        index = val.nextIndex;
        break;
      default:
        return {ok: false, message: `Unknown /batch option "${flag}".`};
    }
  }

  return {ok: true, flags: {agentType, isolation, concurrency, targetsRaw, bodyStart: index}};
}

function buildTargetBatchItems(
  targetsRaw: string,
  body: string,
  shared: {agentType?: string; isolation?: 'worktree'},
): {ok: true; items: BatchTaskInput[]} | {ok: false; message: string} {
  const targets = targetsRaw
    .split(',')
    .map(t => t.trim())
    .filter(Boolean);
  if (targets.length === 0) return {ok: false, message: 'No valid targets found in --targets.'};
  if (targets.length > AUTOMATION_LIMITS.maxBatchItems) {
    return {
      ok: false,
      message: `/batch supports at most ${AUTOMATION_LIMITS.maxBatchItems} tasks per run (got ${targets.length}).`,
    };
  }
  const items: BatchTaskInput[] = [];
  for (const target of targets) {
    const prompt = body.includes('{{target}}') ? body.replaceAll('{{target}}', target) : `${body}\n\nTarget: ${target}`;
    if (prompt.length > AUTOMATION_LIMITS.maxPromptChars) {
      return {ok: false, message: `Task prompt for "${target}" exceeds maximum length.`};
    }
    items.push({label: target.slice(0, 120), prompt, ...shared});
  }
  return {ok: true, items};
}

function buildSegmentBatchItems(
  body: string,
  shared: {agentType?: string; isolation?: 'worktree'},
): {ok: true; items: BatchTaskInput[]} | {ok: false; message: string} {
  const segments = body
    .split(';;')
    .map(s => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return {ok: false, message: 'No tasks provided to /batch.'};
  if (segments.length > AUTOMATION_LIMITS.maxBatchItems) {
    return {
      ok: false,
      message: `/batch supports at most ${AUTOMATION_LIMITS.maxBatchItems} tasks per run (got ${segments.length}).`,
    };
  }
  const items: BatchTaskInput[] = [];
  for (let i = 0; i < segments.length; i++) {
    const prompt = segments[i]!;
    if (prompt.length > AUTOMATION_LIMITS.maxPromptChars) {
      return {ok: false, message: `Task #${i + 1} exceeds maximum prompt length.`};
    }
    items.push({label: prompt.replace(/\s+/g, ' ').slice(0, 80), prompt, ...shared});
  }
  return {ok: true, items};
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

  const parsedFlags = parseBatchFlags(input);
  if (!parsedFlags.ok) return parsedFlags;
  const {agentType, isolation, concurrency, targetsRaw, bodyStart} = parsedFlags.flags;

  const body = input.slice(bodyStart).trim();
  if (!body) return {ok: false, message: 'Missing task prompt(s) for /batch.'};

  const shared = {
    ...(agentType ? {agentType} : {}),
    ...(isolation ? {isolation} : {}),
  };
  const built =
    targetsRaw !== undefined ? buildTargetBatchItems(targetsRaw, body, shared) : buildSegmentBatchItems(body, shared);
  if (!built.ok) return built;

  return {
    ok: true,
    request: {
      items: built.items,
      ...shared,
      ...(concurrency !== undefined ? {concurrency} : {}),
    },
  };
}
