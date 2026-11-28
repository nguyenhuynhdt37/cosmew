/** @jsxImportSource @opentui/solid */
import {createSignal} from 'solid-js';
import {useKeyboard} from '@opentui/solid';
export function CompilerFixture() {
  const [value, setValue] = createSignal('Solid');
  useKeyboard(() => setValue('reactive'));
  return <text>{value()}</text>;
}
