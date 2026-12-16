import type {Message} from '@cosmew/contracts';
import {KEYWORDS, isSpecific} from './tail';

const MAX_LINE_CHARS = 200;
const ARCHIVE_TRAILER = /\n*\[tool_output output_id=[\da-f-]{36}; use tool_output to retrieve archived evidence\]\s*$/;
const NUMBERED_LINE = /^\s*(\d+)\t(.*)$/;

const DECLARATIONS: readonly RegExp[] = [
  /\b(?:function\*?|class|interface|enum|namespace|trait|struct|def|fn|func|fun|object|module|record)\s+([A-Za-z_$][\w$]*)/,
  /\btype\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/,
  /\b(?:const|let|var|val)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/,
  /^\s*(?:(?:public|private|protected|static|async|override|readonly|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/,
];

export interface IndexedLine {
  number: number;
  text: string;
}

export interface IndexedRecallEntry {
  path?: string;
  lines: IndexedLine[];
  numbered: boolean;
  declarations: Map<string, number>;
}

function declarationName(text: string): string | undefined {
  for (const pattern of DECLARATIONS) {
    const name = pattern.exec(text)?.[1];
    if (name && !KEYWORDS.has(name)) return name;
  }
}

export function indexEntry(original: Message, path: string | undefined): IndexedRecallEntry {
  const body = original.content.replace(ARCHIVE_TRAILER, '');
  const rows = body.split('\n');
  const numbered = original.toolName === 'read' && rows.some(row => NUMBERED_LINE.test(row));
  const lines: IndexedLine[] = [];
  const declarations = new Map<string, number>();
  for (const [offset, row] of rows.entries()) {
    const match = numbered ? NUMBERED_LINE.exec(row) : undefined;
    if (numbered && !match) continue;
    const number = match ? Number(match[1]) : offset + 1;
    const text = match ? match[2]! : row;
    lines.push({number, text: row});
    const name = declarationName(text);
    if (name && isSpecific(name) && !declarations.has(name)) declarations.set(name, lines.length - 1);
  }
  return {path, lines, numbered, declarations};
}

export const clipLine = (row: string) => (row.length > MAX_LINE_CHARS ? `${row.slice(0, MAX_LINE_CHARS)}…` : row);

export function mergeLineWindows(spans: [number, number][], limit: number): [number, number][] {
  const sorted = spans.map(([a, b]) => [Math.max(0, a), b] as [number, number]).sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const span of sorted) {
    const last = merged.at(-1);
    if (last && span[0] <= last[1] + 1) last[1] = Math.max(last[1], span[1]);
    else merged.push([...span]);
  }
  const out: [number, number][] = [];
  let used = 0;
  for (const [a, b] of merged) {
    if (used >= limit) break;
    const end = Math.min(b, a + limit - used - 1);
    out.push([a, end]);
    used += end - a + 1;
  }
  return out;
}
