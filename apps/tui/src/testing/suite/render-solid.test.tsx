/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createSignal, onCleanup} from 'solid-js';
import {useKeyboard} from '@opentui/solid';
import {renderSolid} from '../render-solid';
import {useTerminalSize} from '../../contexts/terminal-size';
import {settle} from '../wait';

test('Solid mount, signals, keyboard, resize and cleanup use the native test renderer', async () => {
  let disposed = false;
  function Probe() {
    const [count, setCount] = createSignal(0);
    const size = useTerminalSize();
    useKeyboard(key => {
      if (key.name === 'x') setCount(n => n + 1);
    });
    onCleanup(() => {
      disposed = true;
    });
    return <text>{`count=${count()} width=${size().columns} rows=${size().rows}`}</text>;
  }
  const view = await renderSolid(() => <Probe />, {width: 40, rows: 8});
  try {
    expect(view.frame()).toBe('count=0 width=40 rows=8');
    await view.press('x');
    expect(view.frame()).toBe('count=1 width=40 rows=8');
    await view.resize(80, 12);
    expect(view.frame()).toBe('count=1 width=80 rows=12');
    await view.resize(120);
    expect(view.frame()).toBe('count=1 width=120 rows=12');
  } finally {
    await view.unmount();
  }
  expect(disposed).toBe(true);
  await view.unmount();
});

test('a failed mount releases Solid subscriptions and native resources', async () => {
  let cleaned = 0;
  function Broken(): never {
    onCleanup(() => {
      cleaned++;
    });
    throw new Error('mount failed');
  }
  await expect(renderSolid(() => <Broken />)).rejects.toThrow('mount failed');
  expect(cleaned).toBe(1);
  const next = await renderSolid(() => <text>recovered</text>);
  try {
    expect(next.frame()).toBe('recovered');
  } finally {
    await next.unmount();
  }
});

test('externally destroyed native renderers cannot poison settling the next view', async () => {
  const abandoned = await renderSolid(() => <text>old view</text>);
  abandoned.renderer.destroy();
  await abandoned.renderer.closed;
  const next = await renderSolid(() => <text>next view</text>);
  try {
    await settle();
    expect(next.frame()).toBe('next view');
    await abandoned.unmount();
  } finally {
    await next.unmount();
  }
});
