import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  GOAL_LIMITS,
  goalStateSchema,
  parseGoalCommand,
  type GoalEvent,
  type GoalHostEvidence,
  type GoalState,
} from '@cosmew/contracts';
import {GoalRunner, type GoalRunnerOptions, type GoalTurnResult} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations, SqliteGoalStore} from '@cosmew/persistence';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

const spec = {objective: 'Make the tests pass'};
const evidence: GoalHostEvidence = {openFailedChecks: [], modifiedFiles: []};
const failedEvidence: GoalHostEvidence = {
  ...evidence,
  openFailedChecks: [{command: 'bun test example.test.ts', exitCode: 1}],
};
const outcome = {text: 'Turn output', evidence};
const done = {decision: 'done', summary: 'The goal is complete.'} as const;
const keepGoing = {decision: 'continue', summary: 'More evidence is needed.', nextFocus: 'Run the checks.'} as const;

function createRunner(options: Partial<GoalRunnerOptions> = {}): GoalRunner {
  return new GoalRunner({
    isBusy: () => false,
    executeTurn: async () => outcome,
    evaluator: {evaluate: async () => done},
    ...options,
  });
}

function sqliteFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'cosmew-goal-'));
  cleanup.push(() => rmSync(directory, {recursive: true, force: true}));
  const reopen = () => {
    const db = openPrivateDatabase(directory);
    cleanup.push(() => db.close());
    return db;
  };
  const db = reopen();
  const conversation = new SqliteConversations(db);
  const session = conversation.create({accountId: crypto.randomUUID(), modelId: 'fixture'});
  return {db, session, reopen};
}

test('parses status, pause, resume and every clear alias', () => {
  for (const raw of ['', '  ', ' StAtUs ']) expect(parseGoalCommand(raw)).toEqual({action: 'status'});
  expect(parseGoalCommand(' PAUSE ')).toEqual({action: 'pause'});
  expect(parseGoalCommand(' RESUME ')).toEqual({action: 'resume'});
  for (const raw of ['clear', 'STOP', 'off', 'cancel', 'reset', 'none']) {
    expect(parseGoalCommand(raw)).toEqual({action: 'clear'});
  }
});

test('parses leading limits while preserving objective text', () => {
  expect(parseGoalCommand(' --max-turns 3 --max-cost=$2.50 --max-time 1h30m  Fix\n all tests --quiet  ')).toEqual({
    action: 'start',
    spec: {objective: 'Fix\n all tests --quiet', maxTurns: 3, maxEstimatedCostUSD: 2.5, maxDurationMs: 5_400_000},
  });
  expect(parseGoalCommand('--max-turns=50 --max-cost 2.50 --max-time=8h -- --verbose')).toEqual({
    action: 'start',
    spec: {objective: '--verbose', maxTurns: 50, maxEstimatedCostUSD: 2.5, maxDurationMs: 28_800_000},
  });
  expect(parseGoalCommand('-- pause')).toEqual({action: 'start', spec: {objective: 'pause'}});
  const objective = 'a'.repeat(GOAL_LIMITS.maxObjectiveChars);
  expect(parseGoalCommand(objective)).toEqual({action: 'start', spec: {objective}});
});

test.each([
  '--unknown task',
  '--max-turns task',
  '--max-turns=0 task',
  '--max-turns 51 task',
  '--max-turns 1.5 task',
  '--max-cost=0 task',
  '--max-cost Infinity task',
  '--max-cost=-1 task',
  '--max-cost= task',
  '--max-time 59s task',
  '--max-time 8h1s task',
  '--max-time later task',
  '--max-turns 2',
  '--',
  'a'.repeat(GOAL_LIMITS.maxObjectiveChars + 1),
])('rejects invalid input %#', raw => {
  expect(parseGoalCommand(raw)).toMatchObject({action: 'error', message: expect.any(String)});
});

test('completes after two evaluated turns and persists the same result in SQLite', async () => {
  const {db, session, reopen} = sqliteFixture();
  const events: GoalEvent[] = [];
  const prompts: string[] = [];
  const runner = createRunner({
    store: new SqliteGoalStore(db),
    onEvent: event => events.push(event),
    executeTurn: async (id, prompt, context, signal) => {
      expect(id).toBe(session);
      expect(context.goal.objective).toBe(spec.objective);
      expect(context.turn).toBe(prompts.length + 1);
      expect(signal.aborted).toBe(false);
      prompts.push(prompt);
      return {text: 'Turn output', costUSD: 0.25, evidence};
    },
    evaluator: {
      evaluate: async input => {
        expect(input).toEqual({
          objective: spec.objective,
          turn: prompts.length,
          maxTurns: 12,
          lastAssistantText: 'Turn output',
          evidence,
        });
        return input.turn === 1 ? keepGoing : done;
      },
    },
  });
  const observed: string[] = [];
  const unsubscribe = runner.observe(event => observed.push(event.type));
  const goal = await runner.start(session, {objective: ` ${spec.objective} `});

  expect(goal).toMatchObject({
    objective: spec.objective,
    status: 'completed',
    turnsCompleted: 2,
    spentCostUSD: 0.5,
    lastVerdict: {...done, source: 'evaluator'},
  });
  expect('ownerPid' in goal).toBe(false);
  expect('lastFingerprint' in goal).toBe(false);
  expect(prompts[0]).toContain('turn 1/12');
  expect(prompts[0]).toContain(spec.objective);
  expect(prompts[0]).toMatch(/verify.*real checks/i);
  expect(prompts[1]).toContain('turn 2/12');
  expect(prompts[1]).toContain(spec.objective);
  expect(prompts[1]).toContain(keepGoing.summary);
  expect(prompts[1]).toContain(keepGoing.nextFocus);
  expect(events.map(event => [event.type, event.turn])).toEqual([
    ['goal.started', undefined],
    ['goal.turn.started', 1],
    ['goal.evaluated', 1],
    ['goal.turn.started', 2],
    ['goal.evaluated', 2],
    ['goal.completed', undefined],
  ]);
  expect(observed).toEqual(events.map(event => event.type));
  unsubscribe();
  expect(runner.get(session)).toEqual(goal);
  const reopenedStore = new SqliteGoalStore(reopen());
  expect(createRunner({store: reopenedStore}).get(session)).toEqual(goal);
  expect(reopenedStore.getGoal(session)?.lastFingerprint).toEqual(expect.any(String));
  expect(runner.clear(session)).toBe(true);
  expect(runner.clear(session)).toBe(false);
  expect(observed).toHaveLength(6);
  expect(new SqliteGoalStore(db).getGoal(session)).toBeNull();
});

test('open failing checks gate the evaluator until the checks pass', async () => {
  const evaluated: number[] = [];
  const verdicts: GoalEvent[] = [];
  const runner = createRunner({
    executeTurn: async (_id, _prompt, {turn}) => ({...outcome, evidence: turn === 1 ? failedEvidence : evidence}),
    evaluator: {
      evaluate: async input => {
        evaluated.push(input.turn);
        return done;
      },
    },
    onEvent: event => {
      if (event.type === 'goal.evaluated') verdicts.push(event);
    },
  });
  expect(await runner.start('session', spec)).toMatchObject({status: 'completed', turnsCompleted: 2});
  expect(evaluated).toEqual([2]);
  expect(verdicts[0]?.goal.lastVerdict).toMatchObject({
    decision: 'continue',
    source: 'host-oracle',
    summary: expect.stringContaining('bun test example.test.ts:1'),
    nextFocus: 'Resolve failing checks before finishing.',
  });
  expect(verdicts[1]?.goal.lastVerdict?.source).toBe('evaluator');
});

test.each(['failed', 'unverified_modified_oracle'] as const)(
  'verification status %s gates the evaluator',
  async verificationStatus => {
    let calls = 0;
    const sources: (string | undefined)[] = [];
    const runner = createRunner({
      executeTurn: async () => ({...outcome, evidence: {...evidence, verificationStatus}}),
      evaluator: {
        evaluate: async () => {
          calls++;
          return done;
        },
      },
      onEvent: event => {
        if (event.type === 'goal.evaluated') sources.push(event.goal.lastVerdict?.source);
      },
    });
    const goal = await runner.start('session', {...spec, maxTurns: 1});
    expect(goal.status).toBe('budget_limited');
    expect(sources).toEqual(['host-oracle']);
    expect(calls).toBe(0);
  },
);

test('blocks when the independent evaluator is absent', async () => {
  const runner = createRunner({evaluator: undefined});
  expect(await runner.start('session', spec)).toMatchObject({
    status: 'blocked',
    stopReason: 'No independent goal evaluator is configured.',
    turnsCompleted: 1,
  });
});

test('fails closed after two transient evaluator failures', async () => {
  let attempts = 0;
  const runner = createRunner({
    evaluator: {
      evaluate: async () => {
        attempts++;
        throw new FutrynError('TRANSPORT', true);
      },
    },
  });
  expect(await runner.start('session', spec)).toMatchObject({
    status: 'blocked',
    stopReason: 'Goal evaluator could not verify completion.',
  });
  expect(attempts).toBe(2);
});

test('uses the evaluator verdict after one transient failure', async () => {
  let attempts = 0;
  const runner = createRunner({
    evaluator: {
      evaluate: async () => {
        if (++attempts === 1) throw new Error('temporary');
        return {decision: 'blocked', summary: 'Required external evidence is missing.'};
      },
    },
  });
  expect(await runner.start('session', spec)).toMatchObject({
    status: 'blocked',
    stopReason: 'Required external evidence is missing.',
    lastVerdict: {decision: 'blocked', source: 'evaluator'},
  });
  expect(attempts).toBe(2);
});

test('stops after two repeated no-progress fingerprints following the baseline turn', async () => {
  const otherCheck = {command: 'bun run typecheck', exitCode: 2};
  const checks = [...failedEvidence.openFailedChecks, otherCheck];
  const runner = createRunner({
    executeTurn: async (_id, _prompt, {turn}) => ({
      ...outcome,
      evidence: {...evidence, openFailedChecks: turn === 2 ? [...checks].reverse() : checks},
    }),
  });
  expect(await runner.start('session', spec)).toMatchObject({
    status: 'blocked',
    turnsCompleted: 3,
    stagnationCount: 2,
    lastVerdict: {decision: 'blocked', source: 'stagnation'},
    stopReason: 'Stopped after consecutive turns without progress (stagnation guard).',
  });
});

test('checks turn, duration and estimated cost budgets in that order', async () => {
  for (const [maxTurns, elapsed, expected] of [
    [1, 60_000, 'turns'],
    [3, 60_000, 'duration'],
    [3, 0, 'estimated cost'],
  ] as const) {
    let now = 0;
    let sessionCost = 2;
    const runner = createRunner({
      now: () => now,
      getSessionCostUSD: () => sessionCost,
      executeTurn: async () => {
        now += elapsed;
        sessionCost += 0.5;
        return {...outcome, costUSD: 99};
      },
      evaluator: {evaluate: async () => keepGoing},
    });
    expect(
      await runner.start('session', {...spec, maxTurns, maxDurationMs: 60_000, maxEstimatedCostUSD: 0.5}),
    ).toMatchObject({
      status: 'budget_limited',
      turnsCompleted: 1,
      spentCostUSD: 0.5,
      elapsedMs: elapsed,
      stopReason: expect.stringContaining(`Reached maximum ${expected}`),
      lastVerdict: {source: 'budget'},
    });
  }
});

test('pause and resume preserve completed turns and exclude paused time from the duration budget', async () => {
  let now = 0;
  let runs = 0;
  const seenTurns: number[] = [];
  const events: string[] = [];
  const runner = createRunner({
    now: () => now,
    onEvent: event => events.push(event.type),
    executeTurn: async (_id, _prompt, {turn, goal}, signal) => {
      seenTurns.push(turn);
      if (++runs === 3) {
        now += 10_000;
        expect(signal.aborted).toBe(false);
        expect(runner.pause('session')?.stagnationCount).toBe(1);
        expect(signal.aborted).toBe(true);
      } else {
        now += 20_000;
      }
      if (runs === 4) expect(goal.stagnationCount).toBe(0);
      return {...outcome, evidence: failedEvidence};
    },
  });
  expect(await runner.start('session', {...spec, maxDurationMs: 60_000})).toMatchObject({
    status: 'paused',
    stopReason: 'Paused by user.',
    turnsCompleted: 2,
    elapsedMs: 50_000,
  });
  now += 360_000;
  expect(await runner.resume('session')).toMatchObject({
    status: 'budget_limited',
    turnsCompleted: 3,
    elapsedMs: 70_000,
    stagnationCount: 1,
    stopReason: expect.stringContaining('Reached maximum duration'),
  });
  expect(seenTurns).toEqual([1, 2, 3, 3]);
  expect(events.filter(type => type === 'goal.paused' || type === 'goal.resumed')).toEqual([
    'goal.paused',
    'goal.resumed',
  ]);
});

test.each(['clear', 'interrupt', 'close'] as const)(
  '%s during an active turn prevents a late turn result from completing',
  async action => {
    const external = new AbortController();
    const pending = Promise.withResolvers<GoalTurnResult>();
    const entered = Promise.withResolvers<AbortSignal>();
    const events: GoalEvent[] = [];
    const runner = createRunner({
      executeTurn: (_id, _prompt, _context, signal) => {
        entered.resolve(signal);
        return pending.promise;
      },
      onEvent: event => events.push(event),
    });
    const result = runner.start('session', spec, external.signal);
    const signal = await entered.promise;
    if (action === 'clear') expect(runner.clear('session')).toBe(true);
    if (action === 'interrupt') external.abort();
    if (action === 'close') runner.close();
    expect(signal.aborted).toBe(true);
    pending.resolve(outcome);
    const goal = await result;
    expect(goal.turnsCompleted).toBe(0);
    expect(runner.isRunning('session')).toBe(false);
    if (action === 'clear') {
      expect(goal).toMatchObject({status: 'cancelled', stopReason: 'Cleared by user.'});
      expect(runner.get('session')).toBeNull();
      expect(events.map(event => event.type)).toEqual(['goal.started', 'goal.turn.started', 'goal.stopped']);
    } else {
      expect(goal.status).toBe('paused');
      expect(runner.get('session')).toEqual(goal);
      expect(events.map(event => event.type)).toEqual(['goal.started', 'goal.turn.started', 'goal.paused']);
      if (action === 'interrupt') {
        expect(goal.stopReason).toBe('Paused on interrupt; run /goal resume to continue.');
      } else {
        await expect(runner.resume('session')).rejects.toMatchObject({code: 'POLICY'});
      }
    }
  },
);

test('pause during evaluation keeps the executed turn but discards the late verdict', async () => {
  const pending = Promise.withResolvers<typeof done>();
  const entered = Promise.withResolvers<AbortSignal>();
  const runner = createRunner({
    evaluator: {
      evaluate: (_input, signal) => {
        entered.resolve(signal);
        return pending.promise;
      },
    },
  });
  const result = runner.start('session', spec);
  const signal = await entered.promise;
  expect(runner.pause('session', 'Review results.')).toMatchObject({turnsCompleted: 1, status: 'paused'});
  expect(signal.aborted).toBe(true);
  pending.resolve(done);
  expect(await result).toMatchObject({turnsCompleted: 1, status: 'paused', stopReason: 'Review results.'});
  expect(runner.get('session')?.lastVerdict).toBeUndefined();
});

test('an already aborted signal pauses before the first turn', async () => {
  const events: string[] = [];
  const runner = createRunner({onEvent: event => events.push(event.type)});
  expect(await runner.start('session', spec, AbortSignal.abort())).toMatchObject({status: 'paused', turnsCompleted: 0});
  expect(events).toEqual(['goal.started', 'goal.paused']);
});

test('SQLite persists restart downgrade across new connections and cascades conversation deletion', () => {
  const {db, session, reopen} = sqliteFixture();
  const store = new SqliteGoalStore(db, 10);
  const at = new Date(0).toISOString();
  const active: GoalState = {
    id: 'goal',
    sessionId: session,
    objective: spec.objective,
    status: 'active',
    turnsCompleted: 1,
    maxTurns: 12,
    maxDurationMs: 1_800_000,
    startedAt: at,
    updatedAt: at,
    elapsedMs: 5_000,
    spentCostUSD: 0.5,
    stagnationCount: 0,
    ownerPid: 10,
  };
  store.saveGoal(active);
  expect(store.getGoal(session)).toEqual(active);
  const restarted = new SqliteGoalStore(reopen(), 11).getGoal(session);
  expect(restarted).toMatchObject({
    status: 'paused',
    stopReason: 'Paused after restart; run /goal resume to continue.',
    turnsCompleted: 1,
    elapsedMs: 5_000,
  });
  expect(restarted?.ownerPid).toBeUndefined();
  expect(store.getGoal(session)).toEqual(restarted!);
  db.run('DELETE FROM conversations WHERE id = ?', [session]);
  expect(store.getGoal(session)).toBeNull();
});

test('SQLite rejects invalid and corrupt goal payloads without exposing their contents', () => {
  const {db, session} = sqliteFixture();
  const store = new SqliteGoalStore(db);
  expect(goalStateSchema.safeParse({objective: spec.objective}).success).toBe(false);
  expect(() => store.saveGoal({sessionId: session} as GoalState)).toThrow(FutrynError);
  for (const data of ['invalid json', '{"status":"finished"}']) {
    db.run('INSERT OR REPLACE INTO session_goals VALUES (?, ?, ?)', [session, data, '2026-01-01']);
    try {
      store.getGoal(session);
      throw new Error('Expected corrupt data to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(FutrynError);
      expect(error).toMatchObject({code: 'STORAGE'});
      expect(String(error)).not.toContain(data);
    }
  }
});

test('rejects invalid inputs, busy sessions, concurrent starts and non-paused resumes', async () => {
  let busy = true;
  const pending = Promise.withResolvers<GoalTurnResult>();
  const runner = createRunner({isBusy: () => busy, executeTurn: () => pending.promise});
  await expect(runner.start('session', spec)).rejects.toMatchObject({code: 'POLICY'});
  busy = false;
  await expect(runner.resume('missing')).rejects.toMatchObject({code: 'INVALID_INPUT'});
  await expect(runner.start(' ', spec)).rejects.toMatchObject({code: 'INVALID_INPUT'});
  for (const invalidSpec of [
    {objective: ' '},
    {objective: 'a'.repeat(GOAL_LIMITS.maxObjectiveChars + 1)},
    {...spec, maxTurns: 51},
    {...spec, maxDurationMs: 59_999},
    {...spec, maxEstimatedCostUSD: Infinity},
  ]) {
    await expect(runner.start('session', invalidSpec)).rejects.toMatchObject({code: 'INVALID_INPUT'});
  }
  const result = runner.start('session', spec);
  await expect(runner.start('session', spec)).rejects.toMatchObject({code: 'POLICY'});
  await expect(runner.resume('session')).rejects.toMatchObject({code: 'POLICY'});
  pending.resolve(outcome);
  await result;
  await expect(runner.resume('session')).rejects.toMatchObject({code: 'INVALID_INPUT'});
});

test('blocks on terminal turn errors and pauses on cancellation', async () => {
  for (const code of [
    'POLICY',
    'AUTH',
    'FORBIDDEN',
    'PROVIDER_BILLING',
    'CONTEXT_LIMIT',
    'STALLED',
    'STORAGE',
    'UNSUPPORTED',
    'BUDGET',
  ] as const) {
    const runner = createRunner({executeTurn: async () => ({...outcome, errorCode: code})});
    expect(await runner.start('session', spec)).toMatchObject({
      status: 'blocked',
      turnsCompleted: 1,
      stopReason: expect.stringContaining(code),
    });
  }
  const runner = createRunner({
    executeTurn: async () => {
      throw new FutrynError('CANCELLED');
    },
  });
  expect(await runner.start('session', spec)).toMatchObject({
    status: 'paused',
    turnsCompleted: 1,
    stopReason: 'Paused on cancellation.',
  });
});
