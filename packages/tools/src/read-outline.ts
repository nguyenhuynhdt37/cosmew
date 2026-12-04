import {extname} from 'node:path';

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.rb',
  '.php',
  '.swift',
]);

const MAX_SYMBOLS = 16;
const MAX_OUTLINE_BYTES = 900;

interface SymbolEntry {
  line: number;
  name: string;
  exported: boolean;
  priority: 0 | 1 | 2;
  source: string;
}

const EXPORT_DECL_RE =
  /^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?\s+|class\s+|abstract\s+class\s+|interface\s+|type\s+|enum\s+|const\s+|let\s+|var\s+|declare\s+(?:function|class|const|type|interface|enum)\s+)([A-Za-z_$][\w$]*)/;
const EXPORT_DEFAULT_ANON_RE = /^export\s+default\s+(?:async\s+)?(?:function\*?|class)\b/;
const RUST_PUB_RE =
  /^pub(?:\([^)]*\))?\s+(?:async\s+)?(?:unsafe\s+)?(?:fn|struct|enum|trait|type|const|static|mod)\s+([A-Za-z_]\w*)/;
const GO_EXPORT_RE = /^(?:func\s+(?:\([^)]+\)\s+)?|type\s+)([A-Z]\w*)\b/;
const OOP_PUBLIC_RE =
  /^(?:public|open)\s+(?:static\s+|final\s+|abstract\s+|async\s+|suspend\s+)*(?:class|interface|enum|struct|protocol|fun|fn|function|record)\s+([A-Za-z_]\w*)/;
const INTERNAL_DECL_RE =
  /^(?:async\s+)?(?:function\*?|abstract\s+class|class|interface|type|enum|def|async\s+def|fn|struct|trait|func|module)\s+([A-Za-z_$][\w$]*)/;
const CONST_CALLABLE_RE =
  /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\(|[A-Za-z_$][\w$]*\s*=>|function\b)/;

function matchExportedName(line: string, ext: string): string | undefined {
  const js = EXPORT_DECL_RE.exec(line);
  if (js) return js[1];
  if (EXPORT_DEFAULT_ANON_RE.test(line)) return 'default';
  if (ext === '.rs') return RUST_PUB_RE.exec(line)?.[1];
  if (ext === '.go') return GO_EXPORT_RE.exec(line)?.[1];
  return OOP_PUBLIC_RE.exec(line)?.[1];
}

function addEntry(selected: SymbolEntry[], candidate: SymbolEntry): void {
  if (selected.some(item => item.line === candidate.line)) return;
  selected.push(candidate);
}

/**
 * Summarize exported and key top-level declarations in the truncated tail of a source file when
 * reading from line 1. Keeps small or non-source files untouched and drops output if redacted.
 */
export function summarizeRemainingSymbols(
  path: string,
  lines: readonly string[],
  fromLine: number,
  redact: (text: string) => string = text => text,
): string {
  const ext = extname(path).toLowerCase();
  if (!SOURCE_EXTENSIONS.has(ext) || fromLine < 1 || fromLine > lines.length) return '';

  const exported: SymbolEntry[] = [];
  const internalDecls: SymbolEntry[] = [];
  const constBindings = new Map<string, SymbolEntry>();

  for (let index = fromLine - 1; index < lines.length; index++) {
    const rawLine = lines[index]!;
    if (!rawLine || /^\s/.test(rawLine)) continue;
    const line = rawLine.trimEnd();
    const lineNumber = index + 1;

    const exportedName = matchExportedName(line, ext);
    if (exportedName) {
      exported.push({line: lineNumber, name: exportedName, exported: true, priority: 0, source: line});
      continue;
    }

    const internalName = INTERNAL_DECL_RE.exec(line)?.[1];
    if (internalName) {
      internalDecls.push({line: lineNumber, name: internalName, exported: false, priority: 2, source: line});
      continue;
    }

    const constName = CONST_CALLABLE_RE.exec(line)?.[1];
    if (constName && !constBindings.has(constName)) {
      constBindings.set(constName, {line: lineNumber, name: constName, exported: false, priority: 1, source: line});
    }
  }

  const referencedConsts: SymbolEntry[] = [];
  if (constBindings.size > 0) {
    const seenNames = new Set<string>();
    const referrers = [...exported, ...internalDecls];
    for (const entry of referrers) {
      const rhsStart = entry.source.indexOf('=');
      const body = rhsStart >= 0 ? entry.source.slice(rhsStart + 1) : entry.source;
      for (const token of body.matchAll(/\b[A-Za-z_$][\w$]*\b/g)) {
        const name = token[0];
        if (name === entry.name || seenNames.has(name)) continue;
        const binding = constBindings.get(name);
        if (binding) {
          seenNames.add(name);
          referencedConsts.push(binding);
        }
      }
    }
  }

  const selected: SymbolEntry[] = [];
  for (const entry of exported) {
    if (selected.length >= MAX_SYMBOLS) break;
    addEntry(selected, entry);
  }
  for (const entry of referencedConsts) {
    if (selected.length >= MAX_SYMBOLS) break;
    addEntry(selected, entry);
  }
  for (const entry of internalDecls) {
    if (selected.length >= MAX_SYMBOLS) break;
    addEntry(selected, entry);
  }
  if (selected.length < MAX_SYMBOLS && constBindings.size > 0 && constBindings.size <= 12) {
    for (const entry of constBindings.values()) {
      if (selected.length >= MAX_SYMBOLS) break;
      addEntry(selected, entry);
    }
  }

  if (!selected.length) return '';
  selected.sort((a, b) => a.line - b.line);

  // Drop lower-priority entries first if the serialized symbol list would exceed the byte cap.
  const kept = [...selected];
  const format = (items: readonly SymbolEntry[]) =>
    items.map(item => `L${item.line} ${item.exported ? 'export ' : ''}${item.name}`).join(', ');
  while (kept.length > 1 && Buffer.byteLength(format(kept)) > MAX_OUTLINE_BYTES) {
    let dropIndex = -1;
    let worstPriority = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i]!.priority > worstPriority) {
        worstPriority = kept[i]!.priority;
        dropIndex = i;
      }
    }
    kept.splice(dropIndex === -1 ? kept.length - 1 : dropIndex, 1);
  }

  const list = format(kept);
  if (!list || Buffer.byteLength(list) > MAX_OUTLINE_BYTES) return '';
  const result = `; symbols in lines ${fromLine}–${lines.length}: ${list}`;
  return redact(result) === result ? result : '';
}
