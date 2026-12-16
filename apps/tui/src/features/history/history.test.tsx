/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';

import {createSignal} from 'solid-js';

import {settle} from '../../testing/wait';

import {renderSolid} from '../../testing/render-solid';
import {ThemeEngine} from '../../theme/engine';
import {UiLanguageProvider} from '../../contexts/ui-language';
import {
  History,
  filterHistory,
  historyAge,
  historyScopeLabel,
  recordHistory,
  searchHistory,
  splitQueryMatches,
} from './main';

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
    expect(view.frame()).toContain('No matching prompts');
    setQuery('q');
    setMatches(['\u001b]52;c;secret\u0007hello']);
    await view.flush();
    expect(view.frame()).toContain('hello');
    expect(view.frame()).not.toContain('secret');
  } finally {
    await view.unmount();
  }
});

test('History panel layout: title, rounded filter box, list with pointer, unboxed preview, key help', async () => {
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
    expect(lines[1]).toContain('Search prompts');
    expect(lines[1]).toContain('Session');
    expect(lines[1]).toContain('Project');
    expect(lines[1]).toContain('Everywhere');
    expect(lines[1]).toContain('2/3');
    expect(lines[2]).toContain('╭');
    expect(lines[3]).toContain('⌕ ▏Filter history…');
    expect(lines[5]).toContain('  newest prompt');
    expect(lines[6]).toContain('❯ older line one');
    expect(lines[6]).toContain('↵ 2 lines');
    expect(lines.join('\n')).toContain('─ Preview · 2 lines');
    // Chỉ ô lọc có đường viền; xem trước gọn nhẹ có tiêu đề phân tách.
    expect(lines.filter(line => line.includes('╭'))).toHaveLength(1);
    expect(lines.join('\n')).toContain('older line two');
    expect(lines.at(-1)).toBe('  ↑/↓ navigate · Tab scope · Ctrl+R next · Enter use · Esc cancel');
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

    const solid = await renderSolid(() => <History {...props} />, {width});
    try {
      await settle();
      expect(normalize(solid.frame())).toMatchSnapshot();
    } finally {
      await solid.unmount();
    }
  });
}

test('History normalizes NFD/NFC queries, highlights query matches, uses truncate-start, stacks < 56 cols, and supports mouse', async () => {
  const nfdPrompt = 'Ti\u0065\u0302\u0301ng Vi\u0065\u0323\u0302t git status';
  const nfcQuery = 'ti\u1ebfng';
  expect(filterHistory([nfdPrompt, 'other'], nfcQuery)).toEqual([0]);
  expect(splitQueryMatches(nfdPrompt, nfcQuery)).toEqual([
    {text: 'Ti\u1ebfng', match: true},
    {text: ' Vi\u1ec7t git status', match: false},
  ]);

  const selected: number[] = [];
  const accepted: number[] = [];
  const scrolled: number[] = [];
  const longQuery = 'prefix-part-that-clips-end-keyword';
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await engine.initialize();
  const [activeIndex, setActiveIndex] = createSignal(0);
  const view = await renderSolid(
    () => (
      <History
        query={longQuery}
        matches={['first prompt', 'second alpha prompt', 'third prompt']}
        selected={activeIndex()}
        width={48}
        onSelect={index => {
          selected.push(index);
          setActiveIndex(index);
        }}
        onAccept={index => accepted.push(index)}
        onScroll={delta => scrolled.push(delta)}
      />
    ),
    {width: 48, themeEngine: engine},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('end-keyword▏');
    // Single-line prompts fit their row, so no preview block is rendered.
    const lines = frame.split('\n');
    expect(frame).not.toContain('Preview');
    expect(lines.every(line => Bun.stringWidth(line) <= 48)).toBe(true);

    // Click row 1 (y=6: 0=rule, 1=title, 2-4=filter box, 5=item0, 6=item1) selects it, clicking again accepts it.
    await view.mockMouse.click(4, 6);
    await view.flush();
    expect(selected).toEqual([1]);
    await view.mockMouse.click(4, 6);
    expect(accepted).toEqual([1]);
    await view.mockMouse.scroll(4, 5, 'down');
    expect(scrolled).toEqual([1]);
  } finally {
    await view.unmount();
  }
});

test('History renders Vietnamese localization (session/project/everywhere, relative ages, badges) and clickable scope pills', async () => {
  expect(historyScopeLabel('session', 'vi')).toBe('Phiên này');
  expect(historyScopeLabel('project', 'vi')).toBe('Dự án');
  expect(historyScopeLabel('everywhere', 'vi')).toBe('Mọi nơi');
  const now = Date.parse('2026-12-16T15:30:00Z');
  expect(historyAge('2026-12-16T15:29:40Z', now, 'vi')).toBe('vừa xong');
  expect(historyAge('2026-12-16T15:25:00Z', now, 'vi')).toBe('5p trước');
  expect(historyAge('2026-12-16T12:30:00Z', now, 'vi')).toBe('3g trước');

  const pickedScopes: string[] = [];
  const view = await renderSolid(
    () => (
      <UiLanguageProvider initialLanguage="vi">
        <History
          query=""
          scope="session"
          matches={['!git status', '/search', 'prompt thường']}
          timestamps={['2026-12-16T15:29:50Z', '2026-12-16T15:25:00Z', '2026-12-16T12:30:00Z']}
          selected={0}
          width={96}
          onScopeChange={next => pickedScopes.push(next)}
        />
      </UiLanguageProvider>
    ),
    {width: 96},
  );
  try {
    const frame = view.frame();
    expect(frame).toContain('Tìm lời nhắc');
    expect(frame).toContain('Phiên này');
    expect(frame).toContain('Dự án');
    expect(frame).toContain('Mọi nơi');
    expect(frame).toContain('Gõ để lọc lịch sử…');
    expect(frame).toContain('shell');
    expect(frame).toContain('lệnh');
    expect(frame).toContain('↑/↓ chọn · Tab phạm vi · Ctrl+R kế tiếp · Enter dùng · Esc hủy');
    const lines = frame.split('\n');
    expect(lines.every(line => Bun.stringWidth(line) <= 96)).toBe(true);

    // Click vào pill "Dự án" trên dòng tiêu đề (y=1).
    const headerLine = lines[1]!;
    const projectCol = Bun.stringWidth(headerLine.slice(0, headerLine.indexOf('Dự án')));
    await view.mockMouse.click(projectCol + 1, 1);
    expect(pickedScopes).toEqual(['project']);
  } finally {
    await view.unmount();
  }
});
