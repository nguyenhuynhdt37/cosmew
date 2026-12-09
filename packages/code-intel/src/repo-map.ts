import {lstatSync, readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {looksBinary, VENDORED_DIRECTORIES, type ResolvedPath, type WorkspaceRoot} from '@cosmew/workspace';
import {extractFileOutline, flattenSymbols, supportsStaticOutline, type StaticSymbol} from './outline';

export const REPO_MAP_LIMITS = {
  maxFiles: 120,
  maxWalkEntries: 4_000,
  maxFileBytes: 512 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxChars: 12_000,
  maxSymbolsPerFile: 24,
  maxMethodsPerClass: 10,
  maxWorkspaceSymbolResults: 100,
} as const;

const MAX_NON_SOURCE_ENTRIES = REPO_MAP_LIMITS.maxWalkEntries * 16;
const MAX_GITIGNORE_BYTES = 128 * 1024;
const MAX_GITIGNORE_RULES = 2_000;

const EXTRA_SKIP_DIRS = new Set([
  ...VENDORED_DIRECTORIES.map(d => d.toLowerCase()),
  '.cosmew',
  '.claude',
  '.codex',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.svelte-kit',
  '.astro',
  '.gradle',
  'bazel-out',
  'bin',
  'obj',
  'tmp',
  'pods',
  'deriveddata',
  'coverage',
  'out',
  'target',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.venv',
  'venv',
]);

const SOURCE_ROOT_DIRS = new Set([
  'src',
  'packages',
  'apps',
  'lib',
  'cmd',
  'internal',
  'pkg',
  'crates',
  'core',
  'server',
  'client',
]);

const LOW_PRIORITY_DIRS = new Set(['assets', 'data', 'docs', 'fixtures', 'public', 'static']);

export interface StaticScanOptions {
  workspace: WorkspaceRoot;
  root: ResolvedPath;
  /** Optional path resolver supporting additional working roots; defaults to `workspace.resolve`. */
  resolvePath?: (path: string) => ResolvedPath;
  /** Per-file authorization predicate; files returning false are never read. */
  canRead: (file: ResolvedPath) => boolean;
  /** Optional case-insensitive filter matched against path and symbol names. */
  query?: string;
  maxFiles?: number;
  maxChars?: number;
  signal?: AbortSignal;
}

export interface RepoMapResult {
  content: string;
  filesScanned: number;
  filesShown: number;
  symbolsShown: number;
  truncated: boolean;
}

export interface WorkspaceSymbolResult {
  lines: string[];
  filesScanned: number;
  truncated: boolean;
}

interface GitignoreRule {
  /** Directory relative to the ignore base where this `.gitignore` lives (`''` for base root). */
  baseRel: string;
  segments: string[];
  anchored: boolean;
  dirOnly: boolean;
  negated: boolean;
}

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new FutrynError('CANCELLED');
}

function childTier(parentTier: 0 | 1 | 2, dirName: string): 0 | 1 | 2 {
  const lower = dirName.toLowerCase();
  if (parentTier === 2 || LOW_PRIORITY_DIRS.has(lower)) return 2;
  if (parentTier === 0 || SOURCE_ROOT_DIRS.has(lower)) return 0;
  return 1;
}

/** Trim unescaped trailing spaces as required by gitignore(5). */
function trimGitignoreLine(raw: string): string {
  const line = raw.replace(/\r$/, '');
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ') {
    let slashes = 0;
    let k = end - 2;
    while (k >= 0 && line[k] === '\\') {
      slashes++;
      k--;
    }
    if (slashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

function parseGitignore(content: string, baseRel: string): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of content.split('\n')) {
    if (rules.length >= MAX_GITIGNORE_RULES) break;
    let pattern = trimGitignoreLine(rawLine);
    if (!pattern || pattern.startsWith('#')) continue;

    let negated = false;
    if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    } else if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
      pattern = pattern.slice(1);
    }
    if (!pattern) continue;

    let dirOnly = false;
    if (pattern.endsWith('/')) {
      dirOnly = true;
      pattern = pattern.replace(/\/+$/, '');
    }
    if (!pattern) continue;

    let anchored = false;
    if (pattern.startsWith('/')) {
      anchored = true;
      pattern = pattern.replace(/^\/+/, '');
    } else if (pattern.includes('/')) {
      anchored = true;
    }
    const segments = pattern.split('/').filter(Boolean);
    if (!segments.length) continue;

    rules.push({baseRel, segments, anchored, dirOnly, negated});
  }
  return rules;
}

function loadGitignoreFile(dirAbs: string, baseRel: string): GitignoreRule[] {
  const filePath = join(dirAbs, '.gitignore');
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch {
    return [];
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0 || stat.size > MAX_GITIGNORE_BYTES) return [];
  try {
    return parseGitignore(readFileSync(filePath, 'utf8'), baseRel);
  } catch {
    return [];
  }
}

/** Linear-time O(P * T) glob matcher for a single path segment (`*`, `?`, `[abc]`, `[a-z]`, `\x`). */
function matchGlobSegment(pattern: string, text: string): boolean {
  if (pattern === '*') return true;
  if (pattern === text) return true;

  // Tokenize pattern into linear match atoms so DP never backtracks exponentially.
  type Atom =
    | {kind: 'star'}
    | {kind: 'any'}
    | {kind: 'lit'; ch: string}
    | {kind: 'class'; negated: boolean; chars: Set<string>; ranges: [string, string][]};
  const atoms: Atom[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '\\' && i + 1 < pattern.length) {
      atoms.push({kind: 'lit', ch: pattern[++i]!});
    } else if (ch === '*') {
      if (atoms[atoms.length - 1]?.kind !== 'star') atoms.push({kind: 'star'});
    } else if (ch === '?') {
      atoms.push({kind: 'any'});
    } else if (ch === '[') {
      let j = i + 1;
      const negated = j < pattern.length && (pattern[j] === '!' || pattern[j] === '^');
      if (negated) j++;
      const chars = new Set<string>();
      const ranges: [string, string][] = [];
      let closed = false;
      while (j < pattern.length) {
        if (pattern[j] === ']' && (chars.size > 0 || ranges.length > 0)) {
          closed = true;
          break;
        }
        const startCh = pattern[j]!;
        if (j + 2 < pattern.length && pattern[j + 1] === '-' && pattern[j + 2] !== ']') {
          ranges.push([startCh, pattern[j + 2]!]);
          j += 3;
        } else {
          chars.add(startCh);
          j++;
        }
      }
      if (closed) {
        atoms.push({kind: 'class', negated, chars, ranges});
        i = j;
      } else {
        atoms.push({kind: 'lit', ch: '['});
      }
    } else {
      atoms.push({kind: 'lit', ch});
    }
  }

  const m = atoms.length;
  const n = text.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 0; i < m; i++) {
    const atom = atoms[i]!;
    curr.fill(0);
    if (atom.kind === 'star') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = true;
        if (seen) curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (!prev[j - 1]) continue;
        const ch = text[j - 1]!;
        let ok = false;
        if (atom.kind === 'any') ok = true;
        else if (atom.kind === 'lit') ok = ch === atom.ch;
        else {
          let hit = atom.chars.has(ch);
          if (!hit) {
            for (const [lo, hi] of atom.ranges) {
              if (ch >= lo && ch <= hi) {
                hit = true;
                break;
              }
            }
          }
          ok = atom.negated ? !hit : hit;
        }
        if (ok) curr[j] = 1;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

/** Linear-time O(P * S) path-segment glob matcher supporting `**`. */
function matchPathSegments(patternSegs: readonly string[], pathSegs: readonly string[]): boolean {
  const m = patternSegs.length;
  const n = pathSegs.length;
  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 0; i < m; i++) {
    const pat = patternSegs[i]!;
    curr.fill(0);
    if (pat === '**') {
      let seen = false;
      for (let j = 0; j <= n; j++) {
        if (prev[j]) seen = true;
        if (seen) curr[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (prev[j - 1] && matchGlobSegment(pat, pathSegs[j - 1]!)) curr[j] = 1;
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

function isGitignored(rules: readonly GitignoreRule[], ignoreRel: string, isDir: boolean): boolean {
  if (!rules.length) return false;
  let ignored = false;
  const basename = ignoreRel.slice(ignoreRel.lastIndexOf('/') + 1);
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    let relToRule: string;
    if (!rule.baseRel) {
      relToRule = ignoreRel;
    } else if (ignoreRel.startsWith(`${rule.baseRel}/`)) {
      relToRule = ignoreRel.slice(rule.baseRel.length + 1);
    } else {
      continue;
    }
    const matched = rule.anchored
      ? matchPathSegments(rule.segments, relToRule.split('/'))
      : matchGlobSegment(rule.segments[0]!, basename);
    if (matched) ignored = !rule.negated;
  }
  return ignored;
}

/** Load `.gitignore` rules from ancestor directories between `baseRoot` and `startDir` (exclusive). */
function loadAncestorGitignoreRules(
  baseRoot: string,
  startDir: string,
): {rules: GitignoreRule[]; startIgnoreRel: string} {
  const rel = relative(baseRoot, startDir).replace(/\\/g, '/');
  if (!rel || rel === '.' || rel.startsWith('..')) {
    return {rules: [], startIgnoreRel: ''};
  }
  const parts = rel.split('/').filter(Boolean);
  const rules: GitignoreRule[] = [...loadGitignoreFile(baseRoot, '')];
  let currentAbs = baseRoot;
  let currentRel = '';
  for (let i = 0; i < parts.length - 1; i++) {
    currentAbs = join(currentAbs, parts[i]!);
    currentRel = currentRel ? `${currentRel}/${parts[i]!}` : parts[i]!;
    rules.push(...loadGitignoreFile(currentAbs, currentRel));
  }
  return {rules, startIgnoreRel: parts.join('/')};
}

interface WalkNode {
  absDir: string;
  ignoreRel: string;
  relDir: string;
  tier: 0 | 1 | 2;
  rules: readonly GitignoreRule[];
}

function collectCandidateFiles(
  workspace: WorkspaceRoot,
  root: ResolvedPath,
  resolvePath: (path: string) => ResolvedPath,
  canRead: (file: ResolvedPath) => boolean,
  signal?: AbortSignal,
): {files: ResolvedPath[]; walkCapped: boolean} {
  checkAbort(signal);
  if (root.kind === 'file') {
    if (!supportsStaticOutline(root.relative) || !canRead(root)) return {files: [], walkCapped: false};
    return {files: [root], walkCapped: false};
  }
  if (root.kind !== 'directory') return {files: [], walkCapped: false};

  const externalRoot = root.root !== workspace.root;
  const basePrefix = root.relative === '.' ? '' : root.relative.replace(/\/+$/, '');
  const ignoreBaseRoot = externalRoot ? root.root : workspace.root;
  const {rules: ancestorRules, startIgnoreRel} = loadAncestorGitignoreRules(ignoreBaseRoot, root.absolute);

  const queues: [WalkNode[], WalkNode[], WalkNode[]] = [[], [], []];
  const heads: [number, number, number] = [0, 0, 0];
  const resultsByTier: [ResolvedPath[], ResolvedPath[], ResolvedPath[]] = [[], [], []];

  queues[1].push({
    absDir: root.absolute,
    ignoreRel: startIgnoreRel,
    relDir: basePrefix,
    tier: 1,
    rules: ancestorRules,
  });

  let sourceVisited = 0;
  let nonSourceVisited = 0;
  let walkCapped = false;

  const dequeue = (): WalkNode | undefined => {
    for (let t = 0 as 0 | 1 | 2; t <= 2; t = (t + 1) as 0 | 1 | 2) {
      if (heads[t] < queues[t].length) {
        const node = queues[t][heads[t]++]!;
        return node;
      }
    }
    return undefined;
  };

  while (!walkCapped) {
    checkAbort(signal);
    const node = dequeue();
    if (!node) break;

    let entries;
    try {
      entries = readdirSync(node.absDir, {withFileTypes: true});
    } catch {
      continue;
    }

    const localRules = loadGitignoreFile(node.absDir, node.ignoreRel);
    const rules = localRules.length ? [...node.rules, ...localRules] : node.rules;

    entries.sort((a, b) => asciiCompare(a.name, b.name));

    for (const entry of entries) {
      checkAbort(signal);
      if (entry.isSymbolicLink()) continue;

      const absPath = join(node.absDir, entry.name);
      const rel = node.relDir ? `${node.relDir}/${entry.name}` : entry.name;
      const ignoreRel = node.ignoreRel ? `${node.ignoreRel}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (EXTRA_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        if (isGitignored(rules, ignoreRel, true)) continue;
        sourceVisited++;
        if (sourceVisited > REPO_MAP_LIMITS.maxWalkEntries) {
          walkCapped = true;
          break;
        }
        const nextTier = childTier(node.tier, entry.name);
        queues[nextTier].push({
          absDir: absPath,
          ignoreRel,
          relDir: rel,
          tier: nextTier,
          rules,
        });
        continue;
      }

      if (!entry.isFile()) continue;

      // Non-source files do not consume `maxWalkEntries` budget so asset-heavy trees never starve source roots.
      if (!supportsStaticOutline(entry.name)) {
        nonSourceVisited++;
        if (nonSourceVisited > MAX_NON_SOURCE_ENTRIES) {
          walkCapped = true;
          break;
        }
        continue;
      }

      if (isGitignored(rules, ignoreRel, false)) continue;

      sourceVisited++;
      if (sourceVisited > REPO_MAP_LIMITS.maxWalkEntries) {
        walkCapped = true;
        break;
      }

      let resolved: ResolvedPath;
      try {
        resolved = resolvePath(externalRoot ? absPath : rel);
      } catch {
        continue;
      }
      if (resolved.kind !== 'file' || !canRead(resolved)) continue;
      resultsByTier[node.tier].push(resolved);
    }
  }

  for (const tierList of resultsByTier) {
    tierList.sort((a, b) => asciiCompare(a.relative, b.relative));
  }
  const files = [...resultsByTier[0], ...resultsByTier[1], ...resultsByTier[2]];
  return {files, walkCapped};
}

function readSourceText(
  workspace: WorkspaceRoot,
  file: ResolvedPath,
  remainingBytes: number,
): {text: string; bytes: number} | null {
  const cap = Math.min(REPO_MAP_LIMITS.maxFileBytes, remainingBytes);
  if (cap <= 0) return null;
  try {
    const {bytes, size} = workspace.readBytes(file, cap);
    if (size > cap || bytes.length === 0 || looksBinary(bytes)) return null;
    const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);
    return {text, bytes: bytes.length};
  } catch {
    return null;
  }
}

function queryTokens(query?: string): string[] {
  return (query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesTokens(haystack: string, tokens: readonly string[]): boolean {
  if (!tokens.length) return true;
  const lower = haystack.toLowerCase();
  return tokens.every(token => lower.includes(token));
}

function shortKind(kind: StaticSymbol['kind']): string {
  switch (kind) {
    case 'Function':
      return 'fn';
    case 'Method':
      return 'method';
    case 'Interface':
      return 'iface';
    case 'Constant':
      return 'const';
    case 'Variable':
      return 'var';
    case 'Namespace':
      return 'ns';
    case 'Module':
      return 'mod';
    default:
      return kind.toLowerCase();
  }
}

function formatSymbolCompact(sym: StaticSymbol): string {
  const base = `${shortKind(sym.kind)} ${sym.name} :${sym.line}`;
  if (!sym.children?.length) return base;
  const kids = sym.children.slice(0, REPO_MAP_LIMITS.maxMethodsPerClass).map(child => `${child.name} :${child.line}`);
  const extra = sym.children.length > kids.length ? `, +${sym.children.length - kids.length}` : '';
  return `${base} [${kids.join(', ')}${extra}]`;
}

/**
 * Build a deterministic, bounded static symbol map for a directory or single file.
 * Runs completely in-process with zero subprocesses, respects `.gitignore`, prioritizes
 * source roots via BFS, and enforces per-file read authorization.
 */
export function buildRepoMap(options: StaticScanOptions): RepoMapResult {
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? REPO_MAP_LIMITS.maxFiles, REPO_MAP_LIMITS.maxFiles));
  const maxChars = Math.max(256, Math.min(options.maxChars ?? REPO_MAP_LIMITS.maxChars, REPO_MAP_LIMITS.maxChars));
  const tokens = queryTokens(options.query);
  const resolvePath = options.resolvePath ?? (p => options.workspace.resolve(p));
  const {files, walkCapped} = collectCandidateFiles(
    options.workspace,
    options.root,
    resolvePath,
    options.canRead,
    options.signal,
  );

  let remainingBytes: number = REPO_MAP_LIMITS.maxTotalBytes;
  let filesScanned = 0;
  let filesMatched = 0;
  let truncated = walkCapped;
  const entries: {relative: string; symbols: StaticSymbol[]; line: string}[] = [];

  for (const file of files) {
    checkAbort(options.signal);
    if (entries.length >= maxFiles) {
      truncated = true;
      break;
    }
    const source = readSourceText(options.workspace, file, remainingBytes);
    if (!source) continue;
    remainingBytes -= source.bytes;
    filesScanned++;

    const rawSymbols = extractFileOutline(source.text, file.relative);
    if (!rawSymbols.length) continue;

    let selected = rawSymbols;
    if (tokens.length > 0) {
      const pathMatched = matchesTokens(file.relative, tokens);
      if (!pathMatched) {
        selected = rawSymbols.filter(sym => {
          if (matchesTokens(`${file.relative} ${sym.name} ${sym.kind}`, tokens)) return true;
          return (
            sym.children?.some(child => matchesTokens(`${file.relative} ${sym.name}.${child.name}`, tokens)) ?? false
          );
        });
      }
      if (!selected.length) continue;
    }

    filesMatched++;
    const shown =
      selected.length <= REPO_MAP_LIMITS.maxSymbolsPerFile
        ? selected
        : [...selected.filter(sym => sym.exported), ...selected.filter(sym => !sym.exported)]
            .slice(0, REPO_MAP_LIMITS.maxSymbolsPerFile)
            .sort((a, b) => a.line - b.line);
    const omitted = selected.length - shown.length;
    const summary = shown.map(formatSymbolCompact).join(', ') + (omitted > 0 ? `, +${omitted} more` : '');
    entries.push({relative: file.relative, symbols: shown, line: `${file.relative}: ${summary}`});
  }

  if (!entries.length) {
    const scope = options.root.relative;
    const suffix = tokens.length ? ` matching "${options.query?.trim()}"` : '';
    return {
      content: `No symbols found in ${scope}${suffix} (${filesScanned} source files scanned).`,
      filesScanned,
      filesShown: 0,
      symbolsShown: 0,
      truncated,
    };
  }

  const lines: string[] = [];
  let charBudget = maxChars - 160; // Reserve space for header and optional truncation footer.
  let filesShown = 0;
  let symbolsShown = 0;

  for (const entry of entries) {
    const needed = entry.line.length + 1;
    if (lines.length > 0 && needed > charBudget) {
      truncated = true;
      break;
    }
    const line = entry.line.length > charBudget ? `${entry.line.slice(0, Math.max(32, charBudget - 1))}…` : entry.line;
    lines.push(line);
    charBudget -= line.length + 1;
    filesShown++;
    symbolsShown += entry.symbols.length;
  }

  const filterNote = tokens.length ? `, filter="${options.query?.trim()}"` : '';
  const header = `# Repo map (${options.root.relative}${filterNote}, ${filesShown} file${filesShown === 1 ? '' : 's'}, ${symbolsShown} symbols, static)`;
  const footer = truncated
    ? `... (truncated: showing ${filesShown}/${Math.max(filesMatched, files.length)} files; narrow path or pass query to inspect more)`
    : '';
  const content = [header, ...lines, ...(footer ? [footer] : [])].join('\n');

  return {content, filesScanned, filesShown, symbolsShown, truncated};
}

/**
 * Static workspace symbol search across a directory (or single file) matching `query`.
 * Produces lines matching LSP `workspaceSymbol` formatting: `path:line:col  Kind Name  signature`.
 */
export function searchStaticWorkspaceSymbols(options: StaticScanOptions): WorkspaceSymbolResult {
  const tokens = queryTokens(options.query);
  if (!tokens.length) return {lines: [], filesScanned: 0, truncated: false};

  const resolvePath = options.resolvePath ?? (p => options.workspace.resolve(p));
  const {files, walkCapped} = collectCandidateFiles(
    options.workspace,
    options.root,
    resolvePath,
    options.canRead,
    options.signal,
  );
  let remainingBytes: number = REPO_MAP_LIMITS.maxTotalBytes;
  let filesScanned = 0;
  let truncated = walkCapped;
  const lines: string[] = [];

  for (const file of files) {
    checkAbort(options.signal);
    if (lines.length >= REPO_MAP_LIMITS.maxWorkspaceSymbolResults) {
      truncated = true;
      break;
    }
    const source = readSourceText(options.workspace, file, remainingBytes);
    if (!source) continue;
    remainingBytes -= source.bytes;
    filesScanned++;

    const symbols = flattenSymbols(extractFileOutline(source.text, file.relative));
    for (const {symbol, qualifiedName} of symbols) {
      if (!matchesTokens(`${qualifiedName} ${symbol.kind}`, tokens)) continue;
      lines.push(
        `${file.relative}:${symbol.line}:${symbol.column}  ${symbol.kind} ${qualifiedName}${symbol.signature ? `  ${symbol.signature}` : ''}`,
      );
      if (lines.length >= REPO_MAP_LIMITS.maxWorkspaceSymbolResults) {
        truncated = true;
        break;
      }
    }
  }

  return {lines, filesScanned, truncated};
}
