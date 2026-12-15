/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal, onCleanup} from 'solid-js';
import {createKeybindings} from '../contexts/keymap';
import {renderSolid} from '../testing/render-solid';

test('a native suspension refused before terminal setup preserves the owner and input', async () => {
  let mounted = 0;
  let disposed = 0;
  function Probe() {
    mounted++;
    const [count, setCount] = createSignal(0);
    createKeybindings(
      {},
      {
        onKey: input => {
          if (input !== 'x') return false;
          setCount(n => n + 1);
          return true;
        },
      },
    );
    onCleanup(() => disposed++);
    return <text>count={count()}</text>;
  }
  const view = await renderSolid(() => <Probe />);
  try {
    await view.press('x');
    expect(view.frame()).toBe('count=1');
    // Memory renderers have no live terminal to suspend. Assert the real core
    // refusal instead of substituting a successful mock terminal transition.
    expect(() => view.renderer.suspend()).toThrow('requires completed terminal setup');
    expect(disposed).toBe(0);
    await view.press('x');
    expect(view.frame()).toBe('count=2');
    expect(mounted).toBe(1);
    expect(disposed).toBe(0);
  } finally {
    await view.unmount();
  }
  expect(disposed).toBe(1);
  expect(view.renderer.isDestroyed).toBe(true);
});
