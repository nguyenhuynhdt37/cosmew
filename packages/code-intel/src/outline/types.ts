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
  /** 1-based line number. */
  line: number;
  /** 1-based Unicode code-point column of the symbol name or declaration. */
  column: number;
  exported: boolean;
  /** Concise single-line declaration preview, bounded to <= 120 chars. */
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

/** Format symbols using the exact same `Kind Name :line` outline format as LSP `documentSymbol`. */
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

/** Flatten nested symbols (e.g. `Class.method`) for workspace symbol search. */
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
