import {createCStyleState, scanCStyleLine} from '../c-style-scanner';
import {advancePendingContainer, registerContainer, type PendingContainer} from '../container-tracker';
import {CONTROL_KEYWORDS, columnOfGroup, compactSignature, stripHashCommentsAndStrings} from '../text-utils';
import type {StaticSymbol, StaticSymbolKind} from '../types';

export function extractRubyOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const blockStack: {symbol?: StaticSymbol}[] = [];
  let inBlockDoc = false;

  const currentContainer = (): StaticSymbol | undefined => {
    for (let j = blockStack.length - 1; j >= 0; j--) {
      if (blockStack[j]!.symbol) return blockStack[j]!.symbol;
    }
    return undefined;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    if (inBlockDoc) {
      if (/^=end(?:\s|$)/.test(raw)) inBlockDoc = false;
      continue;
    }
    if (/^=begin(?:\s|$)/.test(raw)) {
      inBlockDoc = true;
      continue;
    }

    const {code, rawOffsets} = stripHashCommentsAndStrings(raw);
    if (!code) continue;

    if (/^end\b/.test(code)) {
      blockStack.pop();
      continue;
    }

    const endsOnSameLine = /;\s*end\b/.test(code) || /\bend\s*$/.test(code);
    const parent = currentContainer();

    const modMatch = /^module\s+([A-Z][A-Za-z0-9_:]*)/d.exec(code);
    if (modMatch) {
      const sym: StaticSymbol = {
        name: modMatch[1]!,
        kind: 'Module',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, modMatch, 1),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (!endsOnSameLine) blockStack.push({symbol: sym});
      continue;
    }

    const classMatch = /^class\s+([A-Z][A-Za-z0-9_:]*)/d.exec(code);
    if (classMatch) {
      const sym: StaticSymbol = {
        name: classMatch[1]!,
        kind: 'Class',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, classMatch, 1),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (!endsOnSameLine) blockStack.push({symbol: sym});
      continue;
    }

    const defMatch = /^def\s+(?:self\.)?([A-Za-z_][A-Za-z0-9_?!]*=?)/d.exec(code);
    if (defMatch) {
      const name = defMatch[1]!;
      const sym: StaticSymbol = {
        name,
        kind: parent ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, defMatch, 1),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      // Endless Ruby 3 method `def foo = expr` or single-line `def foo; end` does not push a block;
      // setters `def foo=(val)` still open a standard block closed by `end`.
      const endless =
        /^def\s+(?:self\.)?[A-Za-z_][A-Za-z0-9_?!]*(?:\([^)]*\)\s*|\s+)=(?!=)/.test(code) &&
        !/^def\s+(?:self\.)?[A-Za-z_][A-Za-z0-9_?!]*=\s*\(/.test(code);
      if (!endsOnSameLine && !endless) blockStack.push({});
      continue;
    }

    if (!parent || blockStack.length === 1) {
      const constMatch = /^([A-Z][A-Z0-9_]{1,63})\s*=(?!=)/d.exec(code);
      if (constMatch) {
        const sym: StaticSymbol = {
          name: constMatch[1]!,
          kind: 'Constant',
          line: i + 1,
          column: columnOfGroup(raw, rawOffsets, 0, constMatch, 1),
          exported: true,
          signature: compactSignature(raw),
        };
        if (parent) (parent.children ??= []).push(sym);
        else root.push(sym);
        continue;
      }
    }

    // Track non-symbol `end`-terminated blocks (`if`, `unless`, `case`, `while`, `until`, `for`, `begin`, `do`).
    if (!endsOnSameLine) {
      if (
        /^(?:if|unless|case|while|until|for|begin)\b/.test(code) ||
        /\bdo(?:\s*\|[^|]*\|)?\s*$/.test(code) ||
        /=\s*(?:if|unless|case|begin)\b/.test(code)
      ) {
        blockStack.push({});
      }
    }
  }

  return root;
}

export function extractPhpOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;
  const hasPhpTag = /<\?(?:php|=|\s|$)/i.test(text);
  let inPhp = !hasPhpTag;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    let effective = raw;
    if (hasPhpTag) {
      if (!inPhp) {
        const openIdx = raw.search(/<\?(?:php|=)?/i);
        if (openIdx < 0) continue;
        const openTag = /^<\?(?:php|=)?/i.exec(raw.slice(openIdx))![0]!;
        inPhp = true;
        effective = ' '.repeat(openIdx + openTag.length) + raw.slice(openIdx + openTag.length);
      }
      const closeIdx = effective.indexOf('?>');
      if (closeIdx >= 0) {
        effective = effective.slice(0, closeIdx);
        inPhp = false;
      }
    }

    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(effective, state, 'php');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const inNamespace = active?.symbol.kind === 'Namespace' && startDepth === active.bodyDepth;
      const atTopLevel = startDepth === 0 || inNamespace;

      const nsMatch = /^namespace\s+([A-Za-z_][A-Za-z0-9_\\]*)/d.exec(code);
      if (nsMatch && startDepth === 0) {
        const sym: StaticSymbol = {
          name: nsMatch[1]!,
          kind: 'Namespace',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, 0, nsMatch, 1),
          exported: true,
          signature: compactSignature(raw),
        };
        root.push(sym);
        pending = registerContainer(containers, sym, startDepth, scanned);
      } else {
        const modMatch = /^(?:(?:public|protected|private|static|abstract|final|readonly)\s+)*/.exec(code);
        const bodyOffset = modMatch ? modMatch[0]!.length : 0;
        const body = code.slice(bodyOffset);
        const isPrivate = /\bprivate\b/.test(code.slice(0, bodyOffset));

        const typeMatch = /^(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
        if (typeMatch && atTopLevel) {
          const kw = typeMatch[1]!;
          const kind: StaticSymbolKind =
            kw === 'interface' ? 'Interface' : kw === 'trait' ? 'Trait' : kw === 'enum' ? 'Enum' : 'Class';
          const sym: StaticSymbol = {
            name: typeMatch[2]!,
            kind,
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
            exported: true,
            signature: compactSignature(raw),
          };
          if (inNamespace && active) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
          pending = registerContainer(containers, sym, startDepth, scanned);
        } else {
          const fnMatch = /^function\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/d.exec(body);
          if (fnMatch) {
            if (active && active.symbol.kind !== 'Namespace' && startDepth === active.bodyDepth) {
              (active.symbol.children ??= []).push({
                name: fnMatch[1]!,
                kind: 'Method',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
                exported: !isPrivate,
                signature: compactSignature(raw),
              });
            } else if (atTopLevel) {
              const sym: StaticSymbol = {
                name: fnMatch[1]!,
                kind: 'Function',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
                exported: true,
                signature: compactSignature(raw),
              };
              if (inNamespace && active) (active.symbol.children ??= []).push(sym);
              else root.push(sym);
            }
          } else if (atTopLevel) {
            const constMatch = /^const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/d.exec(body);
            if (constMatch) {
              const sym: StaticSymbol = {
                name: constMatch[1]!,
                kind: 'Constant',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, constMatch, 1),
                exported: true,
                signature: compactSignature(raw),
              };
              if (inNamespace && active) (active.symbol.children ??= []).push(sym);
              else root.push(sym);
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
    while (containers.length > 0 && depth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }
  }

  return root;
}

export function extractShellOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  let heredocEnd: string | null = null;
  let heredocStripTabs = false;
  let braceDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    if (heredocEnd !== null) {
      const candidate = heredocStripTabs ? raw.replace(/^\t+/, '') : raw;
      if (candidate === heredocEnd) {
        heredocEnd = null;
        heredocStripTabs = false;
      }
      continue;
    }

    const {code, rawOffsets} = stripHashCommentsAndStrings(raw);
    if (!code) continue;

    // Detect heredoc opener (`<<EOF`, `<<- 'EOF'`, `<<"EOF"`). Ignore `<<<` here-strings.
    const hdMatch = /<<(-)?(?!<)\s*['"]?([A-Za-z_][A-Za-z0-9_-]*)['"]?/.exec(raw.replace(/#.*$/, ''));
    if (hdMatch) {
      heredocStripTabs = hdMatch[1] === '-';
      heredocEnd = hdMatch[2]!;
    }

    if (braceDepth === 0) {
      const kwFn = /^function\s+([A-Za-z_][A-Za-z0-9_:-]*)\s*(?:\(\s*\))?\s*(?:\{|$)/d.exec(code);
      if (kwFn) {
        const name = kwFn[1]!;
        root.push({
          name,
          kind: 'Function',
          line: i + 1,
          column: columnOfGroup(raw, rawOffsets, 0, kwFn, 1),
          exported: !name.startsWith('_'),
          signature: compactSignature(raw),
        });
      } else {
        const posixFn = /^([A-Za-z_][A-Za-z0-9_:-]*)\s*\(\s*\)\s*(?:\{|$)/d.exec(code);
        if (posixFn && !CONTROL_KEYWORDS.has(posixFn[1]!)) {
          const name = posixFn[1]!;
          root.push({
            name,
            kind: 'Function',
            line: i + 1,
            column: columnOfGroup(raw, rawOffsets, 0, posixFn, 1),
            exported: !name.startsWith('_'),
            signature: compactSignature(raw),
          });
        } else {
          const exportMatch = /^(export|readonly)\s+([A-Za-z_][A-Za-z0-9_]*)=/d.exec(code);
          if (exportMatch) {
            const name = exportMatch[2]!;
            root.push({
              name,
              kind: exportMatch[1] === 'readonly' || /^[A-Z][A-Z0-9_]+$/.test(name) ? 'Constant' : 'Variable',
              line: i + 1,
              column: columnOfGroup(raw, rawOffsets, 0, exportMatch, 2),
              exported: true,
              signature: compactSignature(raw),
            });
          }
        }
      }
    }

    for (let k = 0; k < code.length; k++) {
      if (code[k] === '{' && (k === 0 || code[k - 1] !== '$')) braceDepth++;
      else if (code[k] === '}' && braceDepth > 0) braceDepth--;
    }
  }

  return root;
}
