import {graphemes, textWidth} from '../../../input/text';

function clipCells(text: string, maxWidth: number): string {
  if (textWidth(text) <= maxWidth) return text;
  if (maxWidth <= 0) return '';
  if (maxWidth === 1) return '…';
  let result = '';
  let used = 0;
  for (const {segment} of graphemes(text)) {
    const size = textWidth(segment);
    if (used + size > maxWidth - 1) break;
    result += segment;
    used += size;
  }
  return `${result}…`;
}

export function compactShortcutLine(line: string): string {
  return line
    .replace('backslash (\\) then enter for newline', '\\ Enter newline')
    .replace(' for shell mode', ' shell')
    .replace(' for commands', ' commands')
    .replace(' for file paths', ' files')
    .replace(' to search history', ' history')
    .replace(' for newline', ' newline')
    .replace(' to clear input', ' clear / rewind')
    .replace(' to see full transcript', ' transcript')
    .replace(' to cycle modes', ' mode')
    .replace(' to change effort', ' effort')
    .replace(' to toggle tasks', ' tasks')
    .replace(' to switch model', ' model')
    .replace(' to stash prompt', ' stash')
    .replace(' to edit in $EDITOR', ' edit')
    .replace(' to send now', ' send now')
    .replace(' to ', ' ');
}

/** Allocate 3-column shortcut widths dynamically from actual column text while keeping a >=2-cell column gap. */
export function fitShortcutWidths(columns: readonly (readonly string[])[], contentWidth: number): number[] {
  if (!columns.length) return [];
  const room = Math.max(columns.length, Math.floor(contentWidth));
  const desired = columns.map((column, index) => {
    const maxLine = column.reduce((max, line) => Math.max(max, textWidth(line)), 1);
    return maxLine + (index < columns.length - 1 ? 2 : 0);
  });
  const totalDesired = desired.reduce((sum, w) => sum + w, 0);
  if (totalDesired <= room) {
    const extra = room - totalDesired;
    const perColumn = Math.floor(extra / columns.length);
    const widths = desired.map(w => w + perColumn);
    widths[widths.length - 1]! += extra - perColumn * columns.length;
    return widths;
  }
  const widths = desired.map(w => Math.max(1, Math.floor((w * room) / totalDesired)));
  let assigned = widths.reduce((sum, w) => sum + w, 0);
  for (let i = 0; assigned < room; i++) {
    widths[i % widths.length]!++;
    assigned++;
  }
  return widths;
}

/** Balanced 2-column rows for 64..95 column terminals, preserving a >=2-space gap between columns. */
export function twoColumnShortcutRows(columns: readonly (readonly string[])[], width: number): string[] {
  const all = columns.flat();
  if (!all.length) return [];
  const gap = 2;
  const leftWidth = Math.max(1, Math.floor((width - gap) / 2));
  const rightWidth = Math.max(1, width - gap - leftWidth);
  const mid = Math.ceil(all.length / 2);
  const left = all.slice(0, mid);
  const right = all.slice(mid);
  const fit = (text: string, limit: number) =>
    clipCells(textWidth(text) <= limit ? text : compactShortcutLine(text), limit);
  return Array.from({length: mid}, (_, row) => {
    const leftText = fit(left[row] ?? '', leftWidth);
    const rightRaw = right[row];
    if (!rightRaw) return leftText;
    const rightText = fit(rightRaw, rightWidth);
    return `${leftText}${' '.repeat(Math.max(gap, leftWidth + gap - textWidth(leftText)))}${rightText}`;
  });
}
