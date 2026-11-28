import {expect, test} from 'bun:test';
import {selectRendererBackend} from './backend';

for (const isTTY of [true, false]) {
  test(`explicit renderer overrides TTY=${isTTY}`, () => {
    expect(selectRendererBackend({COSMEW_RENDERER: 'ink'}, isTTY)).toBe('ink');
    expect(selectRendererBackend({COSMEW_RENDERER: 'native'}, isTTY)).toBe('native');
  });
  test(`unset or invalid renderer follows TTY=${isTTY}`, () => {
    for (const env of [{}, {COSMEW_RENDERER: ''}, {COSMEW_RENDERER: 'Native'}, {COSMEW_RENDERER: 'unknown'}]) {
      expect(selectRendererBackend(env, isTTY)).toBe(isTTY ? 'native' : 'ink');
    }
  });
}
