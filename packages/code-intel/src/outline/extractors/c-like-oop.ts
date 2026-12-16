import {matchCLikeFunction, skipBalancedAngles} from '../c-like-signatures';
import {createCStyleState, scanCStyleLine} from '../c-style-scanner';
import {advancePendingContainer, registerContainer, type PendingContainer} from '../container-tracker';
import {CONTROL_KEYWORDS, columnFromCodeOffset, columnOfGroup, compactSignature, isIdentChar} from '../text-utils';
import type {StaticSymbol, StaticSymbolKind} from '../types';

export function extractCLikeOutline(text: string): StaticSymbol[] {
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
    const scanned = scanCStyleLine(raw, state, 'c-like');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending && !code.startsWith('#') && !code.startsWith('@')) {
      const exported = /^(?:public|export|open)\s+/.test(code);
      const modMatch =
        /^(?:(?:public|private|fileprivate|protected|internal|static|final|abstract|sealed|virtual|override|async|extern(?:\s+"[^"]*")?|inline|constexpr|consteval|constinit|open|data|readonly|explicit|suspend|operator|infix|tailrec|mutating|nonmutating|nonisolated|partial|unsafe|volatile)\s+)+/.exec(
          code,
        );
      let bodyOffset = modMatch ? modMatch[0]!.length : 0;
      if (code.startsWith('template', bodyOffset) && !isIdentChar(code[bodyOffset + 8])) {
        let j = bodyOffset + 8;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        const after = skipBalancedAngles(code, j);
        if (after > 0) {
          j = after;
          while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
          bodyOffset = j;
        }
      }
      const body = code.slice(bodyOffset);
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atActiveDepth = active !== undefined && startDepth === active.bodyDepth;

      const typeMatch =
        /^(class|interface|struct|enum|record|protocol|namespace|extension)\s+(?:(?:class|struct)\s+)?([A-Za-z_][A-Za-z0-9_.:]*)/d.exec(
          body,
        );
      if (typeMatch && (startDepth === 0 || atActiveDepth)) {
        const kw = typeMatch[1]!;
        const name = typeMatch[2]!;
        const kind: StaticSymbolKind =
          kw === 'interface' || kw === 'protocol'
            ? 'Interface'
            : kw === 'struct'
              ? 'Struct'
              : kw === 'enum'
                ? 'Enum'
                : kw === 'namespace'
                  ? 'Namespace'
                  : kw === 'extension'
                    ? 'Module'
                    : 'Class';
        const sym: StaticSymbol = {
          name: kw === 'extension' ? `extension ${name}` : name,
          kind,
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
          exported,
          signature: compactSignature(raw),
        };
        if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
        else root.push(sym);
        pending = registerContainer(containers, sym, startDepth, scanned);
      } else if (startDepth === 0 || atActiveDepth) {
        const fn = matchCLikeFunction(body, atActiveDepth ? active?.symbol : undefined);
        if (fn) {
          const sym: StaticSymbol = {
            name: fn.name,
            kind: fn.kind,
            line: i + 1,
            column: columnFromCodeOffset(raw, scanned.rawOffsets, bodyOffset + fn.nameOffset, fn.name),
            exported,
            signature: compactSignature(raw),
          };
          if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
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

export function extractDartOutline(text: string): StaticSymbol[] {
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
    const scanned = scanCStyleLine(raw, state, 'dart');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending && !code.startsWith('@')) {
      const modMatch = /^(?:(?:abstract|base|interface|final|sealed|static|external|factory|const|covariant)\s+)*/.exec(
        code,
      );
      let bodyOffset = modMatch ? modMatch[0]!.length : 0;
      if (code.startsWith('template', bodyOffset) && !isIdentChar(code[bodyOffset + 8])) {
        let j = bodyOffset + 8;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        const after = skipBalancedAngles(code, j);
        if (after > 0) {
          j = after;
          while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
          bodyOffset = j;
        }
      }
      const body = code.slice(bodyOffset);
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const inContainer = active !== undefined && startDepth === active.bodyDepth;

      const typeMatch = /^(class|mixin|enum|extension)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
      if (typeMatch && startDepth === 0) {
        const kw = typeMatch[1]!;
        const name = typeMatch[2]!;
        if (kw === 'extension' && name === 'on') {
          // extension không tên `extension on Foo {}`
        } else {
          const sym: StaticSymbol = {
            name,
            kind: kw === 'enum' ? 'Enum' : kw === 'mixin' ? 'Trait' : 'Class',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
            exported: !name.startsWith('_'),
            signature: compactSignature(raw),
          };
          root.push(sym);
          pending = registerContainer(containers, sym, startDepth, scanned);
        }
      } else if (startDepth === 0 && /^typedef\s+([A-Za-z_][A-Za-z0-9_]*)/d.test(body)) {
        const tdMatch = /^typedef\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body)!;
        const name = tdMatch[1]!;
        root.push({
          name,
          kind: 'Type',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, tdMatch, 1),
          exported: !name.startsWith('_'),
          signature: compactSignature(raw),
        });
      } else if (startDepth === 0 || inContainer) {
        const getterMatch = /^(?:[A-Za-z_][A-Za-z0-9_<>?,.\s]{0,60}\s+)?(?:get|set)\s+([A-Za-z_][A-Za-z0-9_]*)\b/d.exec(
          body,
        );
        if (getterMatch && !CONTROL_KEYWORDS.has(getterMatch[1]!)) {
          const name = getterMatch[1]!;
          const sym: StaticSymbol = {
            name,
            kind: inContainer ? 'Method' : 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, getterMatch, 1),
            exported: !name.startsWith('_'),
            signature: compactSignature(raw),
          };
          if (inContainer && active) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        } else {
          const fn = matchCLikeFunction(body, inContainer ? active?.symbol : undefined);
          if (fn) {
            const sym: StaticSymbol = {
              name: fn.name,
              kind: inContainer ? 'Method' : 'Function',
              line: i + 1,
              column: columnFromCodeOffset(raw, scanned.rawOffsets, bodyOffset + fn.nameOffset, fn.name),
              exported: !fn.name.startsWith('_'),
              signature: compactSignature(raw),
            };
            if (inContainer && active) (active.symbol.children ??= []).push(sym);
            else root.push(sym);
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

export function extractScalaOutline(text: string): StaticSymbol[] {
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
    const scanned = scanCStyleLine(raw, state, 'scala');
    const code = scanned.code;

    while (containers.length > 0 && startDepth < containers[containers.length - 1]!.bodyDepth) {
      containers.pop();
    }

    const pendingStep = advancePendingContainer(pending, containers, startDepth, scanned);
    pending = pendingStep.pending;
    const justOpenedPending = pendingStep.opened;

    if (code && startParenDepth === 0 && !justOpenedPending && !code.startsWith('@')) {
      const modMatch =
        /^(?:(?:sealed|abstract|final|case|implicit|open|opaque|private(?:\[[^\]]{0,40}\])?|protected(?:\[[^\]]{0,40}\])?|override|lazy|inline|transparent|infix|given)\s+)*/.exec(
          code,
        );
      let bodyOffset = modMatch ? modMatch[0]!.length : 0;
      if (code.startsWith('template', bodyOffset) && !isIdentChar(code[bodyOffset + 8])) {
        let j = bodyOffset + 8;
        while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
        const after = skipBalancedAngles(code, j);
        if (after > 0) {
          j = after;
          while (j < code.length && (code[j] === ' ' || code[j] === '\t')) j++;
          bodyOffset = j;
        }
      }
      const body = code.slice(bodyOffset);
      const exported = !/\b(?:private|protected)\b/.test(code.slice(0, bodyOffset));
      const active = containers.length > 0 ? containers[containers.length - 1]! : undefined;
      const atActiveDepth = active !== undefined && startDepth === active.bodyDepth;

      const typeMatch = /^(class|trait|object|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
      if (typeMatch && (startDepth === 0 || atActiveDepth)) {
        const kw = typeMatch[1]!;
        const kind: StaticSymbolKind =
          kw === 'trait' ? 'Trait' : kw === 'object' ? 'Module' : kw === 'enum' ? 'Enum' : 'Class';
        const sym: StaticSymbol = {
          name: typeMatch[2]!,
          kind,
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeMatch, 2),
          exported,
          signature: compactSignature(raw),
        };
        if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
        else root.push(sym);
        pending = registerContainer(containers, sym, startDepth, scanned);
      } else if (startDepth === 0 || atActiveDepth) {
        const defMatch = /^def\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
        if (defMatch) {
          const sym: StaticSymbol = {
            name: defMatch[1]!,
            kind: active && atActiveDepth ? 'Method' : 'Function',
            line: i + 1,
            column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, defMatch, 1),
            exported,
            signature: compactSignature(raw),
          };
          if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
          else root.push(sym);
        } else {
          const typeAlias = /^type\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(body);
          if (typeAlias) {
            const sym: StaticSymbol = {
              name: typeAlias[1]!,
              kind: 'Type',
              line: i + 1,
              column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, typeAlias, 1),
              exported,
              signature: compactSignature(raw),
            };
            if (active && atActiveDepth) (active.symbol.children ??= []).push(sym);
            else root.push(sym);
          } else if (startDepth === 0) {
            const valMatch = /^(val|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/d.exec(body);
            if (valMatch) {
              root.push({
                name: valMatch[2]!,
                kind: valMatch[1] === 'val' ? 'Constant' : 'Variable',
                line: i + 1,
                column: columnOfGroup(raw, scanned.rawOffsets, bodyOffset, valMatch, 2),
                exported,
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
