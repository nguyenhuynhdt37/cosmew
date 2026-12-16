import type {ResolvedPath, WorkspaceRoot} from '@cosmew/workspace';
import {extractFileOutline} from '../outline/main';
import {flattenSymbols, type StaticSymbol} from '../outline/types';
import {REPO_MAP_LIMITS, checkAbort, collectCandidateFiles, readSourceText} from './file-collector';

export interface StaticScanOptions {
  workspace: WorkspaceRoot;
  root: ResolvedPath;
  /** Bộ phân giải đường dẫn tùy chọn hỗ trợ thêm thư mục làm việc; mặc định là `workspace.resolve`. */
  resolvePath?: (path: string) => ResolvedPath;
  /** Hàm kiểm tra quyền đọc cho từng tệp; tệp trả về false sẽ không bao giờ bị đọc. */
  canRead: (file: ResolvedPath) => boolean;
  /** Bộ lọc tùy chọn không phân biệt hoa/thường khớp theo đường dẫn và tên symbol. */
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
 * Xây dựng bản đồ symbol tĩnh tất định và có giới hạn cho một thư mục hoặc tệp đơn lẻ.
 * Chạy hoàn toàn trong tiến trình (không subprocess), tôn trọng `.gitignore`, ưu tiên
 * thư mục mã nguồn theo BFS và áp dụng kiểm tra quyền đọc cho từng tệp.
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
  let charBudget = maxChars - 160; // Chừa chỗ cho phần tiêu đề và chú thích cắt ngắn tùy chọn.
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
 * Tìm kiếm symbol tĩnh toàn workspace trên một thư mục (hoặc tệp đơn lẻ) khớp với `query`.
 * Tạo các dòng theo đúng định dạng LSP `workspaceSymbol`: `path:line:col  Kind Name  signature`.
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
