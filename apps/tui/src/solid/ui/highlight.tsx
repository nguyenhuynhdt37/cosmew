/** @jsxImportSource @opentui/solid */
import {createMemo, Index} from 'solid-js';
import {wrapSource} from '../../core/ui/diff-logic';
import {createCodeHighlighter} from '../../core/ui/code-highlight';
import {useTheme} from '../contexts/theme';
import {Text} from './primitives';

/** The shared highlighter emits foreground SGR only. Translate it to native spans. */
export function highlightedRuns(source: string): {text: string; color?: string}[] {
  const colors = [
    '#000000',
    '#800000',
    '#008000',
    '#808000',
    '#000080',
    '#800080',
    '#008080',
    '#c0c0c0',
    '#808080',
    '#ff0000',
    '#00ff00',
    '#ffff00',
    '#0000ff',
    '#ff00ff',
    '#00ffff',
    '#ffffff',
  ];
  const rgb = (values: number[]) => `#${values.map(value => value.toString(16).padStart(2, '0')).join('')}`;
  const palette = (n: number) =>
    n < 16
      ? colors[n]
      : n >= 232
        ? rgb([0, 0, 0].map(() => 8 + (n - 232) * 10))
        : rgb([Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(c => (c ? c * 40 + 55 : 0)));
  const runs: {text: string; color?: string}[] = [];
  let color: string | undefined;
  let at = 0;
  for (const match of source.matchAll(/\x1b\[([\d;]*)m/g)) {
    if (match.index! > at) runs.push({text: source.slice(at, match.index), color});
    const codes = match[1]!.split(';').map(Number);
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0 || code === 39) color = undefined;
      else if (code >= 30 && code <= 37) color = colors[code - 30];
      else if (code >= 90 && code <= 97) color = colors[code - 90 + 8];
      else if (code === 38 && codes[i + 1] === 2) {
        color = rgb(codes.slice(i + 2, i + 5));
        i += 4;
      } else if (code === 38 && codes[i + 1] === 5) {
        color = palette(codes[i + 2]!);
        i += 2;
      }
    }
    at = match.index! + match[0].length;
  }
  if (at < source.length) runs.push({text: source.slice(at), color});
  return runs;
}
/** Split a highlighted source line into physical rows, retaining SGR spans. */
export function wrapHighlightedLine(line: string, width: number): ReturnType<typeof highlightedRuns>[] {
  const runs = highlightedRuns(line);
  let runIndex = 0;
  let consumed = 0;
  return wrapSource(runs.map(run => run.text).join(''), width).map(text => {
    const row: ReturnType<typeof highlightedRuns> = [];
    let remaining = text.length;
    while (remaining && runIndex < runs.length) {
      const run = runs[runIndex]!;
      const length = Math.min(remaining, run.text.length - consumed);
      row.push({text: run.text.slice(consumed, consumed + length), color: run.color});
      remaining -= length;
      consumed += length;
      if (consumed === run.text.length) {
        runIndex++;
        consumed = 0;
      }
    }
    return row;
  });
}
export function useHighlightedCode(
  source: () => string,
  language: () => string,
  provisional: () => boolean = () => false,
) {
  const theme = useTheme();
  const highlight = createCodeHighlighter();
  return createMemo(() => highlight(source(), language(), theme, provisional()));
}
export function HighlightedText(props: {text: string}) {
  const runs = createMemo(() => highlightedRuns(props.text));
  return (
    <>
      <Index each={runs()}>{run => <Text color={run().color}>{run().text}</Text>}</Index>
    </>
  );
}
