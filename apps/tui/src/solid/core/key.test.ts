import {expect, test} from 'bun:test';
import {KeyEvent, parseKeypress} from '@opentui/core';
import {fromInk, formatKeystroke} from '../../core/hooks/keymap/keystroke';
import {keyInput} from './key';

function decode(raw: string) {
  const parsed = parseKeypress(raw, {useKittyKeyboard: true});
  if (!parsed) throw new Error('Expected a native key event');
  const event = new KeyEvent(parsed);
  const input = keyInput(event);
  const stroke = fromInk(input.input, input.key);
  return {event, ...input, stroke: stroke && formatKeystroke(stroke)};
}
test('the installed native parser maps raw and Kitty modifiers to the existing keymap vocabulary', () => {
  expect(decode('\x18').stroke).toBe('ctrl+x');
  expect(decode('\x1b[106;5u').stroke).toBe('ctrl+j');
  expect(decode('\n').stroke).toBe('ctrl+j');
  expect(decode('\x1b[Z').stroke).toBe('shift+tab');
  expect(decode('\x1b[A').stroke).toBe('up');
  expect(decode('\r').stroke).toBe('enter');
  expect(decode('\x1b[32u').stroke).toBe('space');
  expect(decode('\x1bp').stroke).toBe('alt+p');
  expect(decode('\x1b[97;9u').stroke).toBe('cmd+a');
  expect(decode('A').input).toBe('A');
  expect(decode('A').stroke).toBe('shift+a');
  expect(decode('?').stroke).toBe('?');
});
test('Kitty release events do not become actions or text input', () => {
  const result = decode('\x1b[97;1:3u');
  expect(result.event.eventType).toBe('release');
  expect(result.stroke).toBeUndefined();
});
