import {expect, spyOn, test} from 'bun:test';
import type {GoalView} from '@cosmew/contracts';
import {createClientFixture} from '../../testing/client-fixture';
import {dialogFixture, provider, selection} from '../../testing/dialog-fixture';
import {routeCommand, type CommandHost} from './main';

function goalCommandFixture() {
  const {client} = createClientFixture();
  let current: GoalView | null = null;
  const goal: GoalView = {
    id: 'goal',
    sessionId: 'session',
    objective: 'Fix auth tests',
    status: 'active',
    turnsCompleted: 2,
    maxTurns: 5,
    maxDurationMs: 30 * 60_000,
    startedAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:01:00Z',
    elapsedMs: 60_000,
    spentCostUSD: 0,
    stagnationCount: 0,
  };
  const start = spyOn(client, 'startGoal').mockImplementation(spec => (current = {...goal, ...spec}));
  const pause = spyOn(client, 'pauseGoal').mockImplementation(stopReason =>
    current ? (current = {...current, status: 'paused', stopReason}) : null,
  );
  const resume = spyOn(client, 'resumeGoal').mockImplementation(
    () => (current = {...goal, ...current, status: 'active', stopReason: undefined}),
  );
  const clear = spyOn(client, 'clearGoal').mockImplementation(() => {
    const existed = current !== null;
    current = null;
    return existed;
  });
  spyOn(client, 'goal').mockImplementation(() => current);
  const notices: string[] = [];
  return {
    start,
    pause,
    resume,
    clear,
    async run(raw: string, busy = false) {
      const host: CommandHost = {
        client,
        busy: () => busy,
        open() {},
        notice: text => notices.push(text),
        reset() {},
        submit: () => false,
        exit() {},
      };
      await routeCommand(host, raw);
      return notices.pop();
    },
  };
}

test('/goal routes status, start, pause, resume and clear', async () => {
  const {run, start, pause, resume, clear} = goalCommandFixture();
  const usage = 'No active goal. Usage: /goal [--max-turns N] [--max-cost USD] [--max-time 30m] <objective>';
  expect(await run('/goal')).toBe(usage);
  expect(await run('/goal status')).toBe(usage);
  expect(await run('/goal pause')).toBe('No active goal to pause.');
  expect(await run('/goal clear')).toBe('No active goal to clear.');
  expect(await run('/goal --max-turns 5 Fix auth tests')).toBe('Started goal (max 5 turns, 30m): Fix auth tests');
  expect(start).toHaveBeenCalledWith({objective: 'Fix auth tests', maxTurns: 5});
  expect(await run('/goal')).toBe('Goal (active · turn 2/5 · 1m): Fix auth tests');
  expect(await run('/goal pause')).toBe('Goal paused at turn 2/5. Run /goal resume to continue.');
  expect(pause.mock.calls).toEqual([['Paused by user.'], ['Paused by user.']]);
  expect(await run('/goal status')).toBe('Goal (paused · turn 2/5 · 1m): Fix auth tests · Paused by user.');
  expect(await run('/goal resume')).toBe('Resumed goal (turn 2/5): Fix auth tests');
  expect(resume.mock.calls).toEqual([[]]);
  expect(await run('/goal clear')).toBe('Goal cleared.');
  expect(clear.mock.calls).toEqual([[], []]);
  expect(await run('/goal status')).toBe(usage);
});

test('/goal allows status, pause and clear during a turn and rejects start and resume', async () => {
  const {run, start, resume} = goalCommandFixture();
  await run('/goal --max-turns 5 Fix auth tests');
  expect(await run('/goal status', true)).toBe('Goal (active · turn 2/5 · 1m): Fix auth tests');
  expect(await run('/goal Fix other tests', true)).toBe(
    'Wait for the active turn or pause the current goal before starting a new goal.',
  );
  expect(start).toHaveBeenCalledTimes(1);
  expect(await run('/goal pause', true)).toBe('Goal paused at turn 2/5. Run /goal resume to continue.');
  expect(await run('/goal resume', true)).toBe('Wait for the active turn or press Esc before resuming a goal.');
  expect(resume).not.toHaveBeenCalled();
  expect(await run('/goal clear', true)).toBe('Goal cleared.');
});

test('/goal reports invalid flags before mutating the goal', async () => {
  const {run, start} = goalCommandFixture();
  expect(await run('/goal --bogus 5 Fix auth tests')).toBe('Unknown /goal option "--bogus".');
  expect(await run('/goal --max-turns 0 Fix auth tests')).toBe('--max-turns must be an integer from 1 to 50.');
  expect(start).not.toHaveBeenCalled();
});

test('canonical panels route aliases, reject unsupported MCP args and respect active turns', async () => {
  const {client} = createClientFixture();
  const opened: string[] = [];
  const notices: string[] = [];
  let busy = false;
  const host: CommandHost = {
    client,
    busy: () => busy,
    open: (route, arg) => opened.push(arg ? `${route}:${arg}` : route),
    notice: text => notices.push(text),
    reset() {},
    submit: () => false,
    exit() {},
  };
  for (const raw of [
    '/mcp',
    '/mcp installed',
    '/mcp browse',
    '/mcp add',
    '/mcp import',
    '/rewind',
    '/checkpoint',
    '/undo',
  ])
    await routeCommand(host, raw);
  expect(opened).toEqual(['mcp', 'mcp:installed', 'mcp:browse', 'mcp:add', 'mcp:import', 'rewind', 'rewind', 'undo']);
  await routeCommand(host, '/mcp reconnect');
  expect(opened).toHaveLength(8);
  expect(notices.at(-1)).toContain('cosmew mcp --help');
  busy = true;
  await routeCommand(host, '/rewind');
  await routeCommand(host, '/mcp');
  expect(opened).toHaveLength(8);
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

test('/image-model and /imgmodel open the picker or run auto/clear/status shortcuts', async () => {
  const calls: Array<unknown> = [];
  const candidate = {
    accountId: '11111111-1111-4111-8111-111111111111',
    accountAlias: 'gemini',
    accountStatus: 'valid' as const,
    providerId: 'google-gemini',
    providerName: 'Google Gemini',
    modelId: 'gemini-2.5-flash-image',
    modelName: 'Gemini 2.5 Flash Image',
    wire: 'gemini-native' as const,
    tier: 1,
    score: 140,
    activeAccount: true,
    pinned: false,
    configuredDefault: false,
    catalogVerified: true,
  };
  const status = {
    pinned: null,
    configuredModel: null,
    fallbackEnabled: true,
    resolved: {candidate, source: 'active-account' as const},
    candidates: [candidate],
  };
  const {client} = createClientFixture({
    imageModelStatus: () => status,
    selectImageModel: next => {
      calls.push(next);
      return status;
    },
  });
  const opened: string[] = [];
  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: (route, arg) => opened.push(arg ? `${route}:${arg}` : route),
    notice: text => notices.push(text),
    reset() {},
    submit: () => false,
    exit() {},
  };

  await routeCommand(host, '/image-model');
  await routeCommand(host, '/imgmodel');
  await routeCommand(host, '/image-model gemini');
  expect(opened).toEqual(['image-models', 'image-models', 'image-models:gemini']);

  await routeCommand(host, '/image-model status');
  expect(notices.at(-1)).toContain('gemini · gemini-2.5-flash-image');

  await routeCommand(host, '/image-model clear');
  await routeCommand(host, '/imgmodel auto');
  expect(calls).toEqual([null, null]);
  expect(notices.at(-1)).toContain('automatic 4-tier priority');
});

test('/image-model status translates selection source in Vietnamese without raw identifiers', async () => {
  const candidate = {
    accountId: '11111111-1111-4111-8111-111111111111',
    accountAlias: 'gemini',
    accountStatus: 'valid' as const,
    providerId: 'google-gemini',
    providerName: 'Google Gemini',
    modelId: 'gemini-2.5-flash-image',
    modelName: 'Gemini 2.5 Flash Image',
    wire: 'gemini-native' as const,
    tier: 1,
    score: 140,
    activeAccount: true,
    pinned: false,
    configuredDefault: false,
    catalogVerified: true,
  };
  let source: 'active-account' | 'priority-ranked' | 'pinned' = 'active-account';
  const {client} = createClientFixture({
    imageModelStatus: () => ({
      pinned: source === 'pinned' ? {accountId: candidate.accountId, modelId: candidate.modelId} : null,
      configuredModel: null,
      fallbackEnabled: true,
      resolved: {candidate, source},
      candidates: [candidate],
    }),
  });
  const notices: string[] = [];
  const host: CommandHost = {
    client,
    uiLanguage: 'vi',
    busy: () => false,
    open() {},
    notice: text => notices.push(text),
    reset() {},
    submit: () => false,
    exit() {},
  };

  await routeCommand(host, '/image-model status');
  expect(notices.at(-1)).toContain('tài khoản đang dùng');
  expect(notices.at(-1)).not.toContain('active-account');

  source = 'priority-ranked';
  await routeCommand(host, '/image-model status');
  expect(notices.at(-1)).toContain('xếp hạng ưu tiên');
  expect(notices.at(-1)).not.toContain('priority-ranked');

  source = 'pinned';
  await routeCommand(host, '/image-model status');
  expect(notices.at(-1)).toContain('đã ghim');
  expect(notices.at(-1)).not.toContain('pinned');
});
