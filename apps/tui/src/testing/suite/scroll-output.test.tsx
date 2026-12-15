/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {Writable} from 'node:stream';
import {createSignal} from 'solid-js';
import type {TranscriptItem} from '../../features/transcript/model';
import {TranscriptViewport} from '../../features/transcript/viewport/main';
import {renderSolid} from '../render-solid';

test('measure native output for 50 appended lines after the transcript fills its viewport', async () => {
  const writes: Buffer[] = [];
  const stdout = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        writes.push(Buffer.from(chunk));
        done();
      },
    }),
    {isTTY: true, columns: 120, rows: 40, getColorDepth: () => 24},
  ) as NodeJS.WriteStream;
  const line = (at: number) => `SCROLL_ROW_${at} ${'fixture output '.repeat(6)}`;
  const initial = '```text\n' + Array.from({length: 60}, (_, at) => line(at)).join('\n');
  const [items, setItems] = createSignal<TranscriptItem[]>([
    {id: 'answer', role: 'assistant', content: initial, streaming: true},
  ]);
  const view = await renderSolid(
    () => (
      <box flexDirection="column" width={120} height={40}>
        <text height={3}>FIXED_HEADER</text>
        <TranscriptViewport items={items()} width={120} rows={32} animate={false} showSpinner={false} />
        <text height={5}>FIXED_COMPOSER</text>
      </box>
    ),
    {width: 120, rows: 40, stdout, terminalSetup: true},
  );
  try {
    expect(view.frame()).toContain('SCROLL_ROW_59');
    expect(view.frame()).not.toContain('SCROLL_ROW_0');
    const bytes: number[] = [];
    let content = initial;
    for (let at = 60; at < 110; at++) {
      const before = view.frame().split('\n');
      writes.length = 0;
      content += '\n' + line(at);
      setItems([{id: 'answer', role: 'assistant', content, streaming: true}]);
      await view.flush();
      const update = Buffer.concat(writes);
      const after = view.frame().split('\n');
      bytes.push(update.length);
      expect(after[0]).toBe('FIXED_HEADER');
      expect(after[35]).toBe('FIXED_COMPOSER');
      expect(after.slice(3, 33)).toEqual(before.slice(4, 34));
      expect(view.frame()).toContain(`SCROLL_ROW_${at}`);
      expect(update.toString()).not.toContain('FIXED_HEADER');
      expect(update.toString()).not.toContain('FIXED_COMPOSER');
      expect(update.length).toBeGreaterThan(0);
      // 0.9.9 currently diffs moved cells; this bounds a repaint, not the <500-byte
      // scroll-region target. Record that unmet target in the Phase P evidence.
      expect(update.length).toBeLessThan(120 * 40 * 2);
    }
    console.log(
      `Phase P3 scrolling append: first ${bytes[0]}; mean ${Math.round(bytes.reduce((sum, size) => sum + size, 0) / bytes.length)}; range ${Math.min(...bytes)}..${Math.max(...bytes)} ANSI bytes/frame / 50 appends at 120×40; target <500 NOT MET`,
    );
  } finally {
    await view.unmount();
  }
});
