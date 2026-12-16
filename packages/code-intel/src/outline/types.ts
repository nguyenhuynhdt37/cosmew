import {extname} from 'node:path';

export type StaticSymbolKind =
  | 'Module'
  | 'Namespace'
  | 'Class'
  | 'Interface'
  | 'Struct'
  | 'Enum'
  | 'Type'
  | 'Trait'
  | 'Function'
  | 'Method'
  | 'Constant'
  | 'Variable';

export interface StaticSymbol {
  name: string;
  kind: StaticSymbolKind;
  /** Số thứ tự dòng tính từ 1. */
  line: number;
  /** Cột tính theo Unicode code point (bắt đầu từ 1) của tên symbol hoặc khai báo. */
  column: number;
  exported: boolean;
  /** Bản xem trước khai báo một dòng ngắn gọn, giới hạn <= 120 ký tự. */
  signature?: string;
  children?: StaticSymbol[];
}

export type OutlineLanguage =
  | 'ts'
  | 'python'
  | 'go'
  | 'rust'
  | 'c-like'
  | 'ruby'
  | 'php'
  | 'dart'
  | 'elixir'
  | 'scala'
  | 'zig'
  | 'lua'
  | 'shell'
  | 'sql'
  | 'sfc';

const EXTENSION_LANGUAGE: Readonly<Record<string, OutlineLanguage>> = {
  '.ts': 'ts',
  '.tsx': 'ts',
  '.mts': 'ts',
  '.cts': 'ts',
  '.js': 'ts',
  '.jsx': 'ts',
  '.mjs': 'ts',
  '.cjs': 'ts',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'c-like',
  '.kt': 'c-like',
  '.kts': 'c-like',
  '.cs': 'c-like',
  '.cpp': 'c-like',
  '.cc': 'c-like',
  '.cxx': 'c-like',
  '.c': 'c-like',
  '.h': 'c-like',
  '.hpp': 'c-like',
  '.hh': 'c-like',
  '.hxx': 'c-like',
  '.swift': 'c-like',
  '.rb': 'ruby',
  '.rake': 'ruby',
  '.gemspec': 'ruby',
  '.php': 'php',
  '.dart': 'dart',
  '.ex': 'elixir',
  '.exs': 'elixir',
  '.scala': 'scala',
  '.zig': 'zig',
  '.lua': 'lua',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.sql': 'sql',
  '.vue': 'sfc',
  '.svelte': 'sfc',
};

export function detectOutlineLanguage(filePath: string): OutlineLanguage | null {
  const ext = extname(filePath).toLowerCase();
  return Object.hasOwn(EXTENSION_LANGUAGE, ext) ? EXTENSION_LANGUAGE[ext]! : null;
}

export function supportsStaticOutline(filePath: string): boolean {
  return detectOutlineLanguage(filePath) !== null;
}

/** Định dạng symbol theo đúng mẫu outline `Kind Name :line` như LSP `documentSymbol`. */
export function formatDocumentOutline(symbols: readonly StaticSymbol[], maxLines = 500): string[] {
  const out: string[] = [];
  const visit = (items: readonly StaticSymbol[], depth: number) => {
    for (const symbol of items) {
      if (out.length >= maxLines) return;
      out.push(`${'  '.repeat(depth)}${symbol.kind} ${symbol.name} :${symbol.line}`);
      if (symbol.children?.length) visit(symbol.children, depth + 1);
    }
  };
  visit(symbols, 0);
  return out;
}

/** Làm phẳng các symbol lồng nhau (vd `Class.method`) phục vụ tìm kiếm symbol toàn workspace. */
export function flattenSymbols(
  symbols: readonly StaticSymbol[],
  prefix = '',
): {symbol: StaticSymbol; qualifiedName: string}[] {
  const out: {symbol: StaticSymbol; qualifiedName: string}[] = [];
  for (const symbol of symbols) {
    const qualifiedName = prefix ? `${prefix}.${symbol.name}` : symbol.name;
    out.push({symbol, qualifiedName});
    if (symbol.children?.length) {
      const childPrefix =
        symbol.kind === 'Module' && symbol.name.startsWith('impl ') ? symbol.name.slice(5) : symbol.name;
      out.push(...flattenSymbols(symbol.children, childPrefix));
    }
  }
  return out;
}
