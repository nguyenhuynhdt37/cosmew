/** @jsxImportSource @opentui/solid */
import {afterEach} from 'bun:test';
import {onMount, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useOverlay} from '../../contexts/overlay';
import {createKeybindings} from '../../contexts/keymap';
import {renderSolid, type SolidRenderOptions} from '../../testing/render-solid';
import {dialogFixture} from '../../../core/features/picker/test-fixture';

const mounted = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const close of [...mounted]) await close();
});

export async function render(tree: () => JSX.Element, fixture = dialogFixture(), options: SolidRenderOptions = {}) {
  const native = await renderSolid(tree, {client: fixture.client, ...options});
  const close = async () => {
    mounted.delete(close);
    await native.unmount();
  };
  mounted.add(close);
  const frames: string[] = [native.frame()];
  return {
    ...native,
    frames,
    unmount: close,
    stdin: {write: (value: string) => native.press(value)},
    lastFrame: native.frame,
    async press(value: string) {
      await native.press(value);
      // SDK mutations may resolve asynchronously and publish a snapshot in the following microtask.
      await Bun.sleep(5);
      await native.flush();
      frames.push(native.frame());
    },
  };
}
function DialogHost(props: {tree: () => JSX.Element}) {
  const overlay = useOverlay();
  createKeybindings({
    Select: {
      'select:cancel': () => {
        overlay.close();
      },
    },
    Global: {
      'app:interrupt': () => {
        overlay.close();
      },
    },
  });
  onMount(() => overlay.open('test-dialog', props.tree));
  return (
    <Show when={overlay.active} keyed>
      {entry => (typeof entry.content === 'function' ? entry.content() : entry.content)}
    </Show>
  );
}
export function routed(tree: () => JSX.Element, fixture = dialogFixture(), options: SolidRenderOptions = {}) {
  return render(() => <DialogHost tree={tree} />, fixture, options);
}
export async function key(view: Awaited<ReturnType<typeof render>>, value: string) {
  await view.press(value);
}
