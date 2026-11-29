/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {useKeyboard} from '@opentui/solid';
import {renderSolid} from '../solid/testing/render-solid';

test('Escape followed by Ctrl+G reaches the key handler without an input-filter delay', async () => {
  const keys: string[] = [];
  function Probe() {
    useKeyboard(key =>
      keys.push(key.name === 'escape' ? 'Escape' : key.ctrl && key.name === 'g' ? 'Ctrl+G' : key.name),
    );
    return null;
  }
  const view = await renderSolid(() => <Probe />);
  try {
    await view.press('\x1b');
    expect(keys).toEqual(['Escape']);
    await view.press('\x07');
    expect(keys).toEqual(['Escape', 'Ctrl+G']);
    await view.press('\x1b');
    await view.press('x');
    await view.press('\x1b[A');
    expect(keys.slice(2)).toEqual(['Escape', 'x', 'up']);
  } finally {
    await view.unmount();
  }
});
