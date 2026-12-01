import {expect, spyOn, test} from 'bun:test';
import {createClientFixture} from '../testing/client-fixture';
import {dialogFixture, provider, selection} from './picker/test-fixture';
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

test('/fast handles case-insensitive arguments and only mutates an idle session', async () => {
  const modelId = 'gpt-5.4';
  const {client, settings} = dialogFixture({resolveSelection: () => ({...selection, modelId})});
  settings.providers = [{...provider, id: 'openai'}];
  settings.accounts[0] = {...settings.accounts[0]!, providerId: 'openai'};
  const setFastMode = spyOn(client, 'setFastMode');
  const notices: string[] = [];
  let busy = false;
  const host: CommandHost = {
    client,
    busy: () => busy,
    open() {},
    notice: text => notices.push(text),
    reset() {},
    submit: () => false,
    exit() {},
  };

  for (const [command, notice, enabled] of [
    ['/fast status', 'Fast mode: off.', false],
    ['/fast', 'Fast mode on (⚡ ~2× speed & usage · session only).', true],
    ['/fast', 'Fast mode off.', false],
    ['/FAST   ON  ', 'Fast mode on (⚡ ~2× speed & usage · session only).', true],
    ['/fast StAtUs', 'Fast mode: on (⚡ ~2× speed & usage · session only).', true],
    ['/fast  OFF ', 'Fast mode off.', false],
    ['/fast unknown', 'Usage: /fast [on|off|status]', false],
  ] as const) {
    await routeCommand(host, command);
    expect(notices.at(-1), command).toBe(notice);
    expect(client.status().fastMode, command).toBe(enabled);
  }

  busy = true;
  for (const command of ['/fast', '/fast on', '/fast off']) {
    await routeCommand(host, command);
    expect(notices.at(-1), command).toBe('Cannot change fast mode while a turn is running.');
  }
  await routeCommand(host, '/fast status');
  expect(notices.at(-1)).toBe('Fast mode: off.');
  expect(setFastMode.mock.calls).toEqual([[true], [false], [true], [false]]);
});

test('/fast reports unsupported models and still accepts off', async () => {
  const {client} = dialogFixture();
  const setFastMode = spyOn(client, 'setFastMode');
  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open() {},
    notice: text => notices.push(text),
    reset() {},
    submit: () => false,
    exit() {},
  };

  for (const command of ['/fast status', '/fast', '/fast on', '/fast off']) await routeCommand(host, command);
  expect(notices).toEqual([
    'Fast mode: unavailable for sample-model (supported on OpenAI, ChatGPT, and Anthropic models).',
    'Fast mode is not supported for sample-model (supported on OpenAI, ChatGPT, and Anthropic models).',
    'Fast mode is not supported for sample-model (supported on OpenAI, ChatGPT, and Anthropic models).',
    'Fast mode off.',
  ]);
  expect(setFastMode.mock.calls).toEqual([[false]]);
});
