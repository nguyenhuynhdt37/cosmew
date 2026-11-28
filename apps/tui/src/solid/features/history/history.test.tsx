/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createElement} from 'react';
import {createSignal} from 'solid-js';
import {Box as InkBox} from '../../../ink/render';
import {renderInk, settle} from '../../../ink/testing';
import {History as InkHistory} from '../../../ink/features/history';
import {renderSolid} from '../../testing/render-solid';
import {History, filterHistory, recordHistory, searchHistory} from './index';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

test('history is bounded and deduplicated, reverse search does not wrap to an unrelated match', () => {
  let entries: string[] = [];
  for (let i = 0; i < 120; i++) entries = recordHistory(entries, `prompt ${i}`);
  entries = recordHistory(entries, ' prompt 25 ');
  expect(entries).toHaveLength(100);
  expect(entries.at(-1)).toBe('prompt 25');
  expect(searchHistory(entries, 'PROMPT 25')).toBe(99);
  expect(searchHistory(entries, 'PROMPT 25', 99)).toBe(-1);
});

test('filterHistory lists matches newest first and matches case-insensitively', () => {
  expect(filterHistory(['alpha one', 'beta', 'Alpha two'], 'ALPHA')).toEqual([2, 0]);
  expect(filterHistory(['a'], 'zzz')).toEqual([]);
  expect(filterHistory(['a', 'b'], '')).toEqual([1, 0]);
});

test('History panel shows empty results and strips controls from query and preview', async () => {
  const [query, setQuery] = createSignal('missing');
  const [matches, setMatches] = createSignal<readonly string[]>([]);
  const view = await renderSolid(() => <History query={query()} matches={matches()} width={80} />, {width: 80});
  try {
    expect(view.frame()).toContain('No match');
    setQuery('q');
    setMatches(['\u001b]52;c;secret\u0007hello']);
    await view.flush();
    expect(view.frame()).toContain('hello');
    expect(view.frame()).not.toContain('secret');
  } finally {
    await view.unmount();
  }
});

test('History panel layout: title, list with pointer, rounded preview, rounded filter box, key help', async () => {
  const view = await renderSolid(
    () => (
      <History
        query=""
        matches={['newest prompt', 'older line one\nolder line two', 'oldest']}
        selected={1}
        width={80}
      />
    ),
    {width: 80},
  );
  try {
    const lines = view.frame().split('\n');
    expect(lines[0]).toBe('▔'.repeat(80));
    expect(lines[1]).toBe(' Search prompts · everywhere');
    expect(lines[2]).toContain('  newest prompt');
    expect(lines[3]).toContain('❯ older line one');
    expect(lines[2]).toContain('╭');
    expect(lines.join('\n')).toContain('older line two');
    expect(lines.join('\n')).toContain('⌕ Filter history…');
    expect(lines.at(-1)).toBe('  ↑/↓ to navigate · ctrl+s to change scope · Enter to use · Esc to cancel');
    expect(lines.every(line => Bun.stringWidth(line) <= 80)).toBe(true);
  } finally {
    await view.unmount();
  }
});

for (const width of [40, 80, 120]) {
  test(`History panel matches Ink plain-text frame at ${width} columns`, async () => {
    const props = {
      query: 'old',
      scope: 'project' as const,
      matches: ['newest prompt', 'older line one\nolder line two', 'oldest'],
      selected: 1,
      width,
    };
    const ink = renderInk(createElement(InkBox, {width}, createElement(InkHistory, props)));
    Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
    ink.rerender(createElement(InkBox, {width}, createElement(InkHistory, props)));
    const solid = await renderSolid(() => <History {...props} />, {width});
    try {
      await settle();
      expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
    } finally {
      ink.unmount();
      await solid.unmount();
    }
  });
}
