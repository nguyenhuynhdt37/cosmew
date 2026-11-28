import {expect, test} from 'bun:test';
import {Readable, Writable} from 'node:stream';
import {dialogFixture} from '../ink/features/picker/test-fixture';
import {runInteractiveTui} from '../runtime';
import {runSolidTui} from './runtime';

function streams() {
  let output = '';
  return {
    stdin: new Readable({read() {}}),
    stdout: new Writable({
      write(chunk, _encoding, done) {
        output += chunk;
        done();
      },
    }),
    output: () => output,
  };
}

test('transitional selector mounts Solid with a real SDK client and leaves tools unavailable', async () => {
  const {client} = dialogFixture();
  const view = streams();
  const signals = ['SIGINT', 'SIGTERM'].map(name => process.listenerCount(name));
  await runInteractiveTui({...view, client, cols: 80, rows: 24, env: {COSMEW_UI: 'solid', NO_COLOR: '1'}});
  expect(view.output()).toContain('Solid + OpenTUI');
  expect(client.toolsEnabled()).toBe(false);
  expect(client.userInputReady()).toBe(false);
  expect(['SIGINT', 'SIGTERM'].map(name => process.listenerCount(name))).toEqual(signals);
});

test('Solid non-TTY runtime emits a deterministic help frame and cleans up', async () => {
  const {client} = dialogFixture();
  const view = streams();
  await runSolidTui({...view, client, cols: 80, rows: 40, initialCommand: '/help', env: {NO_COLOR: '1'}});
  expect(view.output()).toContain('Help');
  expect(view.output()).toContain('General');
  expect(view.output()).not.toContain('\x1b[?1049h');
  expect(client.toolsEnabled()).toBe(false);
  expect(client.userInputReady()).toBe(false);
});
