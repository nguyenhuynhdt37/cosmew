/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {buildKeymap} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {renderSolid} from '../../testing/render-solid';
import {DetailedFooter} from './detailed-footer';
import {TranscriptLegend} from './legend';
import {SearchBar} from './search-bar';

afterEach(() => keymapStore.reset());

const PARITY_REF = `${import.meta.dir}/../../../../../../docs/delivery/tui-v4/reference/transcript-2.1.330`;
const normalize = (line: string) =>
  line
    .replace(/Claude Code|Cosmew/g, '<product>')
    .replace(/open in (?:code|editor)/g, 'open in <editor>')
    .trimEnd();
async function reference(width: number, name: string) {
  const rows = (await Bun.file(`${PARITY_REF}/${width}x36-${name}.txt`).text())
    .split('\n')
    .map(line => /^\d+\|(.*)$/.exec(line)?.[1] ?? '');
  return rows
    .slice(rows.findIndex(row => row.startsWith('─')))
    .map(normalize)
    .filter(Boolean);
}
for (const width of [100, 40]) {
  test(`native detailed footer matches the reference at ${width} columns`, async () => {
    const view = await renderSolid(() => <DetailedFooter width={width} editorName="editor" />, {width});
    try {
      const got = view.frame().split('\n').map(normalize).filter(Boolean);
      if (width === 40) {
        expect(got).toEqual(['─'.repeat(40), '  Detailed transcript · ctrl+o back']);
      } else {
        expect(got).toEqual(await reference(width, '01-ctrl-o'));
      }
    } finally {
      await view.unmount();
    }
  });
  test(`native transcript legend matches the reference at ${width} columns`, async () => {
    const view = await renderSolid(() => <TranscriptLegend width={width} editorName="editor" />, {width});
    try {
      expect(view.frame().split('\n').map(normalize).filter(Boolean)).toEqual(await reference(width, '02-help'));
    } finally {
      await view.unmount();
    }
  });
  test(`native 03-search-empty matches the reference at ${width} columns`, async () => {
    const view = await renderSolid(() => <SearchBar width={width} query="" onChange={() => {}} onClose={() => {}} />, {
      width,
    });
    try {
      expect(view.frame().split('\n').map(normalize).filter(Boolean)).toEqual(
        await reference(width, '03-search-empty'),
      );
    } finally {
      await view.unmount();
    }
  });
  test(`native 05-search-no-match renders cursor caret and bounded window at ${width} columns`, async () => {
    const view = await renderSolid(
      () => (
        <SearchBar
          width={width}
          query="zz_transcript_no_match_98371"
          badge="no matches"
          onChange={() => {}}
          onClose={() => {}}
        />
      ),
      {width},
    );
    try {
      const got = view.frame().split('\n').map(normalize).filter(Boolean);
      expect(got).toEqual(
        width === 40
          ? ['─'.repeat(40), '  ⌕ …cript_no_match_98371▏  no matches']
          : [
              '─'.repeat(100),
              '  ⌕ zz_transcript_no_match_98371▏                                       no matches · esc to cancel',
            ],
      );
    } finally {
      await view.unmount();
    }
  });
}

test('footer and legend refresh after a live keymap remap', async () => {
  const view = await renderSolid(
    () => (
      <box flexDirection="column">
        <DetailedFooter width={140} editorName="code" />
        <TranscriptLegend width={140} />
      </box>
    ),
    {width: 140},
  );
  try {
    expect(view.frame()).toContain('↑/↓ to scroll · v to open in code · ? for shortcuts');
    keymapStore.set(
      buildKeymap(
        JSON.stringify({
          bindings: [
            {context: 'Global', bindings: {'ctrl+o': null, 'alt+t': 'app:toggleTranscript'}},
            {context: 'Transcript', bindings: {v: null, x: 'transcript:openEditor', '?': null, h: 'transcript:help'}},
          ],
        }),
      ),
    );
    await view.flush();
    expect(view.frame()).toContain('alt+t to toggle');
    expect(view.frame()).toContain('x to open in code · h for shortcuts');
    expect(view.frame()).toContain('h to close');
  } finally {
    await view.unmount();
  }
});

test('search edits current reactive query, removes one Unicode codepoint and reports keep or cancel', async () => {
  const [query, setQuery] = createSignal('');
  const [count, setCount] = createSignal(0);
  const closed: boolean[] = [];
  const view = await renderSolid(
    () => (
      <SearchBar
        width={100}
        query={query()}
        count={count()}
        badge={`${count()} matches`}
        onChange={setQuery}
        onClose={keep => closed.push(keep)}
      />
    ),
    {width: 100},
  );
  try {
    await view.press('a');
    await view.press('b');
    expect(query()).toBe('ab');
    setQuery('a😀');
    await view.press('\x7f');
    expect(query()).toBe('a');
    setCount(2);
    await view.flush();
    expect(view.frame()).toContain('2 matches · enter to keep · esc to cancel');
    await view.press('\x15');
    expect(query()).toBe('');
    await view.press('\r');
    await view.press('\x1b');
    expect(closed).toEqual([true, false]);
  } finally {
    await view.unmount();
  }
});

test('detailed footer responds to changing status and search props', async () => {
  const [search, setSearch] = createSignal(false);
  const [status, setStatus] = createSignal<'working' | 'dialog waiting'>('working');
  const view = await renderSolid(
    () => (
      <DetailedFooter width={140} status={status()} searchActive={search()} badge={search() ? '2 of 7' : undefined} />
    ),
    {width: 140},
  );
  try {
    expect(view.frame()).toContain('working · Showing detailed transcript');
    setSearch(true);
    setStatus('dialog waiting');
    await view.flush();
    expect(view.frame()).toContain('dialog waiting · Showing detailed transcript');
    expect(view.frame()).toContain('n/N to navigate');
    expect(view.frame()).toContain('2 of 7');
  } finally {
    await view.unmount();
  }
});
