import {HOOK_EVENTS_WITH_MATCHERS, type HookEventName} from '@cosmew/contracts';

/** Khớp glob thời gian tuyến tính cho ký tự đại diện `*`, không dùng regex động gây backtracking. */
function matchWildcard(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let backtrack = 0;
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      backtrack = t;
    } else if (p < pattern.length && pattern[p] === text[t]) {
      p++;
      t++;
    } else if (star !== -1) {
      p = star + 1;
      t = ++backtrack;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Kiểm tra lệnh có khớp một mục trong `sandbox.excludedCommands` (`git`, `docker:*`, `npm run *`) không. */
export function matchesExcludedCommand(pattern: string, command: string): boolean {
  const text = command.trim();
  const head = pattern.endsWith(':*') ? pattern.slice(0, -2) : pattern;
  if (head.includes('*')) return matchWildcard(head, text);
  return text === head || text.startsWith(head + ' ');
}

const HOOK_TOOL_ALIASES: Readonly<Record<string, readonly string[]>> = {
  exec_command: ['exec_command', 'Bash'],
  write_stdin: ['write_stdin', 'Bash'],
  edit: ['edit', 'Edit'],
  write: ['write', 'Write'],
  apply_patch: ['apply_patch', 'Edit', 'Write'],
  read: ['read', 'Read'],
  grep: ['grep', 'Grep'],
  glob: ['glob', 'Glob'],
  web_fetch: ['web_fetch', 'WebFetch'],
  web_search: ['web_search', 'WebSearch'],
  agent: ['agent', 'Agent', 'Task'],
  skill: ['skill', 'Skill'],
};

/**
 * Khai triển phép chọn `|` kể cả nhóm một tầng `^(A|B)$` hoặc `(A|B)` thường dùng trong
 * hook matcher của Claude Code / Codex mà không dùng `RegExp` động.
 */
function expandMatcherBranches(matcher: string): string[] {
  const trimmed = matcher.trim();
  if (!trimmed) return [];
  const anchoredStart = trimmed.startsWith('^');
  const anchoredEnd = trimmed.endsWith('$') && !trimmed.endsWith('\\$');
  const inner = trimmed.slice(anchoredStart ? 1 : 0, anchoredEnd ? trimmed.length - 1 : undefined).trim();
  if (inner.startsWith('(') && inner.endsWith(')')) {
    const group = inner.slice(1, -1);
    if (!group.includes('(') && !group.includes(')')) {
      return group
        .split('|')
        .map(part => part.trim())
        .filter(Boolean)
        .map(part => `${anchoredStart ? '^' : ''}${part}${anchoredEnd ? '$' : ''}`);
    }
  }
  return trimmed
    .split('|')
    .map(part => part.trim())
    .filter(Boolean);
}

/** Chuẩn hoá `.*` thành `*` và gỡ dấu escape gạch chéo ngược đơn ký tự trong thời gian tuyến tính. */
function normalizeMatcherCore(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      out += raw[++i]!;
      continue;
    }
    if (ch === '.' && raw[i + 1] === '*') {
      out += '*';
      i++;
      continue;
    }
    out += ch;
  }
  return out;
}

type CompiledHookBranch = {all: true} | {all: false; wildcard: boolean; effective: string};
const COMPILED_HOOK_MATCHERS = new Map<string, readonly CompiledHookBranch[]>();
const MAX_COMPILED_HOOK_MATCHERS = 256;

function compileHookMatcher(trimmed: string): readonly CompiledHookBranch[] {
  const cached = COMPILED_HOOK_MATCHERS.get(trimmed);
  if (cached) return cached;
  const compiled: CompiledHookBranch[] = [];
  for (const rawBranch of expandMatcherBranches(trimmed)) {
    const branch = rawBranch.trim();
    if (!branch) continue;
    if (branch === '*' || branch === '.*' || branch === '^.*$') {
      compiled.push({all: true});
      continue;
    }
    const hasCaret = branch.startsWith('^');
    const hasDollar = branch.endsWith('$') && !branch.endsWith('\\$');
    const rawBody = branch.slice(hasCaret ? 1 : 0, hasDollar ? branch.length - 1 : undefined);
    const core = normalizeMatcherCore(rawBody);
    if (core === '*') {
      compiled.push({all: true});
      continue;
    }
    let effective = core;
    if (hasCaret && !hasDollar && !effective.endsWith('*')) effective += '*';
    if (!hasCaret && hasDollar && !effective.startsWith('*')) effective = `*${effective}`;
    compiled.push({all: false, wildcard: effective.includes('*'), effective});
  }
  if (COMPILED_HOOK_MATCHERS.size >= MAX_COMPILED_HOOK_MATCHERS) {
    const oldest = COMPILED_HOOK_MATCHERS.keys().next().value;
    if (oldest !== undefined) COMPILED_HOOK_MATCHERS.delete(oldest);
  }
  COMPILED_HOOK_MATCHERS.set(trimmed, compiled);
  return compiled;
}

function matchCompiledBranch(branch: CompiledHookBranch, candidate: string): boolean {
  if (branch.all) return true;
  return branch.wildcard ? matchWildcard(branch.effective, candidate) : branch.effective === candidate;
}

/**
 * So khớp `matcher` của hook (`*`, `.*`, `Bash|Edit`, `^(Bash|Edit)$`, `^Bash$`, `mcp__github__*`, hoặc tên chính xác)
 * với tên tool cùng bí danh chuẩn Claude Code theo thời gian tuyến tính (không ReDoS).
 */
export function matchesHookMatcher(matcher: string | undefined, toolName: string | undefined): boolean {
  if (!matcher) return true;
  const trimmed = matcher.trim();
  if (!trimmed || trimmed === '*' || trimmed === '.*' || trimmed === '^.*$') return true;
  if (!toolName) return false;
  const branches = compileHookMatcher(trimmed);
  const candidates = HOOK_TOOL_ALIASES[toolName];
  if (!candidates) {
    for (let i = 0; i < branches.length; i++) {
      if (matchCompiledBranch(branches[i]!, toolName)) return true;
    }
    return false;
  }
  for (let i = 0; i < branches.length; i++) {
    const branch = branches[i]!;
    if (branch.all) return true;
    for (let j = 0; j < candidates.length; j++) {
      if (matchCompiledBranch(branch, candidates[j]!)) return true;
    }
  }
  return false;
}

const HOOK_MATCHER_EVENT_SET = new Set<string>(HOOK_EVENTS_WITH_MATCHERS);

/**
 * So khớp `matcher` của hook với đích theo sự kiện (bí danh tool cho hook tool,
 * nhánh `|` chính xác/wildcard/neo cho hook session/compaction/subagent, hoặc wildcard cho sự kiện khác).
 */
export function matchesHookEventMatcher(
  event: HookEventName,
  matcher: string | undefined,
  target: string | undefined,
): boolean {
  if (
    event === 'PreToolUse' ||
    event === 'PostToolUse' ||
    event === 'PostToolUseFailure' ||
    event === 'PermissionRequest'
  ) {
    return matchesHookMatcher(matcher, target);
  }
  if (!HOOK_MATCHER_EVENT_SET.has(event)) return true;
  if (!matcher) return true;
  const trimmed = matcher.trim();
  if (!trimmed || trimmed === '*' || trimmed === '.*' || trimmed === '^.*$') return true;
  if (!target) return false;
  const branches = compileHookMatcher(trimmed);
  for (let i = 0; i < branches.length; i++) {
    if (matchCompiledBranch(branches[i]!, target)) return true;
  }
  return false;
}
