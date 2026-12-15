import {graphemes, safeText, stringCells} from '../primitives/text-layout';
export interface DiffLine {
  kind: 'meta' | 'hunk' | 'added' | 'removed' | 'context';
  text: string;
  oldLine?: number;
  newLine?: number;
}
/** Hunk counters distinguish source resembling ---/+++ from file headers. */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  let oldLine = 0,
    newLine = 0,
    oldRemaining = 0,
    newRemaining = 0;
  return safeText(diff)
    .slice(0, 262144)
    .split('\n')
    .map(text => {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (hunk) {
        oldLine = Number(hunk[1]);
        newLine = Number(hunk[3]);
        oldRemaining = Number(hunk[2] ?? 1);
        newRemaining = Number(hunk[4] ?? 1);
        return {kind: 'hunk', text};
      }
      if (oldRemaining || newRemaining) {
        if (text.startsWith('-') && oldRemaining > 0) {
          oldRemaining--;
          return {kind: 'removed', text, oldLine: oldLine++};
        }
        if (text.startsWith('+') && newRemaining > 0) {
          newRemaining--;
          return {kind: 'added', text, newLine: newLine++};
        }
        if (text.startsWith(' ') && oldRemaining > 0 && newRemaining > 0) {
          oldRemaining--;
          newRemaining--;
          return {kind: 'context', text, oldLine: oldLine++, newLine: newLine++};
        }
      }
      return {kind: 'meta', text};
    });
}
export interface DiffStats {
  added: number;
  removed: number;
}
export function diffStats(diff: string): DiffStats {
  const rows = parseUnifiedDiff(diff);
  return {
    added: rows.filter(row => row.kind === 'added').length,
    removed: rows.filter(row => row.kind === 'removed').length,
  };
}
export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
/** `Added 1 line, removed 1 line` / `Added 2 lines` / `Removed 1 line` (the reference tool summary). */
export function diffSummary({added, removed}: DiffStats): string {
  const parts = [
    ...(added ? [`Added ${plural(added, 'line')}`] : []),
    ...(removed ? [`${added ? 'removed' : 'Removed'} ${plural(removed, 'line')}`] : []),
  ];
  return parts.length ? parts.join(', ') : 'No changes';
}
/** Prefer word boundaries, preserving indentation and splitting long words at grapheme boundaries. */
export function wrapSource(text: string, width: number): string[] {
  if (stringCells(text) <= width) return [text];
  const lines: string[] = [];
  let line = '';
  let cells = 0;
  const flush = () => {
    lines.push(line);
    line = '';
    cells = 0;
  };
  for (const chunk of text.match(/ +|[^ ]+/gu) ?? []) {
    const size = stringCells(chunk);
    if (chunk[0] !== ' ' && size <= width && cells + size > width) flush();
    if (cells + size <= width) {
      line += chunk;
      cells += size;
      continue;
    }
    for (const {segment} of graphemes.segment(chunk)) {
      const size = stringCells(segment);
      if (cells + size > width && line) flush();
      line += segment;
      cells += size;
    }
  }
  lines.push(line);
  return lines;
}
