/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import {renderSolid} from '../../testing/render-solid';
import {TranscriptViewport} from './viewport';
import type {TranscriptItem} from '.';
const descendants = (node: Renderable): Renderable[] => [node, ...node.getChildren().flatMap(descendants)];
const scrollOf = (node: Renderable) => descendants(node).find(child => 'scrollHeight' in child) as ScrollBoxRenderable;

test('long finished Markdown reserves its full height and mounts only rows near the viewport', async () => {
  const item: TranscriptItem = {
    id: 'prose',
    role: 'assistant',
    content: Array.from({length: 1500}, (_, i) => `line ${i}`).join('\n'),
  };
  const view = await renderSolid(
    () => <TranscriptViewport items={[item]} width={80} rows={24} detailed animate={false} />,
    {width: 80, rows: 24},
  );
  try {
    expect(scrollOf(view.renderer.root).scrollHeight).toBeGreaterThan(1500);
    expect(view.frame()).toContain('line 1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
    await view.press('g');
    expect(view.frame()).toContain('line 0');
    expect(view.frame()).not.toContain('line 1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
  } finally {
    await view.unmount();
  }
});

test('expanded edit diffs reserve the full physical rows with a bounded mounted window', async () => {
  const item: TranscriptItem = {
    id: 'edit',
    role: 'assistant',
    content: '',
    toolCalls: [{id: 'e', name: 'edit', input: {path: 'large.ts'}}],
    toolResults: [
      {
        callId: 'e',
        name: 'edit',
        status: 'ok',
        content: JSON.stringify({
          changes: [
            {
              path: 'large.ts',
              action: 'update',
              diff: '@@ -0,0 +1,1500 @@\n' + Array.from({length: 1500}, (_, i) => `+const row${i} = ${i};`).join('\n'),
            },
          ],
        }),
      },
    ],
  };
  const view = await renderSolid(
    () => <TranscriptViewport items={[item]} width={100} rows={24} detailed animate={false} />,
    {width: 100, rows: 24},
  );
  try {
    expect(scrollOf(view.renderer.root).scrollHeight).toBeLessThan(100);
    await view.press('g');
    await view.press('\x1b[1;3B');
    await view.press('\x1b\r');
    expect(scrollOf(view.renderer.root).scrollHeight).toBeGreaterThan(1500);
    await view.press('G');
    expect(view.frame()).toContain('const row1499');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
    await view.press('g');
    expect(view.frame()).toContain('click to hide full output');
    expect(view.frame()).toContain('const row0');
    expect(descendants(view.renderer.root).length).toBeLessThan(150);
  } finally {
    await view.unmount();
  }
});

test('row windows reuse their cached origin while scrolling', async () => {
  const item: TranscriptItem = {
    id: 'cached-rows',
    role: 'assistant',
    content: Array.from({length: 1500}, (_, at) => `row ${at}`).join('\n'),
  };
  const [width, setWidth] = createSignal(80);
  const view = await renderSolid(
    () => <TranscriptViewport items={[item]} width={width()} rows={24} detailed animate={false} />,
    {width: 80, rows: 24},
  );
  const window = descendants(view.renderer.root).find(
    node => node.height === 1500 && node.getChildren().length > 1 && !!node.onSizeChange,
  )!;
  expect(window).toBeDefined();
  let reads = 0;
  let prototype = Object.getPrototypeOf(window);
  while (!Object.getOwnPropertyDescriptor(prototype, 'y')) prototype = Object.getPrototypeOf(prototype);
  const getY = Object.getOwnPropertyDescriptor(prototype, 'y')!.get!;
  Object.defineProperty(window, 'y', {
    configurable: true,
    get() {
      reads++;
      return getY.call(this);
    },
  });
  try {
    for (let key = 0; key < 10; key++) await view.press('\x1b[5~');
    expect(reads).toBe(0);
    expect(view.frame()).not.toContain('row 1499');
    setWidth(70);
    await view.flush();
    expect(reads).toBeGreaterThan(0);
    console.log(`Phase P3 row-window origin: 0 reads / 10 PgUp; ${reads} after resize`);
  } finally {
    Reflect.deleteProperty(window, 'y');
    await view.unmount();
  }
});
