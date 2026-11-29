import type {KeyEvent} from '@opentui/core';
import type {KeyRouter} from '../../core/hooks/keymap/router';

export type Key = Parameters<KeyRouter['dispatch']>[1];
const NAMED_KEYS = new Set([
  'up',
  'down',
  'left',
  'right',
  'pageup',
  'pagedown',
  'home',
  'end',
  'return',
  'enter',
  'escape',
  'tab',
  'backspace',
  'delete',
]);
/** Adapt only the terminal event shape. The existing pure keymap retains all chord semantics. */
export function keyInput(event: KeyEvent): {input: string; key: Key} {
  const name = event.name.toLowerCase();
  let input = name === 'space' ? ' ' : NAMED_KEYS.has(name) ? '' : event.sequence;
  // Control/Alt/Super sequences contain escape/control bytes; the parser's name is the decoded character.
  if ((event.ctrl || event.meta || event.option || event.super) && [...name].length === 1) input = name;
  if (!input && [...name].length === 1) input = name;
  return {
    input,
    key: {
      upArrow: name === 'up',
      downArrow: name === 'down',
      leftArrow: name === 'left',
      rightArrow: name === 'right',
      pageUp: name === 'pageup',
      pageDown: name === 'pagedown',
      home: name === 'home',
      end: name === 'end',
      return: name === 'return' || name === 'enter',
      escape: name === 'escape',
      tab: name === 'tab',
      backspace: name === 'backspace',
      delete: name === 'delete',
      ctrl: event.ctrl,
      shift: event.shift,
      meta: event.meta || event.option,
      super: event.super ?? false,
      hyper: event.hyper ?? false,
      capsLock: event.capsLock ?? false,
      numLock: event.numLock ?? false,
      eventType: event.eventType,
    },
  };
}
