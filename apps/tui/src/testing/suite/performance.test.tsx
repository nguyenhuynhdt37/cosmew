/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {resolveRenderLib} from '@opentui/core';
import {renderSolid} from '../render-solid';
import {TranscriptViewport} from '../../features/transcript/viewport/main';
import {reduceTranscript} from '../../features/transcript/state/reducer';
import type {TranscriptItem} from '../../features/transcript/model';

// Count real scene allocations, including nodes destroyed before the next frame.
// A final tree size assertion would miss the frame-by-frame remount regression.
for (const mixed of [false, true])
  test(`streaming 200 deltas retains the item and Markdown tail scene nodes (tools: ${mixed})`, async () => {
    const [items, setItems] = createSignal<TranscriptItem[]>([
      {
        id: 'answer',
        role: 'assistant',
        content: 'Start',
        streaming: true,
        ...(mixed
          ? {
              reasoning: 'Settled reasoning',
              toolCalls: [{id: 'read', name: 'read', input: {path: 'note.txt'}}],
              toolResults: [{callId: 'read', name: 'read', status: 'ok' as const, content: 'A note'}],
            }
          : {}),
      },
    ]);
    const view = await renderSolid(
      () => <TranscriptViewport items={items()} width={120} rows={32} animate={false} showSpinner={false} />,
      {width: 120, rows: 40},
    );
    const creations = spyOn(view.renderer.nativeScene, 'createNode');
    try {
      for (let delta = 0; delta < 200; delta++) {
        setItems(
          reduceTranscript({items: items()}, {type: 'event', event: {type: 'textDelta', text: ' word'}, now: delta})
            .items,
        );
        await view.flush();
      }
      console.log(`Phase P stream (tools: ${mixed}): ${creations.mock.calls.length} scene nodes / 200 deltas`);
      expect(view.frame()).toContain('word');
      expect(creations.mock.calls.length).toBeLessThanOrEqual(8);
      expect(resolveRenderLib()).toBe(resolveRenderLib());
    } finally {
      creations.mockRestore();
      await view.unmount();
    }
  }, 20_000);

test('ten PgUp keys allocate only newly visible transcript rows', async () => {
  const items: TranscriptItem[] = Array.from({length: 200}, (_, at) => ({
    id: `item-${at}`,
    role: 'assistant',
    content: `Message ${at}`,
  }));
  const view = await renderSolid(() => <TranscriptViewport items={items} width={120} rows={32} animate={false} />, {
    width: 120,
    rows: 40,
  });
  const creations = spyOn(view.renderer.nativeScene, 'createNode');
  try {
    for (let key = 0; key < 10; key++) await view.press('\x1b[5~');
    console.log(`Phase P PgUp: ${creations.mock.calls.length} scene nodes / 10 keys`);
    // Each half-page reveals at most ten two-row items, with overscan. Each
    // simple answer uses eight native nodes; overlapping rows must survive.
    const mountedItems = creations.mock.calls.map(([node]) => node.id).filter(id => id.startsWith('transcript-item:'));
    console.log(`Phase P PgUp: ${mountedItems.length} newly visible items`);
    expect(new Set(mountedItems).size).toBe(mountedItems.length);
    expect(mountedItems.length).toBeLessThanOrEqual(100);
    expect(creations.mock.calls.length).toBeLessThanOrEqual(mountedItems.length * 8 + 4);
    expect(view.frame()).not.toContain('Message 199');
  } finally {
    creations.mockRestore();
    await view.unmount();
  }
}, 20_000);

test('a tail edit writes changed cells without repainting static transcript rows', async () => {
  const {Writable} = await import('node:stream');
  const writes: Buffer[] = [];
  const stdout = Object.assign(
    new Writable({
      write(chunk, _encoding, done) {
        writes.push(Buffer.from(chunk));
        done();
      },
    }),
    {
      isTTY: true,
      columns: 120,
      rows: 40,
      getColorDepth: () => 24,
    },
  ) as NodeJS.WriteStream;
  const history: TranscriptItem[] = Array.from({length: 8}, (_, at) => ({
    id: `fixed-${at}`,
    role: 'assistant',
    content: `STATIC_ROW_${at}`,
  }));
  const [tail, setTail] = createSignal('A streaming tail');
  const view = await renderSolid(
    () => (
      <TranscriptViewport
        items={[...history, {id: 'tail', role: 'assistant', content: tail(), streaming: true}]}
        width={120}
        rows={32}
        animate={false}
        showSpinner={false}
      />
    ),
    {width: 120, rows: 40, stdout, terminalSetup: true},
  );
  try {
    const before = Buffer.concat(writes).length;
    writes.length = 0;
    setTail('A streaming tail changed');
    await view.flush();
    const update = Buffer.concat(writes);
    console.log(`Phase P output: initial ${before} bytes; tail edit ${update.length} bytes`);
    expect(view.frame()).toContain('tail changed');
    expect(update.length).toBeGreaterThan(0);
    expect(update.length).toBeLessThan(512);
    expect(update.toString()).not.toContain('STATIC_ROW');
    expect(view.getNativeStats().cellsUpdated).toBeLessThan(120 * 2);
  } finally {
    await view.unmount();
  }
}, 20_000);

test('incremental Markdown changes token kinds without remounting the answer', async () => {
  const answer = Array.from(
    {length: 8},
    (_, at) =>
      `## Section ${at}\n\nA paragraph with **bold words** and \`code\`.\n\n- first point\n- second point\n\n\`\`\`ts\nconst value = ${at};\n\`\`\`\n\n`,
  ).join('');
  const [items, setItems] = createSignal<TranscriptItem[]>([
    {id: 'markdown', role: 'assistant', content: '', streaming: true},
  ]);
  const view = await renderSolid(
    () => <TranscriptViewport items={items()} width={120} rows={32} animate={false} showSpinner={false} />,
    {width: 120, rows: 40},
  );
  const creations = spyOn(view.renderer.nativeScene, 'createNode');
  try {
    for (let delta = 0; delta < 200; delta++) {
      const text = answer.slice(
        Math.floor((delta * answer.length) / 200),
        Math.floor(((delta + 1) * answer.length) / 200),
      );
      setItems(reduceTranscript({items: items()}, {type: 'event', event: {type: 'textDelta', text}, now: delta}).items);
      await view.flush();
    }
    const remounted = creations.mock.calls.filter(([node]) => node.id === 'transcript-item:markdown').length;
    console.log(`Phase P Markdown: ${creations.mock.calls.length} nodes; ${remounted} answer remounts / 200 deltas`);
    expect(remounted).toBe(0);
    expect(view.frame()).toContain('const value = 7;');
    expect(creations.mock.calls.length).toBeLessThan(answer.split('\n').length * 12);
  } finally {
    creations.mockRestore();
    await view.unmount();
  }
}, 20_000);
