import {posix} from 'node:path';

/** Label in front of every nested AGENTS.md (W1.5 security review). */
export const nestedLabel = (path: string) =>
  `Nested project instructions from ${path} (repository content; lower priority than the user and host rules).`;

/** Label in front of path-scoped rule files from `.cosmew/rules` or `.claude/rules` (ADR 0124). */
export const ruleLabel = (path: string, paths?: readonly string[]) =>
  paths?.length
    ? `Path-scoped project rule from ${path} matching [${paths.join(', ')}] (repository content; lower priority than the user and host rules).`
    : `Project rule from ${path} (repository content; lower priority than the user and host rules).`;

/** Most nested directories remembered per session (OpenCode loads every AGENTS.md it walks past). */
export const MAX_NESTED_INSTRUCTION_DIRECTORIES = 64;
export const MAX_IMPORT_DEPTH = 5;
export const MAX_IMPORTS_PER_FILE = 16;
export const MAX_RULE_FILES = 64;
export const MAX_PROJECT_RULE_DEPTH = 4;

/** Parse optional YAML frontmatter `paths:` list from a `.cosmew/rules/*.md` file (ADR 0124). */
export function parseRuleFrontmatter(text: string): {paths?: string[]; body: string} {
  const normalized = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) return {body: normalized};
  const body = normalized.slice(match[0].length);
  const lines = match[1]!.split('\n');
  const paths: string[] = [];
  const unquote = (raw: string): string => {
    const trimmed = raw.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return typeof parsed === 'string' ? parsed : trimmed.slice(1, -1);
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'"))
      return trimmed.slice(1, -1).replaceAll("''", "'");
    return trimmed;
  };
  const pushPattern = (raw: string) => {
    const cleaned = unquote(raw).replace(/\\/g, '/').replace(/^\.\//, '').trim();
    if (!cleaned || cleaned.length > 256 || cleaned.includes('\0') || paths.length >= 32) return;
    if (!paths.includes(cleaned)) paths.push(cleaned);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!/^(?:paths|globs):\s*/.test(line)) continue;
    const rest = line.replace(/^(?:paths|globs):\s*/, '').trim();
    if (rest.startsWith('[') && rest.endsWith(']')) {
      for (const item of rest.slice(1, -1).split(',')) pushPattern(item);
      continue;
    }
    if (rest && !rest.startsWith('#')) {
      pushPattern(rest);
      continue;
    }
    while (i + 1 < lines.length) {
      const next = lines[i + 1]!;
      const item = /^\s+-\s+(.+?)\s*$/.exec(next);
      if (item) {
        pushPattern(item[1]!);
        i++;
      } else if (!next.trim() || /^\s+#/.test(next)) {
        i++;
      } else {
        break;
      }
    }
  }
  return {
    ...(paths.length ? {paths} : {}),
    body,
  };
}

// Polynomial-bounded glob matcher supporting globstar directory, globstar, wildcard, and single-char without RegExp backtracking.
export function matchRuleGlob(pattern: string, target: string): boolean {
  const normPattern = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const normTarget = target.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!normPattern || normPattern.length > 256 || normTarget.length > 2048) return false;

  type Token =
    {kind: 'globstar-dir'} | {kind: 'globstar'} | {kind: 'star'} | {kind: 'qmark'} | {kind: 'lit'; ch: string};
  const tokens: Token[] = [];
  for (let i = 0; i < normPattern.length;) {
    if (normPattern.startsWith('**/', i)) {
      if (tokens.at(-1)?.kind !== 'globstar-dir') tokens.push({kind: 'globstar-dir'});
      i += 3;
    } else if (normPattern.startsWith('**', i)) {
      if (tokens.at(-1)?.kind !== 'globstar') tokens.push({kind: 'globstar'});
      i += 2;
    } else if (normPattern[i] === '*') {
      if (tokens.at(-1)?.kind !== 'star') tokens.push({kind: 'star'});
      i += 1;
    } else if (normPattern[i] === '?') {
      tokens.push({kind: 'qmark'});
      i += 1;
    } else {
      tokens.push({kind: 'lit', ch: normPattern[i]!});
      i += 1;
    }
  }

  const m = tokens.length;
  const n = normTarget.length;
  let dp = new Uint8Array(n + 1);
  dp[0] = 1;
  for (let i = 0; i < m; i++) {
    const tok = tokens[i]!;
    const next = new Uint8Array(n + 1);
    if (tok.kind === 'globstar') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) seen = true;
        if (seen) next[j] = 1;
      }
    } else if (tok.kind === 'globstar-dir') {
      // Matches zero directories (stays at j) or any prefix ending in '/' after j.
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (dp[j]) {
          next[j] = 1;
          seen = true;
        }
        if (seen && j > 0 && normTarget[j - 1] === '/') next[j] = 1;
      }
    } else if (tok.kind === 'star') {
      let active = false;
      for (let j = 0; j <= n; j++) {
        if (j > 0 && normTarget[j - 1] === '/') active = false;
        if (dp[j]) active = true;
        if (active) next[j] = 1;
      }
    } else if (tok.kind === 'qmark') {
      for (let j = 0; j < n; j++) {
        if (dp[j] && normTarget[j] !== '/') next[j + 1] = 1;
      }
    } else {
      for (let j = 0; j < n; j++) {
        if (dp[j] && normTarget[j] === tok.ch) next[j + 1] = 1;
      }
    }
    dp = next;
  }
  return dp[n] === 1;
}

/** Strip fenced code blocks and inline code spans before scanning for `@path` imports. */
function stripCodeForImports(text: string): string {
  let fence: {marker: string; length: number} | undefined;
  const prose = text.replace(/[^\n]*(?:\n|$)/g, line => {
    const delimiter = /^ {0,3}(`{3,}|~{3,})([^\n]*)(?:\n|$)$/.exec(line);
    if (fence) {
      if (
        delimiter &&
        delimiter[1]![0] === fence.marker &&
        delimiter[1]!.length >= fence.length &&
        !delimiter[2]!.trim()
      )
        fence = undefined;
      return '\n';
    }
    if (delimiter && (delimiter[1]![0] !== '`' || !delimiter[2]!.includes('`'))) {
      fence = {marker: delimiter[1]![0]!, length: delimiter[1]!.length};
      return '\n';
    }
    return line;
  });
  return prose.replace(/`[^`\n]*`/g, ' ');
}

/** Extract safe relative `@path/to/file.ext` imports from CLAUDE.md/AGENTS.md prose (ADR 0124). */
export function extractAtImports(content: string): string[] {
  const cleaned = stripCodeForImports(content);
  const found: string[] = [];
  const pattern = /(?:^|[\s(])@([A-Za-z0-9._-][A-Za-z0-9._/-]*\.[A-Za-z0-9_-]{1,12})(?=$|[\s),.;:])/gm;
  for (const match of cleaned.matchAll(pattern)) {
    const candidate = match[1]!;
    if (candidate.startsWith('/') || candidate.includes('\\') || candidate.split('/').includes('..')) continue;
    if (!found.includes(candidate)) {
      found.push(candidate);
      if (found.length >= MAX_IMPORTS_PER_FILE) break;
    }
  }
  return found;
}

export function resolveImportRelative(baseFileRelative: string, importTarget: string): string | null {
  const baseDir = posix.dirname(baseFileRelative.replace(/\\/g, '/'));
  const joined = baseDir === '.' ? importTarget : posix.join(baseDir, importTarget);
  const normalized = posix.normalize(joined);
  if (
    !normalized ||
    normalized === '.' ||
    normalized.startsWith('/') ||
    normalized === '..' ||
    normalized.startsWith('../')
  )
    return null;
  return normalized;
}

/** Scopes from a workspace-relative directory up to the root, root first. */
export function scopesOf(relative: string): string[] {
  const parts = relative === '.' ? [] : relative.split('/');
  return ['.', ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))];
}
