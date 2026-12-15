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

/**
 * Pure static tokenizer for the leading simple command of a shell string (never executes anything).
 * Returns the executable name/path to look up, or `undefined` for builtins, assignments, or dynamic expansions.
 */
export function extractFirstCommandToken(command: string): string | undefined {
  const words: CommandWord[] = [];
  let i = 0;
  const len = command.length;
  const skipCmdSub = () => {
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
        continue;
      }
      if (ch === '$' && command[i + 1] === '(') {
        depth++;
        i += 2;
        continue;
      }
      if (ch === '(') {
        depth++;
        i++;
        continue;
      }
      if (ch === ')') {
        depth--;
        i++;
        continue;
      }
      i++;
    }
  };

  while (i < len && words.length < 16) {
    while (i < len && (command[i] === ' ' || command[i] === '\t')) i++;
    if (i >= len) break;
    const ch = command[i]!;
    if (
      ch === ';' ||
      ch === '\n' ||
      ch === '\r' ||
      ch === '|' ||
      ch === '&' ||
      ch === '>' ||
      ch === '<' ||
      ch === '#'
    ) {
      break;
    }
    if (ch === '(' || ch === '{') return undefined;
    let value = '';
    let hasExpansion = false;
    while (i < len) {
      const c = command[i]!;
      if (
        c === ' ' ||
        c === '\t' ||
        c === ';' ||
        c === '\n' ||
        c === '\r' ||
        c === '|' ||
        c === '&' ||
        c === '>' ||
        c === '<'
      ) {
        break;
      }
      if (c === "'") {
        i++;
        while (i < len && command[i] !== "'") {
          value += command[i]!;
          i++;
        }
        if (i < len && command[i] === "'") i++;
        continue;
      }
      if (c === '"') {
        i++;
        while (i < len && command[i] !== '"') {
          if (command[i] === '\\' && i + 1 < len) {
            value += command[i + 1]!;
            i += 2;
            continue;
          }
          if (command[i] === '$' && command[i + 1] === '(') {
            hasExpansion = true;
            i += 2;
            skipCmdSub();
            continue;
          }
          if (command[i] === '$' || command[i] === '`') hasExpansion = true;
          value += command[i]!;
          i++;
        }
        if (i < len && command[i] === '"') i++;
        continue;
      }
      if (c === '\\' && i + 1 < len) {
        value += command[i + 1]!;
        i += 2;
        continue;
      }
      if (c === '$' && command[i + 1] === '(') {
        hasExpansion = true;
        i += 2;
        skipCmdSub();
        continue;
      }
      if (c === '$' || c === '`') hasExpansion = true;
      value += c;
      i++;
    }
    if (value) words.push({value, hasExpansion});
  }

  let idx = 0;
  const isEnvAssign = (word: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(word);
  while (idx < words.length) {
    const current = words[idx]!;
    if (isEnvAssign(current.value)) {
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
        if (next === '-u' || next === '-C' || next === '--unset' || next === '--chdir') {
          idx += 2;
          continue;
        }
        if (next.startsWith('-') || isEnvAssign(next)) {
          idx++;
          continue;
        }
        break;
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
