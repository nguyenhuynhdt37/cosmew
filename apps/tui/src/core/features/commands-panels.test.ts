import {expect, test} from 'bun:test';
import {createClientFixture} from '../testing/client-fixture';
import {routeCommand, type CommandHost} from './commands';

test('canonical panels route aliases, reject unsupported MCP args and respect active turns', async () => {
  const {client} = createClientFixture();
  const opened: string[] = [];
  const notices: string[] = [];
  let busy = false;
  const host: CommandHost = {
    client,
    busy: () => busy,
    open: route => opened.push(route),
    notice: text => notices.push(text),
    reset() {},
    submit: () => false,
    exit() {},
  };
  for (const raw of ['/mcp', '/rewind', '/checkpoint', '/undo']) await routeCommand(host, raw);
  expect(opened).toEqual(['mcp', 'rewind', 'rewind', 'undo']);
  await routeCommand(host, '/mcp reconnect');
  expect(opened).toHaveLength(4);
  expect(notices.at(-1)).toContain('cosmew mcp --help');
  busy = true;
  await routeCommand(host, '/rewind');
  await routeCommand(host, '/mcp');
  expect(opened).toHaveLength(4);
  expect(notices.at(-1)).toContain('Cancel the active response');
});

test('/redo reports file drift in plain language and keeps the active conversation', async () => {
  const {client} = createClientFixture({
    startSession: () => ({id: 'session', selection: {accountId: 'account', modelId: 'model'}, messages: []}),
    redo: async () => ({
      restored: false,
      code: 'FILES_CHANGED',
      message: "Can't redo: files changed since the undo.",
    }),
  });
  client.createSession();
  const id = client.activeSession()?.id;
  const notices: string[] = [];
  await routeCommand(
    {
      client,
      busy: () => false,
      open: () => {
        throw new Error('Redo should run directly');
      },
      notice: text => notices.push(text),
      reset: () => {
        throw new Error('A refused redo must keep the transcript');
      },
      submit: () => false,
      exit() {},
    },
    '/redo',
  );
  expect(notices).toEqual(["Can't redo: files changed since the undo."]);
  expect(client.activeSession()?.id).toBe(id);
});
