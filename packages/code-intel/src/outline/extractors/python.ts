import {MAX_LINE_SCAN_CHARS, columnOfGroup, compactSignature} from '../text-utils';
import type {StaticSymbol} from '../types';

export interface PythonScanState {
  tripleQuote: '"""' | "'''" | null;
}

export function scanPythonLine(
  rawLine: string,
  state: PythonScanState,
): {code: string; rawOffsets: number[]; startedInTriple: boolean} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  const startedInTriple = state.tripleQuote !== null;
  let singleQuote: '"' | "'" | null = null;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (state.tripleQuote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (line.startsWith(state.tripleQuote, i)) {
        state.tripleQuote = null;
        i += 2;
      }
      continue;
    }
    if (singleQuote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === singleQuote) singleQuote = null;
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state.tripleQuote = line.startsWith('"""', i) ? '"""' : "'''";
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      singleQuote = ch;
      chars.push(ch);
      rawOffsets.push(i);
      continue;
    }
    chars.push(ch);
    rawOffsets.push(i);
  }

  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {
    code: chars.slice(start, end).join(''),
    rawOffsets: rawOffsets.slice(start, end),
    startedInTriple,
  };
}

export function extractPythonOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const classes: {symbol: StaticSymbol; indent: number}[] = [];
  const state: PythonScanState = {tripleQuote: null};

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const scanned = scanPythonLine(raw, state);
    if (scanned.startedInTriple || !scanned.code) continue;

    const code = scanned.code;
    const indent = raw.length - raw.trimStart().length;
    while (classes.length > 0 && indent <= classes[classes.length - 1]!.indent) {
      classes.pop();
    }

    const classMatch = /^class\s+([A-Za-z_][A-Za-z0-9_]*)/d.exec(code);
    if (classMatch) {
      const name = classMatch[1]!;
      const sym: StaticSymbol = {
        name,
        kind: 'Class',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, classMatch, 1),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (classes.length > 0) (classes[classes.length - 1]!.symbol.children ??= []).push(sym);
      else root.push(sym);
      classes.push({symbol: sym, indent});
      continue;
    }

    const defMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/d.exec(code);
    if (defMatch) {
      const name = defMatch[1]!;
      const inClass = classes.length > 0;
      const sym: StaticSymbol = {
        name,
        kind: inClass ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, defMatch, 1),
        exported: !name.startsWith('_'),
        signature: compactSignature(raw),
      };
      if (inClass) (classes[classes.length - 1]!.symbol.children ??= []).push(sym);
      else if (indent === 0) root.push(sym);
      continue;
    }

    if (indent === 0) {
      const constMatch = /^([A-Z][A-Z0-9_]{1,63})\s*(?::[^=]{1,60})?=/d.exec(code);
      if (constMatch) {
        const name = constMatch[1]!;
        root.push({
          name,
          kind: 'Constant',
          line: i + 1,
          column: columnOfGroup(raw, scanned.rawOffsets, 0, constMatch, 1),
          exported: true,
          signature: compactSignature(raw),
        });
      }
    }
  }

  return root;
}
