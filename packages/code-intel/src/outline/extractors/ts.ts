import {createCStyleState, scanCStyleLine} from '../c-style-scanner';
import {advancePendingContainer, registerContainer, type PendingContainer} from '../container-tracker';
import {CONTROL_KEYWORDS, columnOfGroup, compactSignature, isIdentChar} from '../text-utils';
import type {StaticSymbol} from '../types';

type TypeScanResult = {kind: 'stop'; index: number} | {kind: 'abort'} | {kind: 'eof'; index: number};

function skipBalancedType(
  text: string,
  start: number,
  stopCheck: (ch: string, next: string | undefined) => 'stop' | 'abort' | null,
): TypeScanResult {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let angle = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!;
    if (paren === 0 && bracket === 0 && brace === 0 && angle === 0) {
      const verdict = stopCheck(ch, text[i + 1]);
      if (verdict === 'stop') return {kind: 'stop', index: i};
      if (verdict === 'abort') return {kind: 'abort'};
    }
    if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']' && bracket > 0) bracket--;
    else if (ch === '{') brace++;
    else if (ch === '}' && brace > 0) brace--;
    else if (ch === '<') angle++;
    else if (ch === '>' && text[i - 1] !== '=' && angle > 0) angle--;
  }
  return {kind: 'eof', index: text.length};
}

function skipTsGenericParams(text: string, start: number): number | 'abort' | null {
  let angle = 1;
  let j = start + 1;
  while (j < text.length && angle > 0) {
    const ch = text[j]!;
    if (ch === '<') angle++;
    else if (ch === '>' && text[j - 1] !== '=') angle--;
    else if (ch === ';') return 'abort';
    j++;
  }
  return angle === 0 ? j : null;
}

function skipBalancedParens(text: string, start: number): number {
  let paren = 1;
  let i = start + 1;
  while (i < text.length && paren > 0) {
    const ch = text[i]!;
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    i++;
  }
  return paren === 0 ? i : -1;
}

/**
 * Kiểm tra thời gian tuyến tính O(n) xem phần sau `const|let|var <name>` có khởi tạo
 * hàm hay arrow function không (hỗ trợ chú thích kiểu, lời gọi mặc định lồng nhau, generic, kiểu trả về).
 */
function isTsFunctionInitializer(rest: string): boolean {
  let i = 0;
  const len = rest.length;
  const skipWs = () => {
    while (i < len && (rest[i] === ' ' || rest[i] === '\t')) i++;
  };

  skipWs();
  // Chú thích kiểu `: TypeAnnotation` tùy chọn trước dấu `=`
  if (rest[i] === ':') {
    const scan = skipBalancedType(rest, i + 1, (ch, next) =>
      ch === '=' && next !== '>' && next !== '=' ? 'stop' : ch === ';' ? 'abort' : null,
    );
    if (scan.kind === 'abort') return false;
    i = scan.index;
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

  // Tham số generic tùy chọn `<T, U = ...>` trước dấu `(`
  if (rest[i] === '<') {
    const after = skipTsGenericParams(rest, i);
    if (after === 'abort') return false;
    if (after !== null) {
      i = after;
      skipWs();
    }
  }

  // Danh sách tham số `(...)` theo sau bởi `: ReturnType` tùy chọn và `=>`
  if (rest[i] === '(') {
    const afterParens = skipBalancedParens(rest, i);
    if (afterParens < 0) return false;
    i = afterParens;
    skipWs();
    if (rest[i] === ':') {
      const scan = skipBalancedType(rest, i + 1, (ch, next) =>
        ch === '=' && next === '>' ? 'stop' : ch === ';' ? 'abort' : null,
      );
      return scan.kind === 'stop';
    }
    return rest[i] === '=' && rest[i + 1] === '>';
  }

  // Một tham số đơn không có ngoặc tròn `x => ...`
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

  // Khai báo biến / arrow function: ghi nhận các symbol được export và arrow function ở mức cao nhất.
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
