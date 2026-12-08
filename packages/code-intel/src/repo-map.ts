import {readdirSync} from 'node:fs';
import {join} from 'node:path';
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
  'coverage',
  'out',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.venv',
  'venv',
]);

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

function asciiCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new FutrynError('CANCELLED');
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

  const results: ResolvedPath[] = [];
  let visited = 0;
  let walkCapped = false;
  const externalRoot = root.root !== workspace.root;
  const basePrefix = root.relative === '.' ? '' : root.relative.replace(/\/+$/, '');

  const walk = (absDir: string, relDir: string) => {
    checkAbort(signal);
    if (walkCapped) return;
    let entries;
    try {
      entries = readdirSync(absDir, {withFileTypes: true});
    } catch {
      return;
    }
    entries.sort((a, b) => asciiCompare(a.name, b.name));
    for (const entry of entries) {
      checkAbort(signal);
      visited++;
      if (visited > REPO_MAP_LIMITS.maxWalkEntries) {
        walkCapped = true;
        return;
      }
      if (entry.isSymbolicLink()) continue;
      const absPath = join(absDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (EXTRA_SKIP_DIRS.has(entry.name.toLowerCase())) continue;
        walk(absPath, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!supportsStaticOutline(entry.name)) continue;
      let resolved: ResolvedPath;
      try {
        resolved = resolvePath(externalRoot ? absPath : rel);
      } catch {
        continue;
      }
      if (resolved.kind !== 'file' || !canRead(resolved)) continue;
      results.push(resolved);
    }
  };

  walk(root.absolute, basePrefix);
  results.sort((a, b) => asciiCompare(a.relative, b.relative));
  return {files: results, walkCapped};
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
 * Runs completely in-process with zero subprocesses and enforces per-file read authorization.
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
