/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {Transcript} from './main';
import {TranscriptComputations} from './contexts';
import type {TranscriptItem} from './model';
import {renderSolid} from '../../testing/render-solid';

test('200 mounted transcript items execute only the streaming item computation per delta', async () => {
  let current: TranscriptItem[] = Array.from({length: 200}, (_, at) => ({
    id: String(at),
    role: 'assistant',
    content: `answer ${at}`,
    streaming: at === 199,
  }));
  const [items, setItems] = createSignal(current);
  const calls: string[] = [];
  const view = await renderSolid(() => (
    <TranscriptComputations.Provider value={(phase, id) => calls.push(`${phase}:${id}`)}>
      <Transcript items={items()} width={80} animate={false} isActive />
    </TranscriptComputations.Provider>
  ));
  try {
    calls.length = 0;
    for (let delta = 0; delta < 10; delta++) {
      current = [...current.slice(0, -1), {...current.at(-1)!, content: current.at(-1)!.content + 'x'}];
      setItems(current);
      await view.flush();
    }
    console.info('P2 transcript computations / 10 deltas / 200 items', calls.length);
    expect(calls).toHaveLength(30);
    expect(new Set(calls)).toEqual(new Set(['item:199', 'presentation:199', 'entries:199']));
  } finally {
    await view.unmount();
  }
});
