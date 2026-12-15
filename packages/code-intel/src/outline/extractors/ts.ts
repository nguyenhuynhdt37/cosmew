import {createCStyleState, scanCStyleLine} from '../c-style-scanner';
import {advancePendingContainer, registerContainer, type PendingContainer} from '../container-tracker';
import {CONTROL_KEYWORDS, columnOfGroup, compactSignature, isIdentChar} from '../text-utils';
import type {StaticSymbol} from '../types';

/**
 * Linear-time O(n) check whether the remainder after `const|let|var <name>` initializes a
 * function or arrow function (handles type annotations, nested default calls, generics, return types).
 */
function isTsFunctionInitializer(rest: string): boolean {
  let i = 0;
  const len = rest.length;
  const skipWs = () => {
    while (i < len && (rest[i] === ' ' || rest[i] === '\t')) i++;
  };

  skipWs();
  // Optional `: TypeAnnotation` before `=`
  if (rest[i] === ':') {
    i++;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let angle = 0;
    while (i < len) {
      const ch = rest[i]!;
      const next = rest[i + 1];
      if (ch === '(') paren++;
      else if (ch === ')' && paren > 0) paren--;
      else if (ch === '[') bracket++;
      else if (ch === ']' && bracket > 0) bracket--;
      else if (ch === '{') brace++;
      else if (ch === '}' && brace > 0) brace--;
      else if (ch === '<') angle++;
      else if (ch === '>' && rest[i - 1] !== '=' && angle > 0) angle--;
      else if (paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
        if (ch === '=' && next !== '>' && next !== '=') break;
        if (ch === ';') return false;
      }
      i++;
    }
  }

  skipWs();
  if (rest[i] !== '=' || rest[i + 1] === '=' || rest[i + 1] === '>') return false;
  i++;
  skipWs();

  if (rest.startsWith('async', i) && !isIdentChar(rest[i + 5])) {
    i += 5;
    skipWs();
  }

  if (rest.startsWith('function', i) && !isIdentChar(rest[i + 8])) return true;

  // Optional generic parameters `<T, U = ...>` before `(`
  if (rest[i] === '<') {
    let angle = 1;
    let j = i + 1;
    while (j < len && angle > 0) {
      const ch = rest[j]!;
      if (ch === '<') angle++;
      else if (ch === '>' && rest[j - 1] !== '=') angle--;
      else if (ch === ';') return false;
      j++;
    }
    if (angle === 0) {
      i = j;
      skipWs();
    }
  }

  // Parameter list `(...)` followed by optional `: ReturnType` and `=>`
  if (rest[i] === '(') {
    let paren = 1;
    i++;
    while (i < len && paren > 0) {
      const ch = rest[i]!;
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      i++;
    }
    if (paren !== 0) return false;
    skipWs();
    if (rest[i] === ':') {
      i++;
      let p = 0;
      let b = 0;
      let br = 0;
      let a = 0;
      while (i < len) {
        const ch = rest[i]!;
        const next = rest[i + 1];
        if (p === 0 && b === 0 && br === 0 && a === 0) {
          if (ch === '=' && next === '>') return true;
          if (ch === ';') return false;
        }
        if (ch === '(') p++;
        else if (ch === ')' && p > 0) p--;
        else if (ch === '[') b++;
        else if (ch === ']' && b > 0) b--;
        else if (ch === '{') br++;
        else if (ch === '}' && br > 0) br--;
        else if (ch === '<') a++;
        else if (ch === '>' && rest[i - 1] !== '=' && a > 0) a--;
        i++;
      }
      return false;
    }
    return rest[i] === '=' && rest[i + 1] === '>';
  }

  // Single unparenthesized parameter `x => ...`
  if (i < len && /[A-Za-z_$]/.test(rest[i]!)) {
    while (i < len && /[A-Za-z0-9_$]/.test(rest[i]!)) i++;
    skipWs();
    return rest[i] === '=' && rest[i + 1] === '>';
  }

  return false;
}

export function extractTsOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const containers: {symbol: StaticSymbol; bodyDepth: number}[] = [];
  const state = createCStyleState();
  let pending: PendingContainer | null = null;
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'ts');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const activeContainer = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atTopLevel =
        startDepth === 0 || (activeContainer?.symbol.kind === 'Namespace' && startDepth === activeContainer.bodyDepth);

      if (atTopLevel) {
        const decl = matchTsTopLevel(code, raw, scanned.rawOffsets, i + 1);
        if (decl) {
          if (activeContainer && activeContainer.symbol.kind === 'Namespace') {
            (activeContainer.symbol.children ??= []).push(decl);
          } else {
            root.push(decl);
          }
          if (decl.kind === 'Class' || decl.kind === 'Namespace') {
            pending = registerContainer(containers, decl, startDepth, scanned);
          }
        }
      } else if (
        activeContainer &&
        activeContainer.symbol.kind === 'Class' &&
        startDepth === activeContainer.bodyDepth
      ) {
        const member = matchTsClassMember(code, raw, scanned.rawOffsets, i + 1);
        if (member) {
          (activeContainer.symbol.children ??= []).push(member);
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

function matchTsTopLevel(code: string, raw: string, rawOffsets: readonly number[], line: number): StaticSymbol | null {
  const exported = /^export\s+/.test(code);
  const prefixMatch = /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?/.exec(code);
  const bodyOffset = prefixMatch ? prefixMatch[0]!.length : 0;
  const body = code.slice(bodyOffset);

  const fnMatch = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (fnMatch) {
    return {
      name: fnMatch[1]!,
      kind: 'Function',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, fnMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const classMatch = /^(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (classMatch) {
    return {
      name: classMatch[1]!,
      kind: 'Class',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, classMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const ifaceMatch = /^interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (ifaceMatch) {
    return {
      name: ifaceMatch[1]!,
      kind: 'Interface',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, ifaceMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const typeMatch = /^type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]{0,120}>)?\s*=/d.exec(body);
  if (typeMatch) {
    return {
      name: typeMatch[1]!,
      kind: 'Type',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, typeMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const enumMatch = /^(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/d.exec(body);
  if (enumMatch) {
    return {
      name: enumMatch[1]!,
      kind: 'Enum',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, enumMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  const nsMatch = /^(?:namespace|module)\s+([A-Za-z_$][A-Za-z0-9_$.]*)/d.exec(body);
  if (nsMatch) {
    return {
      name: nsMatch[1]!,
      kind: 'Namespace',
      line,
      column: columnOfGroup(raw, rawOffsets, bodyOffset, nsMatch, 1),
      exported,
      signature: compactSignature(raw),
    };
  }

  // Variable / arrow-function declarations: capture exported symbols and top-level arrow functions.
  const varMatch = /^(const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b(.*)$/d.exec(body);
  if (varMatch) {
    const keyword = varMatch[1]!;
    const name = varMatch[2]!;
    const rest = varMatch[3] ?? '';
    const column = columnOfGroup(raw, rawOffsets, bodyOffset, varMatch, 2);
    if (isTsFunctionInitializer(rest)) {
      return {
        name,
        kind: 'Function',
        line,
        column,
        exported,
        signature: compactSignature(raw),
      };
    }
    if (exported) {
      return {
        name,
        kind: keyword === 'const' ? 'Constant' : 'Variable',
        line,
        column,
        exported: true,
        signature: compactSignature(raw),
      };
    }
  }

  return null;
}

function matchTsClassMember(
  code: string,
  raw: string,
  rawOffsets: readonly number[],
  line: number,
): StaticSymbol | null {
  if (code.startsWith('}') || code.startsWith('{') || code.startsWith('@')) return null;
  const modMatch =
    /^(?:(?:public|private|protected|static|readonly|abstract|override|declare|async)\s+)*(?:(?:get|set)\s+)?/.exec(
      code,
    );
  const bodyOffset = modMatch ? modMatch[0]!.length : 0;
  const cleaned = code.slice(bodyOffset);
  const methodMatch = /^([A-Za-z_$#][A-Za-z0-9_$]*)\s*(?:<[^>]{0,80}>)?\s*\(/d.exec(cleaned);
  if (!methodMatch) return null;
  const name = methodMatch[1]!;
  if (CONTROL_KEYWORDS.has(name)) return null;
  return {
    name,
    kind: 'Method',
    line,
    column: columnOfGroup(raw, rawOffsets, bodyOffset, methodMatch, 1),
    exported: !code.startsWith('private ') && !name.startsWith('#'),
    signature: compactSignature(raw),
  };
}
