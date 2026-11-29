/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {renderSolid, type SolidRenderOptions, type SolidRender} from '../../testing/render-solid';
import type {ClientFixture} from '../../../core/testing/client-fixture';
export {createClientFixture} from '../../../core/testing/client-fixture';
const views = new Set<SolidRender>();
export async function renderFeature(
  tree: () => JSX.Element,
  options: SolidRenderOptions & {fixture?: ClientFixture} = {},
) {
  const [current, setCurrent] = createSignal(tree);
  const view = await renderSolid(() => <>{current()()}</>, {
    ...options,
    client: options.fixture?.client ?? options.client,
    width: options.width ?? 140,
    rows: options.rows ?? 100,
  });
  views.add(view);
  return {
    ...view,
    rerender: async (next: () => JSX.Element) => {
      setCurrent(() => next);
      await view.flush();
    },
  };
}
export async function settle() {
  for (const view of views) await view.flush();
}
export async function cleanup() {
  for (const view of views) await view.unmount();
  views.clear();
}
export async function waitForFrame(view: SolidRender, predicate: (frame: string) => boolean) {
  await view.flush();
  return view.waitForFrame(predicate);
}
