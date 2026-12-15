/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {TextBuffer} from '@opentui/core';
import {createSignal} from 'solid-js';
import {Markdown} from './main';
import {MarkdownComputations} from './types';
import {renderSolid} from '../../../testing/render-solid';

test('a changing Markdown tail publishes only its own token source', async () => {
  const initial =
    '# Completed heading\n\n' +
    Array.from({length: 18}, (_, at) => `completed paragraph ${at}\n\n`).join('') +
    'live tail';
  const [source, setSource] = createSignal(initial);
  const counts = new Map<string, number>();
  const view = await renderSolid(() => (
    <MarkdownComputations.Provider value={key => counts.set(key, (counts.get(key) ?? 0) + 1)}>
      <Markdown text={source()} sourceOffset={source().indexOf('# Completed')} width={80} streaming />
    </MarkdownComputations.Provider>
  ));
  const append = spyOn(TextBuffer.prototype, 'append');
  try {
    counts.clear();
    for (let n = 0; n < 20; n++) {
      setSource(text => text + ' next');
      await view.flush();
    }
    const projections = counts.get('projection') ?? 0;
    const blockUpdates = [...counts.values()].reduce((sum, count) => sum + count, 0) - projections;
    console.info(
      `P5 Markdown / 20 in-line deltas: ${projections} Solid projections, ${blockUpdates} Markdown computations, ${append.mock.calls.length} native appends`,
    );
    expect(counts.size).toBe(1);
    expect(counts.get('projection')).toBe(20);
    expect(append).toHaveBeenCalledTimes(20);
    expect(view.frame()).toContain('Completed heading');
    expect(view.frame()).toContain('live tail next');
  } finally {
    append.mockRestore();
    await view.unmount();
  }
});

for (const [name, source, close] of [
  ['paragraph', 'A paragraph with **bold**, `inline code`, and [a link](https://example.com).', '\n\n'],
  ['heading', '## An *emphasized* heading', '\n'],
  ['list', '9. First *point*\n10. Next `point`', '\n\nFinal paragraph\n\n'],
  ['fence', '```ts\nconst answer = 42;\n  console.log(answer);', '\n```\n'],
] as const) {
  test(`the open ${name} matches plain Markdown as its block settles`, async () => {
    const [text, setText] = createSignal<string>(source);
    const [streaming, setStreaming] = createSignal(true);
    const counts: string[] = [];
    const view = await renderSolid(() => (
      <MarkdownComputations.Provider value={key => counts.push(key)}>
        <Markdown text={text()} width={80} streaming={streaming()} />
      </MarkdownComputations.Provider>
    ));
    const final = await renderSolid(() => <Markdown text={source + close} width={80} />);
    try {
      const provisional = view.frame();
      expect(provisional).not.toBe('');
      expect(counts).toEqual(['projection']);
      counts.length = 0;
      setText(source + close);
      await view.flush();
      expect(view.frame()).toBe(final.frame());
      expect(final.frame().startsWith(provisional)).toBe(true);
      const completedBlocks = counts.filter(key => key !== 'projection' && !key.endsWith(':space'));
      expect(new Set(completedBlocks).size).toBeGreaterThan(0);
      if (name !== 'list') expect(completedBlocks).toHaveLength(1);
      counts.length = 0;
      setStreaming(false);
      await view.flush();
      expect(view.frame()).toBe(final.frame());
      expect(counts.filter(key => key !== 'projection')).toHaveLength(0);
    } finally {
      await final.unmount();
      await view.unmount();
    }
  });
}
