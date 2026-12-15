/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {createSignal} from 'solid-js';
import type {TextRenderable} from '@opentui/core';
import {renderSolid} from '../../testing/render-solid';
import {Text, Box} from './primitives';

test('unchanged clipped source is gathered once across layout and lifecycle passes', async () => {
  const [width, setWidth] = createSignal(20);
  const [text, setText] = createSignal('abcdefghijklmnopqrstuvwxyz');
  let node!: TextRenderable;
  const view = await renderSolid(() => (
    <Box width={width()}>
      <Text
        ref={value => {
          node = value;
        }}
        wrap="truncate-end"
      >
        {text()}
      </Text>
    </Box>
  ));
  const gather = spyOn(node.textNode, 'toChunks');
  try {
    for (let frame = 0; frame < 20; frame++) {
      setWidth(frame % 2 ? 20 : 21);
      node.invalidateIntrinsicSize();
      await view.flush();
      node.onLifecyclePass?.call(node);
    }
    console.info('P2 unchanged Text source gathers / 20 reflows', gather.mock.calls.length);
    expect(gather.mock.calls.length).toBeLessThanOrEqual(1);
    setText('UPDATEDabcdefghijklmnopqrstuvwxyz');
    await view.flush();
    expect(view.frame()).toContain('UPDATED');
    expect(gather.mock.calls.length).toBeGreaterThan(0);
  } finally {
    gather.mockRestore();
    await view.unmount();
  }
});
