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

export type OutlineLanguage = 'ts' | 'python' | 'go' | 'rust' | 'c-like';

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
  '.swift': 'c-like',
};

const MAX_SIGNATURE_CHARS = 120;
const MAX_LINE_SCAN_CHARS = 4096;

const CONTROL_KEYWORDS = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'catch',
  'try',
  'finally',
  'return',
  'throw',
  'new',
  'super',
  'typeof',
  'instanceof',
  'delete',
  'void',
  'await',
  'yield',
  'import',
  'export',
  'from',
  'default',
  'in',
  'of',
  'break',
  'continue',
  'with',
  'debugger',
  'static',
  'constructor',
]);

export function detectOutlineLanguage(filePath: string): OutlineLanguage | null {
  const ext = extname(filePath).toLowerCase();
  return Object.hasOwn(EXTENSION_LANGUAGE, ext) ? EXTENSION_LANGUAGE[ext]! : null;
}

export function supportsStaticOutline(filePath: string): boolean {
  return detectOutlineLanguage(filePath) !== null;
}

function compactSignature(line: string): string {
  const trimmed = line.trim().replace(/\s+/g, ' ');
  return trimmed.length <= MAX_SIGNATURE_CHARS ? trimmed : `${trimmed.slice(0, MAX_SIGNATURE_CHARS - 1)}…`;
}

function codePointColumnOf(line: string, name: string): number {
  const idx = line.indexOf(name);
  if (idx < 0) return 1;
  return [...line.slice(0, idx)].length + 1;
}

interface BraceScanResult {
  /** Line content outside comments and strings, used solely for brace depth counting. */
  braceDelta: number;
  inBlockComment: boolean;
  /** Cleaned code segment with leading/trailing comments stripped for declaration matching. */
  code: string;
}

/**
 * Single-pass O(n) line scanner for C-family / TS / Go / Rust syntax.
 * Strips line & block comments while tracking `{}` depth outside strings and comments.
 */
function scanCStyleLine(
  rawLine: string,
  startInBlockComment: boolean,
  allowBacktickTemplate: boolean,
): BraceScanResult {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  let inBlockComment = startInBlockComment;
  let quote: string | null = null;
  let braceDelta = 0;
  let code = '';

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1];

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }

    if (quote !== null) {
      if (ch === '\\' && quote !== '`') {
        i++;
        continue;
      }
      if (ch === '\\' && quote === '`') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }

    if (ch === '/' && next === '/') break;
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'" || (allowBacktickTemplate && ch === '`')) {
      quote = ch;
      code += ch;
      continue;
    }
    if (ch === '{') braceDelta++;
    else if (ch === '}') braceDelta--;
    code += ch;
  }

  return {braceDelta, inBlockComment, code: code.trim()};
}

function extractTsOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  let depth = 0;
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const scanned = scanCStyleLine(raw, inBlockComment, true);
    inBlockComment = scanned.inBlockComment;
    const code = scanned.code;

    // Pop any class/namespace containers that closed on or before this line.
    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    if (code) {
      const activeContainer = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atTopLevel =
        startDepth === 0 || (activeContainer?.symbol.kind === 'Namespace' && startDepth === activeContainer.bodyDepth);

      if (atTopLevel) {
        const decl = matchTsTopLevel(code, raw, i + 1);
        if (decl) {
          if (activeContainer && activeContainer.symbol.kind === 'Namespace') {
            (activeContainer.symbol.children ??= []).push(decl);
          } else {
            root.push(decl);
          }
          if ((decl.kind === 'Class' || decl.kind === 'Namespace') && scanned.braceDelta > 0) {
            containers.push({symbol: decl, bodyDepth: startDepth + 1});
          }
        }
      } else if (
        activeContainer &&
        activeContainer.symbol.kind === 'Class' &&
        startDepth === activeContainer.bodyDepth
      ) {
        const member = matchTsClassMember(code, raw, i + 1);
        if (member) {
          (activeContainer.symbol.children ??= []).push(member);
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function matchTsTopLevel(code: string, raw: string, line: number): StaticSymbol | null {
  const exported = /^export\s+/.test(code);
  const body = code.replace(/^export\s+(?:default\s+)?/, '').replace(/^declare\s+/, '');

  const fnMatch = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(body);
  if (fnMatch) {
    return {
      name: fnMatch[1]!,
      kind: 'Function',
      line,
      column: codePointColumnOf(raw, fnMatch[1]!),
      exported,
      signature: compactSignature(raw),
    };
  }

  const classMatch = /^(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(body);
  if (classMatch) {
    return {
      name: classMatch[1]!,
      kind: 'Class',
      line,
      column: codePointColumnOf(raw, classMatch[1]!),
      exported,
      signature: compactSignature(raw),
    };
  }

  const ifaceMatch = /^interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(body);
  if (ifaceMatch) {
    return {
      name: ifaceMatch[1]!,
      kind: 'Interface',
      line,
      column: codePointColumnOf(raw, ifaceMatch[1]!),
      exported,
      signature: compactSignature(raw),
    };
  }

  const typeMatch = /^type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]{0,120}>)?\s*=/.exec(body);
  if (typeMatch) {
    return {
      name: typeMatch[1]!,
      kind: 'Type',
      line,
      column: codePointColumnOf(raw, typeMatch[1]!),
      exported,
      signature: compactSignature(raw),
    };
  }

  const enumMatch = /^(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(body);
  if (enumMatch) {
    return {
      name: enumMatch[1]!,
      kind: 'Enum',
      line,
      column: codePointColumnOf(raw, enumMatch[1]!),
      exported,
      signature: compactSignature(raw),
    };
  }

  const nsMatch = /^(?:namespace|module)\s+([A-Za-z_$][A-Za-z0-9_$.]*)/.exec(body);
  if (nsMatch) {
    return {
      name: nsMatch[1]!,
      kind: 'Namespace',
      line,
      column: codePointColumnOf(raw, nsMatch[1]!),
      exported,
      signature: compactSignature(raw),
    };
  }

  // Variable / arrow-function declarations: capture exported symbols and top-level arrow functions.
  const varMatch = /^(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b(.*)$/.exec(body);
  if (varMatch) {
    const keyword = varMatch[1]!;
    const name = varMatch[2]!;
    const rest = varMatch[3] ?? '';
    const isFn = /=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>|=\s*(?:async\s+)?function\b/.test(rest);
    if (isFn) {
      return {
        name,
        kind: 'Function',
        line,
        column: codePointColumnOf(raw, name),
        exported,
        signature: compactSignature(raw),
      };
    }
    if (exported) {
      return {
        name,
        kind: keyword === 'const' ? 'Constant' : 'Variable',
        line,
        column: codePointColumnOf(raw, name),
        exported: true,
        signature: compactSignature(raw),
      };
    }
  }

  return null;
}

function matchTsClassMember(code: string, raw: string, line: number): StaticSymbol | null {
  if (code.startsWith('}') || code.startsWith('{') || code.startsWith('@')) return null;
  const cleaned = code.replace(
    /^(?:(?:public|private|protected|static|readonly|abstract|override|declare|async)\s+)*(?:(?:get|set)\s+)?/,
    '',
  );
  const methodMatch = /^([A-Za-z_$#][A-Za-z0-9_$]*)\s*(?:<[^>]{0,80}>)?\s*\(/.exec(cleaned);
  if (!methodMatch) return null;
  const name = methodMatch[1]!;
  if (CONTROL_KEYWORDS.has(name)) return null;
  return {
    name,
    kind: 'Method',
    line,
    column: codePointColumnOf(raw, name),
    exported: !code.startsWith('private ') && !name.startsWith('#'),
    signature: compactSignature(raw),
  };
}

function extractPythonOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const classes: {symbol: StaticSymbol; indent: number}[] = [];
  let tripleQuote: '"""' | "'''" | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (tripleQuote) {
      if (trimmed.includes(tripleQuote)) tripleQuote = null;
      continue;
    }
    if (trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('"""') || trimmed.startsWith("'''")) {
      const marker: '"""' | "'''" = trimmed.startsWith('"""') ? '"""' : "'''";
      const rest = trimmed.slice(3);
      if (!rest.includes(marker)) tripleQuote = marker;
      continue;
    }

    const indent = raw.length - raw.trimStart().length;
    while (classes.length > 0 && indent <= classes[classes.length - 1]!.indent) {
      classes.pop();
    }

    const classMatch = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
    if (classMatch) {
      const name = classMatch[1]!;
      const sym: StaticSymbol = {
        name,
        kind: 'Class',
        line: i + 1,
        column: codePointColumnOf(raw, name),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (classes.length > 0) (classes[classes.length - 1]!.symbol.children ??= []).push(sym);
      else root.push(sym);
      classes.push({symbol: sym, indent});
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(trimmed);
    if (defMatch) {
      const name = defMatch[1]!;
      const inClass = classes.length > 0;
      const sym: StaticSymbol = {
        name,
        kind: inClass ? 'Method' : 'Function',
        line: i + 1,
        column: codePointColumnOf(raw, name),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (inClass) (classes[classes.length - 1]!.symbol.children ??= []).push(sym);
      else if (indent === 0) root.push(sym);
      continue;
    }

    if (indent === 0) {
      const constMatch = /^([A-Z][A-Z0-9_]{1,63})\s*(?::[^=]{1,60})?=/.exec(trimmed);
      if (constMatch) {
        const name = constMatch[1]!;
        root.push({
          name,
          kind: 'Constant',
          line: i + 1,
          column: codePointColumnOf(raw, name),
          exported: true,
          signature: compactSignature(raw),
        });
      }
    }
  }

  return root;
}

function extractGoOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  let depth = 0;
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const scanned = scanCStyleLine(raw, inBlockComment, true);
    inBlockComment = scanned.inBlockComment;
    const code = scanned.code;

    if (startDepth === 0 && code) {
      const methodMatch = /^func\s*\([^)]{1,80}\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(code);
      if (methodMatch) {
        const name = methodMatch[1]!;
        root.push({
          name,
          kind: 'Method',
          line: i + 1,
          column: codePointColumnOf(raw, name),
          exported: /^[A-Z]/.test(name),
          signature: compactSignature(raw),
        });
      } else {
        const fnMatch = /^func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]{0,80}\])?\s*\(/.exec(code);
        if (fnMatch) {
          const name = fnMatch[1]!;
          root.push({
            name,
            kind: 'Function',
            line: i + 1,
            column: codePointColumnOf(raw, name),
            exported: /^[A-Z]/.test(name),
            signature: compactSignature(raw),
          });
        } else {
          const typeMatch = /^type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]{0,80}\])?\s+(\S+)/.exec(code);
          if (typeMatch) {
            const name = typeMatch[1]!;
            const next = typeMatch[2]!;
            const kind: StaticSymbolKind =
              next === 'struct' || next.startsWith('struct{')
                ? 'Struct'
                : next === 'interface' || next.startsWith('interface{')
                  ? 'Interface'
                  : 'Type';
            root.push({
              name,
              kind,
              line: i + 1,
              column: codePointColumnOf(raw, name),
              exported: /^[A-Z]/.test(name),
              signature: compactSignature(raw),
            });
          } else {
            const valMatch = /^(const|var)\s+([A-Z][A-Za-z0-9_]*)\b/.exec(code);
            if (valMatch) {
              const name = valMatch[2]!;
              root.push({
                name,
                kind: valMatch[1] === 'const' ? 'Constant' : 'Variable',
                line: i + 1,
                column: codePointColumnOf(raw, name),
                exported: true,
                signature: compactSignature(raw),
              });
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
  }

  return root;
}

function extractRustOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  let depth = 0;
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const scanned = scanCStyleLine(raw, inBlockComment, false);
    inBlockComment = scanned.inBlockComment;
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    if (code) {
      const exported = /^pub(?:\([^)]{0,40}\))?\s+/.test(code);
      const body = code.replace(/^pub(?:\([^)]{0,40}\))?\s+/, '');
      const activeContainer = containers.length > 0 ? containers[containers.length - 1]! : undefined;

      if (startDepth === 0) {
        const implMatch =
          /^impl(?:<[^>]{0,80}>)?\s+(?:[A-Za-z0-9_:<>,\s]{1,80}\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(body);
        if (implMatch && scanned.braceDelta > 0) {
          const name = implMatch[1]!;
          const implSym: StaticSymbol = {
            name: `impl ${name}`,
            kind: 'Module',
            line: i + 1,
            column: codePointColumnOf(raw, name),
            exported: false,
            signature: compactSignature(raw),
          };
          root.push(implSym);
          containers.push({symbol: implSym, bodyDepth: startDepth + 1});
        } else {
          const fnMatch = /^(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
            body,
          );
          if (fnMatch) {
            root.push({
              name: fnMatch[1]!,
              kind: 'Function',
              line: i + 1,
              column: codePointColumnOf(raw, fnMatch[1]!),
              exported,
              signature: compactSignature(raw),
            });
          } else {
            const itemMatch = /^(struct|enum|trait|type|mod|const)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(body);
            if (itemMatch) {
              const kw = itemMatch[1]!;
              const name = itemMatch[2]!;
              const kind: StaticSymbolKind =
                kw === 'struct'
                  ? 'Struct'
                  : kw === 'enum'
                    ? 'Enum'
                    : kw === 'trait'
                      ? 'Trait'
                      : kw === 'type'
                        ? 'Type'
                        : kw === 'mod'
                          ? 'Module'
                          : 'Constant';
              const sym: StaticSymbol = {
                name,
                kind,
                line: i + 1,
                column: codePointColumnOf(raw, name),
                exported,
                signature: compactSignature(raw),
              };
              root.push(sym);
              if (kw === 'trait' && scanned.braceDelta > 0) {
                containers.push({symbol: sym, bodyDepth: startDepth + 1});
              }
            }
          }
        }
      } else if (activeContainer && startDepth === activeContainer.bodyDepth) {
        const fnMatch = /^(?:(?:async|unsafe|const)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(body);
        if (fnMatch) {
          (activeContainer.symbol.children ??= []).push({
            name: fnMatch[1]!,
            kind: 'Method',
            line: i + 1,
            column: codePointColumnOf(raw, fnMatch[1]!),
            exported,
            signature: compactSignature(raw),
          });
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

function extractCLikeOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  let depth = 0;
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const scanned = scanCStyleLine(raw, inBlockComment, false);
    inBlockComment = scanned.inBlockComment;
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    if (code && !code.startsWith('#') && !code.startsWith('@')) {
      const exported = /^(?:public|export|open)\s+/.test(code);
      const body = code.replace(
        /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|virtual|override|async|extern|inline|constexpr|open|data|readonly)\s+)+/,
        '',
      );
      const typeMatch = /^(class|interface|struct|enum|record|protocol)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(body);
      if (typeMatch) {
        const kw = typeMatch[1]!;
        const name = typeMatch[2]!;
        const kind: StaticSymbolKind =
          kw === 'interface' || kw === 'protocol'
            ? 'Interface'
            : kw === 'struct'
              ? 'Struct'
              : kw === 'enum'
                ? 'Enum'
                : 'Class';
        const sym: StaticSymbol = {
          name,
          kind,
          line: i + 1,
          column: codePointColumnOf(raw, name),
          exported,
          signature: compactSignature(raw),
        };
        if (containers.length > 0) (containers[containers.length - 1]!.symbol.children ??= []).push(sym);
        else root.push(sym);
        if (scanned.braceDelta > 0) containers.push({symbol: sym, bodyDepth: startDepth + 1});
      } else {
        const fnMatch =
          /^(?:func\s+|fun\s+|[A-Za-z_][A-Za-z0-9_<>,[\]*&:?.\s]{0,60}\s+)([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(body);
        if (fnMatch) {
          const name = fnMatch[1]!;
          if (!CONTROL_KEYWORDS.has(name)) {
            const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
            if (active && startDepth === active.bodyDepth) {
              (active.symbol.children ??= []).push({
                name,
                kind: 'Method',
                line: i + 1,
                column: codePointColumnOf(raw, name),
                exported,
                signature: compactSignature(raw),
              });
            } else if (startDepth === 0) {
              root.push({
                name,
                kind: 'Function',
                line: i + 1,
                column: codePointColumnOf(raw, name),
                exported,
                signature: compactSignature(raw),
              });
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

/**
 * Extract top-level and class-scoped symbol declarations from source text without launching any
 * external subprocess. Output order strictly follows source line order and is 100% deterministic.
 */
export function extractFileOutline(text: string, filePath: string): StaticSymbol[] {
  const lang = detectOutlineLanguage(filePath);
  if (!lang || !text) return [];
  switch (lang) {
    case 'ts':
      return extractTsOutline(text);
    case 'python':
      return extractPythonOutline(text);
    case 'go':
      return extractGoOutline(text);
    case 'rust':
      return extractRustOutline(text);
    case 'c-like':
      return extractCLikeOutline(text);
  }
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
