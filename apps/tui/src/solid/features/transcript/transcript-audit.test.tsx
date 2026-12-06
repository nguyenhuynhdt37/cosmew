/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {ScrollBoxRenderable, TextAttributes, type Renderable} from '@opentui/core';
import type {WorkspaceDiffReport} from '@cosmew/contracts';
import {createRoot, createSignal} from 'solid-js';
import {findMatches, searchExcerpt} from '../../../core/features/transcript/search';
import {renderSolid} from '../../testing/render-solid';
import {Box, Markdown} from '../../ui';
import {DiffSidePanel, diffPanelLayout} from '../diff/panel';
import {SearchBar} from './search-bar';
import {TranscriptViewport, useTranscriptViewport} from './viewport';
import type {TranscriptItem} from '.';

const descendants = (node: Renderable): Renderable[] =>
  node.getChildren().flatMap(child => [child, ...descendants(child)]);

const scrollOf = (view: Awaited<ReturnType<typeof renderSolid>>) => {
  const node = descendants(view.renderer.root).find(entry => entry instanceof ScrollBoxRenderable);
  if (!(node instanceof ScrollBoxRenderable)) throw new Error('Missing native transcript scrollbox');
  return node;
};

test('unfocused DiffSidePanel yields alt+up/alt+down to TranscriptViewport while retaining ctrl+up/ctrl+down in split 120x40', async () => {
  const report: WorkspaceDiffReport = {
    workspace: '/w',
    gitAvailable: true,
    state: 'ready',
    totalAdditions: 2,
    totalDeletions: 0,
    files: [
      {
        path: 'first.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        lines: [{type: 'add', oldLine: null, newLine: 1, content: 'DIFF_FIRST_CONTENT'}],
      },
      {
        path: 'second.ts',
        status: 'added',
        additions: 1,
        deletions: 0,
        lines: [{type: 'add', oldLine: null, newLine: 1, content: 'DIFF_SECOND_CONTENT'}],
      },
    ],
  };
  const items: TranscriptItem[] = [
    {
      id: 'turn-1',
      role: 'assistant',
      content: 'Answer summary',
      parts: [
        {kind: 'reasoning', text: 'REASONING_DETAIL_ONE'},
        {kind: 'tools', callIds: ['read-1']},
        {kind: 'text', text: 'Answer summary'},
      ],
      toolCalls: [{id: 'read-1', name: 'read', input: {path: 'src/a.ts'}}],
      toolResults: [{callId: 'read-1', name: 'read', status: 'ok', content: 'TOOL_DETAIL_LINE'}],
    },
  ];
  const layout = diffPanelLayout(120, true);
  const [diffFocused, setDiffFocused] = createSignal(false);
  const view = await renderSolid(
    () => (
      <Box width={120} height={40}>
        <Box width={layout.mainWidth} height={40} flexDirection="column">
          <TranscriptViewport items={items} width={layout.mainWidth} rows={40} animate={false} />
        </Box>
        <DiffSidePanel
          report={report}
          width={layout.panelWidth}
          height={40}
          focused={diffFocused()}
          onFocus={() => setDiffFocused(true)}
          onBlur={() => setDiffFocused(false)}
        />
      </Box>
    ),
    {width: 120, rows: 40},
  );
  try {
    expect(view.frame()).toContain('DIFF_FIRST_CONTENT');
    expect(view.frame()).not.toContain('REASONING_DETAIL_ONE');
    await view.press('\x1b[1;3B'); // Alt+Down -> focuses first transcript activity (reasoning)
    expect(view.frame()).toContain('› ✻ Thinking…');
    expect(view.frame()).toContain('DIFF_FIRST_CONTENT');
    await view.press('\x1b\r'); // Alt+Enter -> expands reasoning
    expect(view.frame()).toContain('REASONING_DETAIL_ONE');
    await view.press('\x1b\r'); // Alt+Enter -> collapses reasoning
    expect(view.frame()).not.toContain('REASONING_DETAIL_ONE');
    await view.press('\x1b[1;3B'); // Alt+Down -> moves focus to tool summary
    await view.press('\x1b\r'); // Alt+Enter -> expands tool summary
    expect(view.frame()).toContain('Read(src/a.ts)');
    await view.press('\x1b[1;3A'); // Alt+Up -> moves focus within transcript without moving diff file
    expect(view.frame()).toContain('DIFF_FIRST_CONTENT');

    // Ctrl+Down still cycles files on the unfocused DiffSidePanel.
    await view.press('\x1b[1;5B');
    expect(view.frame()).toContain('DIFF_SECOND_CONTENT');
    await view.press('\x1b[1;5A');
    expect(view.frame()).toContain('DIFF_FIRST_CONTENT');

    // Once DiffSidePanel is focused, Alt+Down belongs to DiffPanel.
    setDiffFocused(true);
    await view.flush();
    await view.press('\x1b[1;3B');
    expect(view.frame()).toContain('DIFF_SECOND_CONTENT');
  } finally {
    await view.unmount();
  }
});

test('SearchBar supports bracketed paste, Ctrl+V, Cmd+V with CRLF normalization, and grapheme backspace', async () => {
  const [query, setQuery] = createSignal('');
  let clipboard = 'alpha\r\nbeta';
  let closed: boolean | undefined;
  const view = await renderSolid(
    () => (
      <SearchBar
        query={query()}
        onChange={setQuery}
        onClose={keep => {
          closed = keep;
        }}
        width={80}
        readClipboard={async () => clipboard}
      />
    ),
    {width: 80, rows: 6},
  );
  try {
    await view.mockInput.pasteBracketedText('one\r\ntwo\nthree');
    await view.flush();
    expect(query()).toBe('one two three');

    await view.mockInput.pressKey('u', {ctrl: true});
    await view.flush();
    expect(query()).toBe('');

    await view.press('\x16');
    await Bun.sleep(10);
    await view.flush();
    expect(query()).toBe('alpha beta');

    clipboard = '\r\ngamma';
    await view.press('\x1b[118;9u');
    await Bun.sleep(10);
    await view.flush();
    expect(query()).toBe('alpha beta gamma');

    // Grapheme-aware backspace removes combining NFD syllable and ZWJ emoji atomically.
    setQuery('a\u0302\u0301');
    await view.flush();
    await view.press('\x7f');
    expect(query()).toBe('');

    setQuery('hi👨‍👩‍👧');
    await view.flush();
    await view.press('\x7f');
    expect(query()).toBe('hi');
    expect(closed).toBeUndefined();
  } finally {
    await view.unmount();
  }
});

test('collectMatches handles Vietnamese NFD combining marks without splitting base characters and accents', async () => {
  const nfdText = 'tie\u0302\u0301ng Vie\u0323\u0302t và tiếng';
  const index = [nfdText];

  // Partial ASCII query extends across all trailing combining marks.
  const partialMatches = findMatches(index, 'e');
  expect(partialMatches.map(m => nfdText.slice(m.start, m.end))).toEqual(['e\u0302\u0301', 'e\u0323\u0302']);

  const prefixMatches = findMatches(index, 'tie\u0302');
  expect(prefixMatches.map(m => nfdText.slice(m.start, m.end))).toEqual(['tie\u0302\u0301']);

  // NFC query matches both NFD and NFC occurrences cleanly, and never starts inside a combining sequence.
  const nfcQueryMatches = findMatches(index, 'tiếng');
  expect(nfcQueryMatches.map(m => nfdText.slice(m.start, m.end))).toEqual(['tie\u0302\u0301ng', 'tiếng']);

  const mixedOrderMatches = findMatches(index, 'việt');
  expect(mixedOrderMatches.map(m => nfdText.slice(m.start, m.end))).toEqual(['Vie\u0323\u0302t']);

  const markOnlyMatches = findMatches(['ba\u0301n'], '\u0301');
  expect(markOnlyMatches.map(m => 'ba\u0301n'.slice(m.start, m.end))).toEqual(['a\u0301']);

  const excerpt = searchExcerpt('x'.repeat(200) + 'tie\u0302\u0301ng', {itemIndex: 0, start: 202, end: 205}, 40);
  expect(excerpt.text.slice(excerpt.start, excerpt.end)).toBe('e\u0302\u0301');

  // Verify in live TranscriptViewport highlighting that the inverse span holds base + all combining marks.
  const view = await renderSolid(
    () => (
      <TranscriptViewport
        items={[{id: 'vn', role: 'assistant', content: 'tie\u0302\u0301ng'}]}
        width={60}
        rows={12}
        detailed
        animate={false}
      />
    ),
    {width: 60, rows: 12},
  );
  try {
    await view.press('/');
    await view.press('e');
    await view.waitForFrame(frame => frame.includes('1 of 1'));
    const spans = view.captureSpans().lines.flatMap(line => line.spans);
    const highlighted = spans.find(
      span => Boolean(span.attributes & TextAttributes.INVERSE) && span.text.includes('e'),
    );
    expect(highlighted?.text).toBe('e\u0302\u0301');
  } finally {
    await view.unmount();
  }
});

test('useTranscriptViewport caches measured height by item.id and width across streaming object updates', () => {
  createRoot(dispose => {
    const initial: TranscriptItem[] = Array.from({length: 14}, (_, index) => ({
      id: `item-${index}`,
      role: 'assistant',
      content: index === 13 ? 'streaming line\n'.repeat(35) : `message ${index}`,
      streaming: index === 13,
    }));
    const [list, setList] = createSignal<readonly TranscriptItem[]>(initial);
    const [width, setWidth] = createSignal(80);
    const anchors = new Map<string, Renderable>();
    const state = useTranscriptViewport({
      items: list,
      width,
      detailed: () => false,
      rows: () => 20,
      scrollTop: () => undefined,
      anchors,
    });
    anchors.set('item-13', {height: 41, isDestroyed: false} as Renderable);
    state.measure(new Set(['item-13']));
    const lastIndex = initial.length - 1;
    expect(state.offsets()[lastIndex + 1]! - state.offsets()[lastIndex]!).toBe(42);

    // Replace streaming item with a new object reference sharing item.id; must not drop to 24-row streaming estimate.
    setList(prev => prev.map(item => (item.id === 'item-13' ? {...item, content: item.content + 'delta'} : item)));
    expect(state.offsets()[lastIndex + 1]! - state.offsets()[lastIndex]!).toBe(42);

    // Finishing the turn keeps the cached height until re-measured.
    setList(prev => prev.map(item => (item.id === 'item-13' ? {...item, streaming: false} : item)));
    expect(state.offsets()[lastIndex + 1]! - state.offsets()[lastIndex]!).toBe(42);

    // Width change invalidates the cached measurement bucket for that width.
    setWidth(40);
    expect(state.offsets()[lastIndex + 1]! - state.offsets()[lastIndex]!).not.toBe(42);
    dispose();
  });
});

test('TranscriptViewport preserves scroll anchor when !stickToBottom while upper heights measure and tail streams', async () => {
  const initial: TranscriptItem[] = Array.from({length: 20}, (_, index) => ({
    id: `turn-${index}`,
    role: 'assistant',
    content: Array.from({length: 12}, (_, row) => `ITEM_${index}_ROW_${row}`).join('\n'),
  }));
  const [list, setList] = createSignal<TranscriptItem[]>(initial);
  const view = await renderSolid(() => <TranscriptViewport items={list()} width={80} rows={16} animate={false} />, {
    width: 80,
    rows: 16,
  });
  try {
    const scroll = scrollOf(view);
    // Page up away from the bottom so !stickToBottom is active.
    await view.press('\x1b[5~');
    await view.press('\x1b[5~');
    await view.press('\x1b[5~');
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');

    // Pick a concrete marker currently visible near the top of the viewport.
    const visibleLines = view.frame().split('\n');
    const anchorLine = visibleLines.find(line => /ITEM_\d+_ROW_\d+/.test(line))!;
    expect(anchorLine).toBeDefined();
    const anchorRowBefore = visibleLines.indexOf(anchorLine);

    // Stream updates to the last item (creating new object references) and append another long item below.
    for (let step = 0; step < 5; step++) {
      setList(prev =>
        prev.map((item, idx) =>
          idx === prev.length - 1
            ? {
                ...item,
                streaming: step < 4,
                content: item.content + `\nSTREAM_CHUNK_${step}\n` + 'extra\n'.repeat(10),
              }
            : item,
        ),
      );
      await view.flush();
    }

    expect(view.frame()).toContain('Jump to bottom');
    expect(view.frame()).toContain(anchorLine.trim());
    const anchorRowAfter = view.frame().split('\n').indexOf(anchorLine);
    expect(anchorRowAfter).toBe(anchorRowBefore);
    expect(scroll.scrollTop).toBeGreaterThan(0);
  } finally {
    await view.unmount();
  }
});

test('Markdown stacked table cards use full available innerWidth instead of narrow cellWidth', async () => {
  const tableMd = [
    '| Key | Description | Status | Owner | Notes |',
    '| --- | --- | --- | --- | --- |',
    '| alpha | Fits on a single line cleanly | active | core | More details wrap cleanly here |',
  ].join('\n');

  // 5 columns * 8 = 40 -> width 38 triggers stacked table cards; cellWidth would be only 6!
  const narrow = await renderSolid(() => <Markdown text={tableMd} width={38} />, {width: 38, rows: 24});
  try {
    const lines = narrow.frame().split('\n').filter(Boolean);
    // "Description: Fits on a single line" fits within innerWidth (38 - 13 = 25 -> wraps cleanly in 2 lines, NOT 5+ lines of width 6).
    const descriptionIndex = lines.findIndex(line => line.includes('Description:'));
    expect(descriptionIndex).toBeGreaterThanOrEqual(0);
    expect(lines[descriptionIndex]).toContain('Description: Fits on a single line');
    expect(lines.every(line => Bun.stringWidth(line) <= 38)).toBe(true);
    expect(lines.length).toBeLessThan(10);
  } finally {
    await narrow.unmount();
  }

  // Wide table (>= 5 * 8 = 40) keeps horizontal table columns intact.
  const wide = await renderSolid(() => <Markdown text={tableMd} width={60} />, {width: 60, rows: 20});
  try {
    expect(wide.frame()).toContain('────');
    expect(wide.frame()).not.toContain('Description:');
  } finally {
    await wide.unmount();
  }

  // Overly long header drops the value onto the next row so it gets full width instead of 1-column wrapping.
  const longHeaderMd = [
    '| VeryLongHeaderColumn | B | C | D |',
    '| --- | --- | --- | --- |',
    '| compact_value_here | 2 | 3 | 4 |',
  ].join('\n');
  const longHeaderView = await renderSolid(() => <Markdown text={longHeaderMd} width={24} />, {width: 24, rows: 16});
  try {
    expect(longHeaderView.frame()).toContain('VeryLongHeaderColumn:\ncompact_value_here');
  } finally {
    await longHeaderView.unmount();
  }
});

test('TranscriptViewport keeps !stickToBottom reading row pinned when upper unmeasured items shrink from detailed tool estimate', async () => {
  const items: TranscriptItem[] = Array.from({length: 28}, (_, index) => ({
    id: `detail-${index}`,
    role: 'assistant',
    content: `TURN_${String(index).padStart(2, '0')}_MARKER`,
    toolCalls: [{id: `call-${index}`, name: 'read', input: {path: `src/f-${index}.ts`}}],
    toolResults: [{callId: `call-${index}`, name: 'read', status: 'ok', content: 'ok'}],
    parts: [
      {kind: 'tools', callIds: [`call-${index}`]},
      {kind: 'text', text: `TURN_${String(index).padStart(2, '0')}_MARKER`},
    ],
  }));
  const [list, setList] = createSignal(items);
  const view = await renderSolid(
    () => <TranscriptViewport items={list()} width={80} rows={16} detailed animate={false} />,
    {width: 80, rows: 16},
  );
  try {
    const scroll = scrollOf(view);
    // Scroll up into previously unmounted history where detailed estimates (18 rows) exceed actual height (~5 rows).
    await view.press('\x1b[5~');
    await view.press('\x1b[5~');
    await Bun.sleep(20);
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');

    const anchorLine = view
      .frame()
      .split('\n')
      .find(line => /TURN_\d+_MARKER/.test(line))!;
    expect(anchorLine).toBeDefined();
    const anchorRowBefore = view.frame().split('\n').indexOf(anchorLine);

    // Trigger updates to the bottom streaming item while reading above.
    setList(prev =>
      prev.map((item, idx) =>
        idx === prev.length - 1 ? {...item, streaming: true, content: item.content + ' live'} : item,
      ),
    );
    await Bun.sleep(20);
    await view.flush();

    expect(view.frame()).toContain('Jump to bottom');
    expect(view.frame().split('\n').indexOf(anchorLine)).toBe(anchorRowBefore);
    expect(scroll.scrollTop).toBeGreaterThan(0);
  } finally {
    await view.unmount();
  }
});

test('TranscriptViewport does not snap back to bottom when scrolled slightly up during streaming object updates', async () => {
  const initial: TranscriptItem[] = Array.from({length: 16}, (_, index) => ({
    id: `near-${index}`,
    role: 'assistant',
    content:
      index === 15 ? Array.from({length: 36}, (_, row) => `STREAM_ROW_${row}`).join('\n') : `history item ${index}`,
    streaming: index === 15,
  }));
  const [list, setList] = createSignal(initial);
  const view = await renderSolid(() => <TranscriptViewport items={list()} width={80} rows={14} animate={false} />, {
    width: 80,
    rows: 14,
  });
  try {
    const scroll = scrollOf(view);
    // Scroll up only 3 rows from the bottom (!stickToBottom with small back()).
    await view.press('\x1b[A');
    await view.press('\x1b[A');
    await view.press('\x1b[A');
    await view.flush();
    expect(view.frame()).toContain('Jump to bottom');
    const detachedTop = scroll.scrollTop;

    // Emit new object references for the 36-row streaming tail (> 24-row estimate cap).
    for (let i = 0; i < 4; i++) {
      setList(prev =>
        prev.map((item, idx) => (idx === prev.length - 1 ? {...item, content: item.content + ` d${i}`} : item)),
      );
      await view.flush();
    }

    expect(view.frame()).toContain('Jump to bottom');
    expect(scroll.scrollTop).toBe(detachedTop);
  } finally {
    await view.unmount();
  }
});
