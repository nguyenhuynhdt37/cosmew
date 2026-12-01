import {expect, test} from 'bun:test';
import {PassThrough, Readable, Writable} from 'node:stream';
import {createCliRenderer} from '@opentui/core';
import {dialogFixture} from '../core/features/picker/test-fixture';
import {runInteractiveTui} from '../runtime';
import {formatOsc9Notification, runSolidTui} from './runtime';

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

test('default runtime mounts Solid with a real SDK client and leaves tools unavailable', async () => {
  const {client} = dialogFixture();
  const view = streams();
  const signals = ['SIGINT', 'SIGTERM'].map(name => process.listenerCount(name));
  const notifications: string[] = [];
  const unsubscribe = client.onDesktopNotification(event => notifications.push(event.kind));
  const stop = client.onReactiveEvent(() => {
    stop();
    client.enqueuePermissionRequest({
      capability: 'fs.write',
      action: 'apply_patch',
      target: 'private.txt',
      reason: 'Needs permission',
    });
  });
  await runInteractiveTui({...view, client, cols: 80, rows: 24, env: {NO_COLOR: '1'}});
  unsubscribe();
  expect(notifications).toEqual(['approval_needed']);
  expect(view.output()).toContain('Solid + OpenTUI');
  expect(view.output()).not.toContain('\x1b]9;');
  expect(client.toolsEnabled()).toBe(false);
  expect(client.userInputReady()).toBe(false);
  expect(['SIGINT', 'SIGTERM'].map(name => process.listenerCount(name))).toEqual(signals);
});

test('Solid non-TTY runtime emits a deterministic preview without running commands', async () => {
  const {client} = dialogFixture();
  const view = streams();
  await runSolidTui({...view, client, cols: 80, rows: 40, initialCommand: '/help', env: {NO_COLOR: '1'}});
  expect(view.output()).toContain('Initial command skipped:');
  expect(view.output()).not.toContain('Shortcuts');
  expect(view.output()).not.toContain('\x1b[?1049h');
  expect(view.output()).not.toContain('\x1b]');
  expect(client.toolsEnabled()).toBe(false);
  expect(client.userInputReady()).toBe(false);
});

test('the removed UI environment selector cannot switch away from Solid', async () => {
  const {client} = dialogFixture();
  const view = streams();
  await runInteractiveTui({...view, client, cols: 80, rows: 24, env: {COSMEW_UI: 'ink', NO_COLOR: '1'}});
  expect(view.output()).toContain('Solid + OpenTUI');
});

test('OSC 9 formatting removes terminal control sequences and bounds the entire output', () => {
  expect(formatOsc9Notification('Safe\x1b]0;injected\x07', 'One\r\n\u202e\x9b31mTwo\x00')).toBe(
    '\x1b]9;Safe — One Two\x07',
  );
  const long = formatOsc9Notification('🦉'.repeat(50), 'x'.repeat(300));
  expect(long.length).toBeLessThanOrEqual(240);
  expect(long.startsWith('\x1b]9;')).toBe(true);
  expect(long.endsWith('\x07')).toBe(true);
});

test.each(['xterm-256color', 'dumb'])('runtime gates OSC 9 by focus and preference for TERM=%s', async term => {
  const view = streams();
  const stdin = Object.assign(new PassThrough(), {isTTY: true, setRawMode: () => {}});
  const stdout = Object.assign(view.stdout, {isTTY: true, columns: 80, rows: 24});
  const {client} = dialogFixture();
  const renderer = await createCliRenderer({
    stdin: stdin as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream,
    remote: false,
    screenMode: 'alternate-screen',
    exitOnCtrlC: false,
    exitSignals: [],
    consoleMode: 'disabled',
  });
  const controller = new AbortController();
  const mounted = Promise.withResolvers<void>();
  const run = runSolidTui(
    {client, stdin, stdout, signal: controller.signal, env: {TERM: term, NO_COLOR: '1'}},
    {renderer, mount: () => mounted.resolve()},
  );
  const notify = async () => {
    const request = client.enqueuePermissionRequest({
      capability: 'fs.write',
      action: 'apply_patch',
      target: 'private.txt',
      reason: 'Needs permission',
    });
    await Promise.resolve();
    client.dismissPermissionDialog(request.approvalId);
  };
  try {
    await Promise.race([mounted.promise, run]);
    await notify();
    expect(view.output()).not.toContain('\x1b]9;');
    if (term === 'dumb') expect(view.output()).not.toContain('\x1b[?1004h');
    else expect(view.output()).toContain('\x1b[?1004h');
    stdin.write('\x1b[O');
    await notify();
    client.updateUserPreferences({desktopNotifications: false});
    await notify();
    client.updateUserPreferences({desktopNotifications: true});
    stdin.write('\x1b[I');
    await notify();
    const alerts = view.output().match(/\x1b\]9;[^\x07]*\x07/g) ?? [];
    expect(alerts).toEqual(term === 'dumb' ? [] : ['\x1b]9;Cosmew · fixture — Approval needed (Edit)\x07']);
  } finally {
    controller.abort();
    await run;
    await renderer.closed;
  }
});
