import {createCStyleState, scanCStyleLine} from '../c-style-scanner';
import {advancePendingContainer, registerContainer, type PendingContainer} from '../container-tracker';
import {columnOfGroup, compactSignature} from '../text-utils';
import type {StaticSymbol, StaticSymbolKind} from '../types';

export function extractGoOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const state = createCStyleState();
  let depth = 0;
  let parenDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const startDepth = depth;
    const startParenDepth = parenDepth;
    const scanned = scanCStyleLine(raw, state, 'go');
    const code = scanned.code;

    if (startDepth === 0 && startParenDepth === 0 && code) {
      const methodMatch = /^func\s*\([^)]{1,120}\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]{0,80}\])?\s*\(/d.exec(code);
      if (methodMatch) {
        const name = methodMatch[1]!;
        root.push({
          name,
          kind: 'Method',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, 0, methodMatch, 1),
          exported: /^[A-Z]/.test(name),
          signature: compactSignature(raw),
        });
      } else {
        const fnMatch = /^func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]{0,80}\])?\s*\(/d.exec(code);
        if (fnMatch) {
          const name = fnMatch[1]!;
          root.push({
            name,
            kind: 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, 0, fnMatch, 1),
            exported: /^[A-Z]/.test(name),
            signature: compactSignature(raw),
          });
        } else {
          const typeMatch = /^type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]{0,80}\])?\s+(\S+)/d.exec(code);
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
              column: columnOfGroup(raw, scanned.rawOffsets, 0, typeMatch, 1),
              exported: /^[A-Z]/.test(name),
              signature: compactSignature(raw),
            });
          } else {
            const valMatch = /^(const|var)\s+([A-Z][A-Za-z0-9_]*)\b/d.exec(code);
            if (valMatch) {
              const name = valMatch[2]!;
              root.push({
                name,
                kind: valMatch[1] === 'const' ? 'Constant' : 'Variable',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, 0, valMatch, 2),
                exported: true,
                signature: compactSignature(raw),
              });
            }
          }
        }
      }
    }

    depth = Math.max(0, startDepth + scanned.braceDelta);
    parenDepth = Math.max(0, startParenDepth + scanned.parenDelta);
  }

  return root;
}

export function extractZigOutline(text: string): StaticSymbol[] {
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
    const scanned = scanCStyleLine(raw, state, 'zig');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending) {
      const pubMatch = /^pub\s+/.exec(code);
      const exported = pubMatch !== null;
      const bodyOffset = pubMatch ? pubMatch[0]!.length : 0;
      const body = code.slice(bodyOffset);
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atActiveDepth = active !== undefined && startDepth === active.bodyDepth;

      if (startDepth === 0 || atActiveDepth) {
        const fnMatch =
          /^(?:(?:export|extern(?:\s+"[^"]*")?|inline|noinline|comptime)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/d.exec(
            body,
          );
        if (fnMatch) {
          const sym: StaticSymbol = {
            name: fnMatch[1]!,
            kind: atActiveDepth ? 'Method' : 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, fnMatch, 1),
            exported,
            signature: compactSignature(raw),
          };
          if (atActiveDepth && active) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        } else {
          const containerDecl =
            /^const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:(?:packed|extern)\s+)?(struct|enum|union)\b/d.exec(body);
          if (containerDecl) {
            const sym: StaticSymbol = {
              name: containerDecl[1]!,
              kind: containerDecl[2] === 'enum' ? 'Enum' : 'Struct',
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, containerDecl, 1),
              exported,
              signature: compactSignature(raw),
            };
            if (atActiveDepth && active) (active.symbol.children ??= []).push(sym);
            else root.push(sym);
            pending = registerContainer(containers, sym, startDepth, scanned);
          } else if (startDepth === 0 && exported) {
            const valMatch = /^(const|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/d.exec(body);
            if (valMatch) {
              root.push({
                name: valMatch[2]!,
                kind: valMatch[1] === 'const' ? 'Constant' : 'Variable',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, valMatch, 2),
                exported: true,
                signature: compactSignature(raw),
              });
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
