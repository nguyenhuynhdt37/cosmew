import {createCStyleState, scanCStyleLine} from '../c-style-scanner';
import {advancePendingContainer, registerContainer, type PendingContainer} from '../container-tracker';
import {columnFromCodeOffset, columnOfGroup, compactSignature, isIdentChar} from '../text-utils';
import type {StaticSymbol, StaticSymbolKind} from '../types';

/**
 * Bộ phân tích thời gian tuyến tính cho phần đầu `impl` của Rust, xử lý lifetime (`impl<'a> Trait<'a> for Foo<'a>`),
 * ràng buộc generic lồng nhau (`impl<T: Into<Vec<u8>>> Foo<T>`), `unsafe impl` và mệnh đề `where`.
 */
function parseRustImplHeader(body: string): {name: string; nameOffset: number} | null {
  const startMatch = /^(?:unsafe\s+)?impl\b/.exec(body);
  if (!startMatch) return null;
  let i = startMatch[0]!.length;
  const len = body.length;
  const skipWs = () => {
    while (i < len && (body[i] === ' ' || body[i] === '\t')) i++;
  };

  skipWs();
  // Bỏ qua danh sách tham số generic `<...>` với cặp ngoặc nhọn cân bằng.
  if (body[i] === '<') {
    let angle = 1;
    i++;
    while (i < len && angle > 0) {
      const ch = body[i]!;
      if (ch === '<') angle++;
      else if (ch === '>') angle--;
      i++;
    }
    if (angle !== 0) return null;
  }
  skipWs();

  // Cắt đoạn tới dấu `{` hoặc từ khóa `where` ở mức ngoài cùng.
  let headerEnd = len;
  let angle = 0;
  let paren = 0;
  let forAfter = -1;
  for (let j = i; j < len; j++) {
    const ch = body[j]!;
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (angle === 0 && paren === 0) {
      if (ch === '{' || ch === ';') {
        headerEnd = j;
        break;
      }
      if (body.startsWith('where', j) && (j === i || !isIdentChar(body[j - 1])) && !isIdentChar(body[j + 5])) {
        headerEnd = j;
        break;
      }
      if (
        forAfter < 0 &&
        body.startsWith('for', j) &&
        (j === i || !isIdentChar(body[j - 1])) &&
        !isIdentChar(body[j + 3])
      ) {
        forAfter = j + 3;
      }
    }
  }

  let targetStart = forAfter >= 0 ? forAfter : i;
  while (targetStart < headerEnd && (body[targetStart] === ' ' || body[targetStart] === '\t')) targetStart++;
  const targetSlice = body.slice(targetStart, headerEnd).trimEnd();
  if (!targetSlice) return null;

  // Lược bỏ các bộ bổ nghĩa tham chiếu/lifetime/mut/dyn ở đầu (`&'a mut `, `dyn `).
  const qualMatch = /^(?:(?:&|mut\b|dyn\b|'[A-Za-z_][A-Za-z0-9_]*)\s*)*/.exec(targetSlice);
  const qualLen = qualMatch ? qualMatch[0]!.length : 0;
  const pathPart = targetSlice.slice(qualLen);

  // Trích xuất đoạn định danh cuối cùng trước đối số generic `<` (vd `crate::Foo<'a>` -> `Foo`).
  const pathMatch = /^((?:[A-Za-z_][A-Za-z0-9_]*::)*)([A-Za-z_][A-Za-z0-9_]*)/.exec(pathPart);
  if (!pathMatch) return null;
  const name = pathMatch[2]!;
  const nameOffset = targetStart + qualLen + pathMatch[1]!.length;
  return {name, nameOffset};
}

export function extractRustOutline(text: string): StaticSymbol[] {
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
    const scanned = scanCStyleLine(raw, state, 'rust');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const pubMatch = /^pub(?:\([^)]{0,40}\))?\s+/.exec(code);
      const exported = pubMatch !== null;
      const bodyOffset = pubMatch ? pubMatch[0]!.length : 0;
      const body = code.slice(bodyOffset);
      const activeContainer = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const inModContainer =
        activeContainer !== undefined &&
        activeContainer.symbol.kind === 'Module' &&
        !activeContainer.symbol.name.startsWith('impl ') &&
        startDepth === activeContainer.bodyDepth;
      const atItemLevel = startDepth === 0 || inModContainer;

      if (atItemLevel) {
        const targetList = inModContainer ? (activeContainer!.symbol.children ??= []) : root;
        const implInfo = parseRustImplHeader(body);
        if (implInfo && !/;\s*$/.test(code)) {
          const implSym: StaticSymbol = {
            name: `impl ${implInfo.name}`,
            kind: 'Module',
            line: i + 1,
            column: columnFromCodeOffset(raw, scanned.rawOffsets, bodyOffset + implInfo.nameOffset, implInfo.name),
            exported: false,
            signature: compactSignature(raw),
          };
          targetList.push(implSym);
          pending = registerContainer(containers, implSym, startDepth, scanned);
        } else {
          const fnMatch = /^(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(
            body,
          );
          if (fnMatch) {
            targetList.push({
              name: fnMatch[1]!,
              kind: 'Function',
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
              exported,
              signature: compactSignature(raw),
            });
          } else {
            const itemMatch = /^(struct|enum|trait|type|mod|const|static)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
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
                          : kw === 'static'
                            ? 'Variable'
                            : 'Constant';
              const sym: StaticSymbol = {
                name,
                kind,
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, itemMatch, 2),
                exported,
                signature: compactSignature(raw),
              };
              targetList.push(sym);
              if (kw === 'trait' || kw === 'mod') {
                pending = registerContainer(containers, sym, startDepth, scanned);
              }
            }
          }
        }
      } else if (activeContainer && startDepth === activeContainer.bodyDepth) {
        const fnMatch = /^(?:(?:async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(
          body,
        );
        if (fnMatch) {
          (activeContainer.symbol.children ??= []).push({
            name: fnMatch[1]!,
            kind: 'Method',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
            exported,
            signature: compactSignature(raw),
          });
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
