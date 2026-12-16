import {statSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {HOOK_EVENTS_WITH_MATCHERS, type ConfiguredHook, type HookInput} from '@cosmew/contracts';
import {matchesHookEventMatcher} from '@cosmew/security';
import {findExecutable} from '../exec/sandbox/env-paths';

export const HOOK_MATCHER_EVENTS = new Set<string>(HOOK_EVENTS_WITH_MATCHERS);

const SHELL_BUILTINS_AND_KEYWORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'in',
  'function',
  'select',
  '!',
  '{',
  '}',
  '(',
  ')',
  '[',
  '[[',
  'test',
  'true',
  'false',
  ':',
  '.',
  'source',
  'cd',
  'pwd',
  'echo',
  'printf',
  'read',
  'exit',
  'return',
  'set',
  'unset',
  'export',
  'local',
  'readonly',
  'shift',
  'trap',
  'umask',
  'ulimit',
  'eval',
  'builtin',
  'type',
  'hash',
  'alias',
  'unalias',
  'wait',
  'kill',
  'jobs',
  'bg',
  'fg',
  'times',
  'getopts',
  'break',
  'continue',
  'shopt',
]);

interface CommandWord {
  value: string;
  hasExpansion: boolean;
}

export function matcherTargetForInput(input: HookInput): string | undefined {
  switch (input.event) {
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionRequest':
      return input.toolName;
    case 'Notification':
      return input.notificationType;
    case 'SessionStart':
      return input.source;
    case 'SessionEnd':
      return input.reason;
    case 'PreCompact':
    case 'PostCompact':
      return input.trigger;
    case 'SubagentStart':
    case 'SubagentStop':
      return input.agentType;
    case 'ConfigChange':
      return input.configSource;
    default:
      return undefined;
  }
}

const WORD_BREAK_CHARS = new Set([' ', '\t', ';', '\n', '\r', '|', '&', '>', '<']);
const STATEMENT_BREAK_CHARS = new Set([';', '\n', '\r', '|', '&', '>', '<', '#']);
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function skipCommandSubstitution(command: string, start: number): number {
  let i = start;
  const len = command.length;
  let depth = 1;
  let quote: "'" | '"' | null = null;
  while (i < len && depth > 0) {
    const ch = command[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '$' && command[i + 1] === '(') {
        depth++;
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i++;
    } else if (ch === '$' && command[i + 1] === '(') {
      depth++;
      i += 2;
    } else if (ch === '(') {
      depth++;
      i++;
    } else if (ch === ')') {
      depth--;
      i++;
    } else {
      i++;
    }
  }
  return i;
}

function readSingleWord(command: string, start: number): {word: CommandWord; next: number} {
  let i = start;
  const len = command.length;
  let value = '';
  let hasExpansion = false;
  while (i < len && !WORD_BREAK_CHARS.has(command[i]!)) {
    const c = command[i]!;
    if (c === "'") {
      i++;
      while (i < len && command[i] !== "'") value += command[i++]!;
      if (i < len && command[i] === "'") i++;
    } else if (c === '"') {
      i++;
      while (i < len && command[i] !== '"') {
        if (command[i] === '\\' && i + 1 < len) {
          value += command[i + 1]!;
          i += 2;
        } else if (command[i] === '$' && command[i + 1] === '(') {
          hasExpansion = true;
          i = skipCommandSubstitution(command, i + 2);
        } else {
          if (command[i] === '$' || command[i] === '`') hasExpansion = true;
          value += command[i++]!;
        }
      }
      if (i < len && command[i] === '"') i++;
    } else if (c === '\\' && i + 1 < len) {
      value += command[i + 1]!;
      i += 2;
    } else if (c === '$' && command[i + 1] === '(') {
      hasExpansion = true;
      i = skipCommandSubstitution(command, i + 2);
    } else {
      if (c === '$' || c === '`') hasExpansion = true;
      value += c;
      i++;
    }
  }
  return {word: {value, hasExpansion}, next: i};
}

function tokenizeLeadingCommandWords(command: string): CommandWord[] | undefined {
  const words: CommandWord[] = [];
  let i = 0;
  const len = command.length;
  while (i < len && words.length < 16) {
    while (i < len && (command[i] === ' ' || command[i] === '\t')) i++;
    if (i >= len || STATEMENT_BREAK_CHARS.has(command[i]!)) break;
    if (command[i] === '(' || command[i] === '{') return undefined;
    const {word, next} = readSingleWord(command, i);
    i = next;
    if (word.value) words.push(word);
  }
  return words;
}

/**
 * Bộ tách token tĩnh thuần tuý cho lệnh đơn đứng đầu chuỗi shell (không bao giờ thực thi).
 * Trả về tên/đường dẫn file thực thi cần tra cứu, hoặc `undefined` cho lệnh built-in, phép gán hay mở rộng động.
 */
export function extractFirstCommandToken(command: string): string | undefined {
  const words = tokenizeLeadingCommandWords(command);
  if (!words) return undefined;

  let idx = 0;
  while (idx < words.length) {
    const current = words[idx]!;
    if (ENV_ASSIGN_RE.test(current.value)) {
      idx++;
      continue;
    }
    if (current.value === 'exec' || current.value === 'nohup' || current.value === 'time') {
      idx++;
      while (idx < words.length && words[idx]!.value.startsWith('-')) idx++;
      continue;
    }
    if (current.value === 'env') {
      idx++;
      while (idx < words.length) {
        const next = words[idx]!.value;
        if (next === '-u' || next === '-C' || next === '--unset' || next === '--chdir') idx += 2;
        else if (next.startsWith('-') || ENV_ASSIGN_RE.test(next)) idx++;
        else break;
      }
      continue;
    }
    if (current.value === 'nice') {
      idx++;
      if (idx < words.length && words[idx]!.value === '-n') idx += 2;
      else if (idx < words.length && /^-\d+$/.test(words[idx]!.value)) idx++;
      continue;
    }
    if (current.value === 'command') {
      idx++;
      while (idx < words.length && words[idx]!.value.startsWith('-')) {
        if (words[idx]!.value.includes('v') || words[idx]!.value.includes('V')) return undefined;
        idx++;
      }
      continue;
    }
    if (current.hasExpansion || current.value.startsWith('~') || SHELL_BUILTINS_AND_KEYWORDS.has(current.value)) {
      return undefined;
    }
    return current.value;
  }
  return undefined;
}

export function checkExecutableExists(token: string, workspace: string, sourceEnv: NodeJS.ProcessEnv): boolean {
  if (token.includes('/') || token.includes('\\')) {
    const candidate = isAbsolute(token) ? token : join(workspace, token);
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  }
  const searchPath = sourceEnv.PATH ?? '';
  if (!searchPath) return false;
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    return Bun.which(token, {PATH: searchPath}) !== null;
  }
  return findExecutable(token, searchPath, process.platform) !== undefined;
}

export function describeMatcherEvaluation(
  hook: ConfiguredHook,
  input: HookInput,
): {matched: boolean; matchReason: string} {
  if (hook.event !== input.event) {
    return {
      matched: false,
      matchReason: `Event mismatch: hook listens on ${hook.event}, sample input is ${input.event}.`,
    };
  }
  const target = matcherTargetForInput(input);
  const trimmedMatcher = hook.matcher?.trim();
  const supportsMatcher = HOOK_MATCHER_EVENTS.has(hook.event);
  if (!supportsMatcher) {
    return {
      matched: true,
      matchReason: trimmedMatcher
        ? `Event ${hook.event} ignores matcher "${trimmedMatcher}" and triggers for all occurrences.`
        : `Event ${hook.event} triggers for all occurrences (no matcher filter).`,
    };
  }
  if (!trimmedMatcher || trimmedMatcher === '*' || trimmedMatcher === '.*' || trimmedMatcher === '^.*$') {
    return {
      matched: true,
      matchReason: `Matcher "${trimmedMatcher || '*'}" matches all ${hook.event} events.`,
    };
  }
  const matched = matchesHookEventMatcher(hook.event, hook.matcher, target);
  if (matched) {
    return {
      matched: true,
      matchReason: `Matcher "${trimmedMatcher}" matched target "${target ?? ''}" on ${hook.event}.`,
    };
  }
  return {
    matched: false,
    matchReason: target
      ? `Matcher "${trimmedMatcher}" did not match target "${target}" on ${hook.event}.`
      : `Matcher "${trimmedMatcher}" did not match because sample input has no matcher target for ${hook.event}.`,
  };
}
