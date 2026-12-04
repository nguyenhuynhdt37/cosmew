import {expect, test} from 'bun:test';
import {
  desktopNotificationSchema,
  FutrynError,
  type DesktopNotificationEvent,
  type GoalEvent,
  type InteractionEvent,
} from '@cosmew/contracts';
import {
  CosmewIpcHost,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteCosmewClient,
  type FutrynBackendPorts,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {Redactor} from '@cosmew/security';
import {sendOsDesktopNotification} from '../../apps/cli/src/bootstrap/desktop-notifier';
import {dialogFixture, selection, session} from '../../apps/tui/src/core/features/picker/test-fixture';

const completed = {
  type: 'completed',
  usage: {inputTokens: 1, outputTokens: 1, costUSD: null},
  finishReason: 'stop',
} as const;
const notifyFixture = (ports: Partial<FutrynBackendPorts> = {}) => {
  const fixture = dialogFixture({startSession: () => ({id: session.id, selection, messages: []}), ...ports});
  fixture.client.createSession();
  fixture.client.setUserInputAvailable(true);
  return fixture;
};
const approval = {
  capability: 'process.execute',
  action: 'exec_command',
  target: 'echo Bearer private-shell-argument',
  reason: 'Approve sk-SECRET',
} as const;
const question = {
  id: 'reason',
  header: 'Private header',
  question: 'Private question',
  options: [{label: 'Yes', description: 'Yes'}],
  multiple: false,
};
const event: DesktopNotificationEvent = {
  id: 'turn:1:completed',
  kind: 'turn_completed',
  sessionId: session.id,
  workspaceName: 'fixture',
  title: 'Cosmew · fixture',
  body: 'Turn completed',
  createdAt: new Date(0).toISOString(),
};

async function send(client: ReturnType<typeof notifyFixture>['client'], signal?: AbortSignal) {
  for await (const _event of client.sendMessage('private prompt', {signal})) {
    // Consume to the terminal disposition.
  }
}

test('notification contract rejects unknown fields and unknown kinds', () => {
  expect(desktopNotificationSchema.parse(event)).toEqual(event);
  expect(desktopNotificationSchema.safeParse({...event, extra: 1}).success).toBe(false);
  expect(desktopNotificationSchema.safeParse({...event, kind: 'other'}).success).toBe(false);
});

test('permissions, questions and distinct plan reviews publish only safe summaries', async () => {
  const redactor = new Redactor();
  redactor.register('REGISTERED_KEY');
  const {client} = notifyFixture({
    workspace: '/project/Bearer secret sk-SECRET REGISTERED_KEY\x1b]0;injected\x07\n\u202e repo',
    redactText: value => redactor.text(value),
  });
  const seen: DesktopNotificationEvent[] = [];
  const interactions: InteractionEvent[] = [];
  const unsubscribeInteractions = client.onInteractionEvent(interaction => interactions.push(interaction));
  client.onDesktopNotification(notification => {
    notification.body = 'observer mutation';
    throw new Error('observer failure');
  });
  client.onDesktopNotification(notification => seen.push(notification));

  const permission = client.enqueuePermissionRequest(approval);
  await Promise.resolve();
  client.dismissPermissionDialog(permission.approvalId);
  const asking = client.askUser([question]);
  const {questionId} = client.listPendingQuestions()[0]!;
  client.dismissQuestion(questionId);
  await asking;
  unsubscribeInteractions();
  // Replay the same prompt publication without allocating new backend IDs.
  for (const interaction of interactions) Reflect.get(client, 'emitInteraction').call(client, interaction);

  client.setPermissionMode('plan');
  const planIds = [];
  for (let index = 0; index < 2; index++) {
    const reviewing = client.proposePlan('Private plan');
    planIds.push(client.pendingPlanApproval()!.id);
    client.resolvePlanApproval({feedback: 'Revise it'});
    await reviewing;
  }
  expect(seen.map(({kind, id, body}) => ({kind, id, body}))).toEqual([
    {kind: 'approval_needed', id: `approval:${permission.approvalId}`, body: 'Approval needed (Bash)'},
    {kind: 'input_needed', id: `question:${questionId}`, body: 'Input needed'},
    ...planIds.map(id => ({
      kind: 'input_needed' as const,
      id: `plan:${session.id}:${id}:1`,
      body: 'Plan review needed',
    })),
  ]);
  for (const notification of seen) {
    expect(desktopNotificationSchema.parse(notification).sessionId).toBe(session.id);
    expect(notification.title).toContain('[REDACTED]');
    expect(notification.title).not.toMatch(/secret|sk-SECRET|REGISTERED_KEY|injected|[\x00-\x1f\u202e]/i);
    expect(notification.body).not.toMatch(/private|Bearer| sk-/i);
  }
});

test('completed and failed turns deduplicate by ID while cancellations stay silent', async () => {
  const {client, ports} = notifyFixture({
    async *sendTurn() {
      yield {type: 'started', requestId: 'repeated-turn'};
      yield completed;
    },
  });
  const seen: DesktopNotificationEvent[] = [];
  const unsubscribe = client.onDesktopNotification(notification => seen.push(notification));
  client.updateUserPreferences({desktopNotifications: false});
  await send(client);
  expect(seen).toEqual([]);
  client.updateUserPreferences({desktopNotifications: true});
  await send(client);
  await send(client);
  ports.sendTurn = async function* () {
    yield {type: 'started', requestId: 'repeated-turn'};
    throw new FutrynError('TIMEOUT');
  };
  await expect(send(client)).rejects.toMatchObject({code: 'TIMEOUT'});
  await expect(send(client)).rejects.toMatchObject({code: 'TIMEOUT'});
  ports.sendTurn = async function* () {
    yield {type: 'started', requestId: 'cancelled-turn'};
    throw new FutrynError('CANCELLED');
  };
  await expect(send(client)).rejects.toMatchObject({code: 'CANCELLED'});
  const abort = new AbortController();
  ports.sendTurn = async function* () {
    yield {type: 'started', requestId: 'aborted-turn'};
    abort.abort();
    yield completed;
  };
  await send(client, abort.signal);
  ports.sendTurn = async function* () {
    yield {type: 'started', requestId: 'unfinished-turn'};
    yield {...completed, endTurn: false};
  };
  await send(client);
  unsubscribe();
  await send(client);
  expect(seen.map(({kind, id, body}) => ({kind, id, body}))).toEqual([
    {kind: 'turn_completed', id: 'turn:repeated-turn:completed', body: 'Turn completed'},
    {kind: 'turn_failed', id: 'turn:repeated-turn:failed', body: 'Turn failed [TIMEOUT]'},
  ]);
});

test('goal notifications cover completion, block and budget limit using the goal session', () => {
  let publish!: (event: GoalEvent) => void;
  const {client} = notifyFixture({
    observeGoal(listener) {
      publish = listener;
      return () => {};
    },
  });
  const seen: DesktopNotificationEvent[] = [];
  client.onDesktopNotification(notification => seen.push(notification));
  const goal = {
    id: 'goal-1',
    sessionId: 'other-session',
    objective: 'Private objective',
    turnsCompleted: 3,
    maxTurns: 4,
    maxDurationMs: 10_000,
    startedAt: event.createdAt,
    updatedAt: event.createdAt,
    elapsedMs: 1000,
    spentCostUSD: 0,
    stagnationCount: 0,
  };
  publish({type: 'goal.paused', goal: {...goal, status: 'paused'}});
  for (let index = 0; index < 2; index++) {
    publish({type: 'goal.completed', goal: {...goal, status: 'completed'}});
    publish({type: 'goal.stopped', goal: {...goal, id: 'goal-2', status: 'blocked'}});
    publish({type: 'goal.stopped', goal: {...goal, id: 'goal-3', status: 'budget_limited'}});
  }
  expect(seen.map(({id, sessionId, kind, body}) => ({id, sessionId, kind, body}))).toEqual([
    {id: 'goal:goal-1:completed', sessionId: 'other-session', kind: 'turn_completed', body: 'Goal completed (3 turns)'},
    {id: 'goal:goal-2:blocked', sessionId: 'other-session', kind: 'turn_failed', body: 'Goal blocked'},
    {
      id: 'goal:goal-3:budget_limited',
      sessionId: 'other-session',
      kind: 'turn_failed',
      body: 'Goal reached budget limit',
    },
  ]);
});

test('IPC v6 forwards all desktop notifications and invokes background delivery only without UI focus', async () => {
  expect(REMOTE_IPC_PROTOCOL_VERSION).toBe(6);
  const {client} = notifyFixture({
    async *sendTurn(_sessionId, prompt) {
      yield {type: 'started', requestId: prompt};
      yield completed;
    },
  });
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  const background: DesktopNotificationEvent[] = [];
  const ui: DesktopNotificationEvent[] = [];
  const roundTrip = <T>(message: T): T => JSON.parse(JSON.stringify(message));
  const host = new CosmewIpcHost(
    client,
    {
      send: message => replies.forEach(listener => listener(roundTrip(message))),
      onMessage(listener) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    },
    {onBackgroundNotification: notification => background.push(notification)},
  );
  const turn = async (prompt: string) => {
    for await (const _event of client.sendMessage(prompt)) {
      // Consume to completion.
    }
  };
  const dispose = () => host.dispose();
  try {
    await turn('detached');
    const remote = await RemoteCosmewClient.connect({
      send: message => requests.forEach(listener => listener(roundTrip(message))),
      onMessage(listener) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: () => replies.clear(),
    });
    remote.onDesktopNotification(notification => ui.push(notification));
    await turn('unknown-focus');
    remote.reportFocus(true);
    await turn('focused');
    remote.reportFocus(false);
    await turn('blurred');
    remote.reportFocus(true);
    await turn('refocused');
    expect(ui.map(notification => notification.id)).toEqual([
      'turn:unknown-focus:completed',
      'turn:focused:completed',
      'turn:blurred:completed',
      'turn:refocused:completed',
    ]);
    expect(background.map(notification => notification.id)).toEqual([
      'turn:detached:completed',
      'turn:unknown-focus:completed',
      'turn:blurred:completed',
    ]);
    await remote.shutdown();
  } finally {
    await dispose();
  }
});

test('OS notification uses fixed AppleScript with title and body as arguments', async () => {
  const commands: (readonly string[])[] = [];
  const run = async (cmd: readonly string[]) => {
    commands.push(cmd);
    return true;
  };
  expect(
    await sendOsDesktopNotification(
      {...event, title: '`literal` "quoted"\nnext', body: 'body\x1b]0;gone\x07'},
      {
        platform: 'darwin',
        env: {},
        run,
      },
    ),
  ).toBe(true);
  expect(commands).toEqual([
    [
      '/usr/bin/osascript',
      '-e',
      'on run argv',
      '-e',
      'display notification (item 2 of argv) with title (item 1 of argv)',
      '-e',
      'end run',
      '--',
      '`literal` "quoted" next',
      'body',
    ],
  ]);
});

test('OS notifications require a Linux display and respect disable, CI and test settings', async () => {
  const commands: (readonly string[])[] = [];
  const run = async (cmd: readonly string[]) => {
    commands.push(cmd);
    return true;
  };
  for (const env of [
    {},
    {COSMEW_DISABLE_DESKTOP_NOTIFICATIONS: '1'},
    {CI: 'true'},
    {NODE_ENV: 'test'},
    {BUN_ENV: 'test'},
  ]) {
    expect(await sendOsDesktopNotification(event, {platform: 'linux', env, run})).toBe(false);
    if (Object.keys(env).length) {
      expect(await sendOsDesktopNotification(event, {platform: 'darwin', env, run})).toBe(false);
    }
  }
  for (const env of [{DISPLAY: ':0'}, {WAYLAND_DISPLAY: 'wayland-0'}]) {
    expect(await sendOsDesktopNotification(event, {platform: 'linux', env, run})).toBe(true);
  }
  expect(commands).toEqual(Array.from({length: 2}, () => ['notify-send', '--', event.title, event.body]));
  expect(
    await sendOsDesktopNotification(event, {
      platform: 'darwin',
      env: {},
      run: async () => {
        throw new Error('spawn failed');
      },
    }),
  ).toBe(false);
});

test('OS notification stops waiting for an unresponsive runner after two seconds', async () => {
  expect(
    await sendOsDesktopNotification(event, {
      platform: 'darwin',
      env: {},
      run: () => new Promise(() => {}),
    }),
  ).toBe(false);
}, 4000);
