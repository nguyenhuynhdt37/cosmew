/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {renderSolid, type SolidRenderOptions} from '../../testing/render-solid';
import {createClientFixture} from '../../../core/testing/client-fixture';
const mounted: (() => Promise<void>)[] = [];
export async function cleanupTranscript() {
  for (const dispose of mounted.splice(0)) await dispose();
}
export async function renderTranscript(tree: () => JSX.Element, options: SolidRenderOptions = {}) {
  const [renderTree, setTree] = createSignal(tree);
  const view = await renderSolid(() => renderTree()(), {
    width: 120,
    rows: 1500,
    client: createClientFixture().client,
    ...options,
  });
  mounted.push(() => view.unmount());
  return {
    ...view,
    lastFrame: () => view.frame(),
    async rerender(next: () => JSX.Element) {
      setTree(() => next);
      await view.flush();
    },
  };
}
export async function settle() {
  await Bun.sleep(60);
}
export async function waitForFrame(
  view: {lastFrame(): string; flush(): Promise<void>},
  predicate: (frame: string) => boolean,
) {
  for (let at = 0; at < 50; at++) {
    await view.flush();
    if (predicate(view.lastFrame())) return;
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for transcript frame');
}
