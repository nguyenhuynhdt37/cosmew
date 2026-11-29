/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {Markdown, MarkdownComputations} from './markdown';
import {renderSolid} from '../testing/render-solid';

test('a changing Markdown tail publishes only its own token source', async () => {
  const initial =
    '# Completed heading\n\n' +
    Array.from({length: 18}, (_, at) => `completed paragraph ${at}\n\n`).join('') +
    'live tail';
  const [source, setSource] = createSignal(initial);
  const counts = new Map<string, number>();
  const view = await renderSolid(() => (
    <MarkdownComputations.Provider value={key => counts.set(key, (counts.get(key) ?? 0) + 1)}>
      <Markdown text={source()} width={80} streaming />
    </MarkdownComputations.Provider>
  ));
  try {
    counts.clear();
    for (let n = 0; n < 20; n++) {
      setSource(text => text + ' next');
      await view.flush();
    }
    expect(counts.size).toBe(1);
    expect([...counts.values()]).toEqual([20]);
    expect(view.frame()).toContain('Completed heading');
    expect(view.frame()).toContain('live tail next');
  } finally {
    await view.unmount();
  }
});
