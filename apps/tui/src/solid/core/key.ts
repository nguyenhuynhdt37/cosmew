import type {KeyEvent} from '@opentui/core';
import type {Keystroke} from '../../core/hooks/keymap/keystroke';
import type {KeyRouter} from '../../core/hooks/keymap/router';

export type Key = Parameters<KeyRouter['dispatch']>[1];
const NAMED_KEYSTROKES: Readonly<Record<string, string>> = {
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  pageup: 'pageup',
  pagedown: 'pagedown',
  home: 'home',
  end: 'end',
  return: 'enter',
  enter: 'enter',
  escape: 'escape',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  space: 'space',
};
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

/** Convert an OpenTUI KeyEvent directly into a Keystroke without going through Ink's Key shape. */
export function fromOpenTuiKey(event: KeyEvent): Keystroke | undefined {
  if (event.eventType === 'release') return undefined;
  const name = event.name.toLowerCase();
  const stroke: Keystroke = {
    key: '',
    ctrl: event.ctrl,
    alt: event.meta || event.option,
    shift: event.shift,
    super: event.super ?? false,
  };
  const named = NAMED_KEYSTROKES[name];
  if (named) {
    stroke.key = named;
    return stroke;
  }
  let input = event.sequence;
  if ((event.ctrl || event.meta || event.option || event.super) && [...name].length === 1) input = name;
  if (!input && [...name].length === 1) input = name;
  if (input === '\n' && !event.ctrl) {
    stroke.ctrl = true;
    stroke.key = 'j';
    return stroke;
  }
  if (input === ' ') {
    stroke.key = 'space';
    return stroke;
  }
  if ([...input].length === 1) {
    const lower = input.toLowerCase();
    stroke.key = lower;
    if (lower !== input) stroke.shift = true;
    return stroke;
  }
  return undefined;
}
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
