import {MAX_LINE_SCAN_CHARS, columnOfGroup, compactSignature} from '../text-utils';
import type {StaticSymbol, StaticSymbolKind} from '../types';
import {scanPythonLine, type PythonScanState} from './python';

export function extractElixirOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const blockStack: {symbol?: StaticSymbol}[] = [];
  const pyLikeState: PythonScanState = {tripleQuote: null};

  const currentContainer = (): StaticSymbol | undefined => {
    for (let j = blockStack.length - 1; j >= 0; j--) {
      if (blockStack[j]!.symbol) return blockStack[j]!.symbol;
    }
    return undefined;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const scanned = scanPythonLine(raw, pyLikeState);
    if (scanned.startedInTriple || !scanned.code) continue;
    const code = scanned.code;

    if (/^end\b/.test(code)) {
      blockStack.pop();
      continue;
    }

    const hasInlineDo = /,\s*do:/.test(code);
    const opensDoBlock = !hasInlineDo && /\bdo\s*$/.test(code);
    const parent = currentContainer();

    const modMatch = /^(defmodule|defprotocol)\s+([A-Za-z_][A-Za-z0-9_.]*)/d.exec(code);
    if (modMatch) {
      const sym: StaticSymbol = {
        name: modMatch[2]!,
        kind: modMatch[1] === 'defprotocol' ? 'Interface' : 'Module',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, modMatch, 2),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (opensDoBlock) blockStack.push({symbol: sym});
      continue;
    }

    const implMatch = /^defimpl\s+([A-Za-z_][A-Za-z0-9_.]*)(?:\s*,\s*for:\s*([A-Za-z_][A-Za-z0-9_.]*))?/d.exec(code);
    if (implMatch) {
      const target = implMatch[2] ?? implMatch[1]!;
      const groupIdx = implMatch[2] ? 2 : 1;
      const sym: StaticSymbol = {
        name: `impl ${target}`,
        kind: 'Module',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, implMatch, groupIdx),
        exported: true,
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (opensDoBlock) blockStack.push({symbol: sym});
      continue;
    }

    const defMatch = /^(def|defp|defmacro|defmacrop|defguard|defguardp)\s+([a-z_][A-Za-z0-9_?!]*)/d.exec(code);
    if (defMatch) {
      const kw = defMatch[1]!;
      const name = defMatch[2]!;
      const sym: StaticSymbol = {
        name,
        kind: parent ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, scanned.rawOffsets, 0, defMatch, 2),
        exported: kw === 'def' || kw === 'defmacro' || kw === 'defguard',
        signature: compactSignature(raw),
      };
      if (parent) (parent.children ??= []).push(sym);
      else root.push(sym);
      if (opensDoBlock) blockStack.push({});
      continue;
    }

    if (opensDoBlock) blockStack.push({});
  }

  return root;
}

interface LuaScanState {
  longBracketLevel: number | null;
}

function matchLuaLongBracketOpen(line: string, i: number): {level: number; end: number} | null {
  if (line[i] !== '[') return null;
  let j = i + 1;
  while (j < line.length && line[j] === '=') j++;
  if (line[j] !== '[') return null;
  return {level: j - i - 1, end: j};
}

function scanLuaLine(rawLine: string, state: LuaScanState): {code: string; rawOffsets: number[]} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  let quote: '"' | "'" | null = null;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (state.longBracketLevel !== null) {
      if (ch === ']') {
        const closeToken = `]${'='.repeat(state.longBracketLevel)}]`;
        if (line.startsWith(closeToken, i)) {
          state.longBracketLevel = null;
          i += closeToken.length - 1;
        }
      }
      continue;
    }
    if (quote !== null) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '-' && line[i + 1] === '-') {
      const longComment = matchLuaLongBracketOpen(line, i + 2);
      if (longComment) {
        state.longBracketLevel = longComment.level;
        i = longComment.end;
        continue;
      }
      break;
    }
    if (ch === '[') {
      const longStr = matchLuaLongBracketOpen(line, i);
      if (longStr) {
        state.longBracketLevel = longStr.level;
        chars.push('"');
        rawOffsets.push(i);
        i = longStr.end;
        continue;
      }
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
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
  return {code: chars.slice(start, end).join(''), rawOffsets: rawOffsets.slice(start, end)};
}

export function extractLuaOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const state: LuaScanState = {longBracketLevel: null};

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const {code, rawOffsets} = scanLuaLine(raw, state);
    if (!code) continue;

    const fnMatch = /^(local\s+)?function\s+([A-Za-z_][A-Za-z0-9_.:]*)\s*\(/d.exec(code);
    if (fnMatch) {
      const name = fnMatch[2]!;
      root.push({
        name,
        kind: name.includes(':') ? 'Method' : 'Function',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, fnMatch, 2),
        exported: !fnMatch[1],
        signature: compactSignature(raw),
      });
      continue;
    }

    const assignFn = /^(local\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*function\s*\(/d.exec(code);
    if (assignFn) {
      const name = assignFn[2]!;
      root.push({
        name,
        kind: 'Function',
        line: i + 1,
        column: columnOfGroup(raw, rawOffsets, 0, assignFn, 2),
        exported: !assignFn[1],
        signature: compactSignature(raw),
      });
    }
  }

  return root;
}

interface SqlScanState {
  inBlockComment: boolean;
  inSingleQuote: boolean;
  dollarTag: string | null;
}

function scanSqlLine(rawLine: string, state: SqlScanState): {code: string; rawOffsets: number[]} {
  const line = rawLine.length > MAX_LINE_SCAN_CHARS ? rawLine.slice(0, MAX_LINE_SCAN_CHARS) : rawLine;
  const chars: string[] = [];
  const rawOffsets: number[] = [];

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    const next = line[i + 1];

    if (state.inBlockComment) {
      if (ch === '*' && next === '/') {
        state.inBlockComment = false;
        i++;
      }
      continue;
    }
    if (state.dollarTag !== null) {
      if (ch === '$' && line.startsWith(state.dollarTag, i)) {
        i += state.dollarTag.length - 1;
        state.dollarTag = null;
      }
      continue;
    }
    if (state.inSingleQuote) {
      if (ch === "'") {
        if (next === "'") i++;
        else state.inSingleQuote = false;
      }
      continue;
    }
    if (ch === '-' && next === '-') break;
    if (ch === '/' && next === '*') {
      state.inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      state.inSingleQuote = true;
      continue;
    }
    if (ch === '$') {
      const tagMatch = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(line.slice(i));
      if (tagMatch) {
        state.dollarTag = tagMatch[0]!;
        i += state.dollarTag.length - 1;
        continue;
      }
    }
    chars.push(ch);
    rawOffsets.push(i);
  }

  let start = 0;
  let end = chars.length;
  while (start < end && (chars[start] === ' ' || chars[start] === '\t')) start++;
  while (end > start && (chars[end - 1] === ' ' || chars[end - 1] === '\t')) end--;
  return {code: chars.slice(start, end).join(''), rawOffsets: rawOffsets.slice(start, end)};
}

export function extractSqlOutline(text: string): StaticSymbol[] {
  const lines = text.split('\n');
  const root: StaticSymbol[] = [];
  const state: SqlScanState = {inBlockComment: false, inSingleQuote: false, dollarTag: null};

  for (let i = 0; i < lines.length; i++) {
    const raw = (lines[i] ?? '').replace(/\r$/, '');
    const {code, rawOffsets} = scanSqlLine(raw, state);
    if (!code) continue;

    const match =
      /^create\s+(?:or\s+replace\s+)?(?:(?:temp|temporary|unlogged|materialized|unique)\s+)*(table|view|function|procedure|trigger|type|index|schema)\s+(?:if\s+not\s+exists\s+)?([A-Za-z_"`[\]][A-Za-z0-9_.$"`[\]]*)/di.exec(
        code,
      );
    if (!match) continue;
    const kw = match[1]!.toLowerCase();
    const rawName = match[2]!;
    const cleanName = rawName.replace(/["`[\]]/g, '');
    if (!cleanName) continue;
    const kind: StaticSymbolKind =
      kw === 'table'
        ? 'Struct'
        : kw === 'view'
          ? 'Interface'
          : kw === 'function' || kw === 'procedure' || kw === 'trigger'
            ? 'Function'
            : kw === 'schema'
              ? 'Namespace'
              : kw === 'type'
                ? 'Type'
                : 'Constant';
    root.push({
      name: cleanName,
      kind,
      line: i + 1,
      column: columnOfGroup(raw, rawOffsets, 0, match, 2),
      exported: true,
      signature: compactSignature(raw),
    });
  }

  return root;
}
