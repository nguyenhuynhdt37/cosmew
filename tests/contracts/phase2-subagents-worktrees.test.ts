import {afterEach, expect, test} from 'bun:test';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CosmewError,
  providerSchema,
  type CommandRuntime,
  type HostAgentsConfig,
  type HookPort,
  type ModelEvent,
  type ModelInfo,
  type SubagentNotice,
  type SubagentParentLimits,
  type SubagentWorktreePort,
  type Usage,
} from '@cosmew/contracts';
import {
  BatchRunner,
  SubagentManager,
  computeChildReservation,
  inheritChildLimits,
  NO_RESERVATION,
  normalizeAgentsConfig,
  type ChildRunContext,
} from '@cosmew/agents';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {GitWorktrees} from '@cosmew/workspace';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {memoryVault, scriptedView} from '../fixtures';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const usage = (input: number, output: number, cost: number | null = null): Usage => ({
  inputTokens: input,
  outputTokens: output,
  costUSD: cost,
});

const stubCommands: CommandRuntime = {
  id: 'test-stub',
  label: 'Test Stub',
  availability: () => ({ok: true}),
  capabilities: () => ({
    modes: ['read-only', 'workspace-write', 'danger-full-access'],
    network: false,
    tty: false,
    unsandboxed: true,
    shells: ['bash'],
    tools: [],
  }),
  async run() {
    return {kind: 'exited', exitCode: 0, signal: null, output: '', omittedBytes: 0, durationMs: 1};
  },
};

function createTestManager(options: {
  config?: Partial<HostAgentsConfig>;
  limits?: () => SubagentParentLimits | undefined;
  messages?: () => Array<{role: 'user' | 'assistant'; content: string}>;
  worktrees?: SubagentWorktreePort;
  hooks?: HookPort;
  run?: (context: ChildRunContext, signal: AbortSignal) => Promise<string>;
  runEvents?: (context: ChildRunContext, signal: AbortSignal) => AsyncIterable<ModelEvent>;
  onParentUsage?: (usage: Usage) => void;
  deliverToParent?: (parentId: string, text: string) => 'steered' | 'queued';
  onNotice?: (notice: SubagentNotice) => void;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-phase2d-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  const store = new SqliteConversations(db, s => s, dir);
  const selection = {accountId: '00000000-0000-4000-8000-000000000099', modelId: 'parent-model'};
  const parentId = store.create(selection);
  const contexts: ChildRunContext[] = [];
  const subagents = new SubagentManager({
    getConfig: () => ({maxThreads: 6, maxDepth: 2, ...options.config}),
    getParentState: () => ({
      sessionId: parentId,
      selection,
      analysisOnly: false,
      messages: options.messages?.() ?? [],
      limits: options.limits?.(),
    }),
    lookupModel: ref => {
      const bare = ref.includes(':') ? ref.split(':').slice(1).join(':') : ref;
      if (bare !== 'parent-model') return undefined;
      return {
        selection,
        model: {id: 'parent-model', capabilities: {tools: 'supported'}} as unknown as ModelInfo,
      };
    },
    availableModelIds: () => ['parent-model'],
    store,
    worktrees: options.worktrees,
    hooks: options.hooks,
    runChildTurn: async function* (context, signal) {
      contexts.push(context);
      if (options.runEvents) {
        yield* options.runEvents(context, signal);
        return;
      }
      yield {type: 'started', requestId: crypto.randomUUID()} as never;
      yield {type: 'textDelta', text: await (options.run?.(context, signal) ?? Promise.resolve('ok'))} as never;
    },
    addParentUsage: u => options.onParentUsage?.(u),
    deliverToParent: options.deliverToParent,
    onNotice: options.onNotice,
    redact: text => text,
    waitMinMs: 5,
  });
  return {db, store, parentId, selection, contexts, subagents};
}

// -----------------------------------------------------------------------------
// 1. Fair-share child reservation (fix over-reservation under parent caps)
// -----------------------------------------------------------------------------

test('parallel subagents (2..6) under a shared parent cap all spawn without false AGENT_BUDGET_EXHAUSTED, while single child keeps full budget and spent parent refuses new spawns', async () => {
  // (a) Unit check: computeChildReservation splits across remaining slots when max_child_* is unset or looser.
  const cfg = normalizeAgentsConfig({maxThreads: 6});
  const parentCap: SubagentParentLimits = {
    maxOutputTokens: 1200,
    maxEstimatedCostUSD: 1.2,
    budget: {maxTokens: 12_000, maxCostUSD: 1.2},
    usage: null,
    elapsedMs: 0,
  };
  const firstInherited = inheritChildLimits(parentCap, NO_RESERVATION, cfg);
  expect(firstInherited.ok).toBe(true);
  if (!firstInherited.ok) return;
  expect(firstInherited.limits.budget.maxTokens).toBe(12_000);
  expect(firstInherited.limits.maxOutputTokens).toBe(1200);
  const firstRes = computeChildReservation(parentCap, NO_RESERVATION, firstInherited.limits, cfg, 6);
  expect(firstRes.budget.maxTokens).toBe(2000);
  expect(firstRes.maxOutputTokens).toBe(200);
  expect(firstRes.budget.maxCostUSD).toBeCloseTo(0.2);
  expect(firstRes.maxEstimatedCostUSD).toBeCloseTo(0.2);

  // (b) Single child keeps full parent budget (not artificially sliced down to 1/6).
  {
    const m = createTestManager({limits: () => parentCap});
    const single = await m.subagents.run('single', {
      agent_type: 'explore',
      description: 'solo',
      prompt: 'solo check',
    });
    expect(single.status).toBe('ok');
    expect(m.contexts[0]!.limits.budget.maxTokens).toBe(12_000);
    expect(m.contexts[0]!.limits.maxOutputTokens).toBe(1200);
    expect(m.contexts[0]!.limits.budget.maxCostUSD).toBeCloseTo(1.2);
    expect(m.contexts[0]!.limits.maxEstimatedCostUSD).toBeCloseTo(1.2);
  }

  // (c) 6 parallel background children under the same parent cap (without max_child_*) ALL spawn cleanly.
  {
    const gate = Promise.withResolvers<void>();
    let parentSpent: Usage | null = null;
    const m = createTestManager({
      config: {maxThreads: 6},
      limits: () => ({...parentCap, usage: parentSpent}),
      onParentUsage: u => {
        parentSpent = parentSpent
          ? {
              inputTokens: (parentSpent.inputTokens ?? 0) + (u.inputTokens ?? 0),
              outputTokens: (parentSpent.outputTokens ?? 0) + (u.outputTokens ?? 0),
              costUSD: (parentSpent.costUSD ?? 0) + (u.costUSD ?? 0),
            }
          : u;
      },
      runEvents: async function* () {
        yield {type: 'started', requestId: crypto.randomUUID()};
        await gate.promise;
        const u = usage(500, 100, 0.05);
        yield {type: 'textDelta', text: 'done'};
        yield {type: 'completed', finishReason: 'stop', usage: u};
      },
    });

    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const outcome = await m.subagents.run(`bg-${i}`, {
        agent_type: 'explore',
        description: `parallel-${i}`,
        prompt: `task-${i}`,
        background: true,
      });
      expect(outcome.status).toBe('ok');
      ids.push(JSON.parse(outcome.content).id as string);
    }
    expect(ids).toHaveLength(6);

    // 7th concurrent child hits thread limit (not false budget exhaustion).
    const seventh = await m.subagents.run('bg-7', {
      agent_type: 'explore',
      description: 'overflow',
      prompt: 'task-7',
      background: true,
    });
    expect(seventh).toMatchObject({status: 'error', code: 'AGENT_LIMIT_REACHED'});

    gate.resolve();
    await Promise.all(ids.map(id => m.subagents.scheduler.getTask(id)?.done));

    // Once parent's actual usage reaches the cap, a new spawn MUST still be refused with AGENT_BUDGET_EXHAUSTED.
    parentSpent = usage(10_800, 1200, 1.2);
    const exhausted = await m.subagents.run('after-cap', {
      agent_type: 'explore',
      description: 'over budget',
      prompt: 'too late',
    });
    expect(exhausted).toMatchObject({status: 'error', code: 'AGENT_BUDGET_EXHAUSTED'});
  }

  // (d) BatchRunner fan-out under a shared parent cap succeeds for all items in parallel.
  {
    const m = createTestManager({
      config: {maxThreads: 4},
      limits: () => ({
        maxOutputTokens: 800,
        maxEstimatedCostUSD: 0.8,
        budget: {maxTokens: 4000, maxCostUSD: 0.8},
        usage: null,
        elapsedMs: 0,
      }),
      run: async ctx => {
        await Bun.sleep(15);
        return `batch:${ctx.prompt}`;
      },
    });
    const batch = new BatchRunner({
      subagents: m.subagents,
      maxThreads: () => m.subagents.scheduler.maxThreads(),
      isAnalysisOnly: () => false,
      redact: text => text,
    });
    const result = await batch.run({
      concurrency: 4,
      items: [
        {label: 'one', prompt: 'p1'},
        {label: 'two', prompt: 'p2'},
        {label: 'three', prompt: 'p3'},
        {label: 'four', prompt: 'p4'},
      ],
    });
    expect(result.status).toBe('completed');
    expect(result.completedCount).toBe(4);
    expect(result.failedCount).toBe(0);
  }
});

// -----------------------------------------------------------------------------
// 2. Fix lost message during await closeWorktree() in startBackgroundLoop()
// -----------------------------------------------------------------------------

test('agent_message sent while startBackgroundLoop is awaiting closeWorktree waits and resumes cleanly with zero lost messages', async () => {
  const finishStarted = Promise.withResolvers<void>();
  const allowFinish = Promise.withResolvers<void>();
  const acquireCalls: string[] = [];
  const finishCalls: string[] = [];
  const delivered: string[] = [];

  const worktrees: SubagentWorktreePort = {
    acquire: id => {
      acquireCalls.push(id);
      return {
        ok: true,
        worktree: {path: `/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
      };
    },
    finish: id => {
      finishCalls.push(id);
      return {
        changed: false,
        worktree: {path: `/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
      };
    },
  };

  // Async WorktreeRemove hook suspends finishWorktree() inside settleChildRun() so we deterministically
  // hit the exact window where closeWorktree() is still awaiting while task.status is still 'running'.
  let removeHookCount = 0;
  const hooks: HookPort = {
    snapshot: () => ({entries: [], diagnostics: []}) as never,
    run: async input => {
      if (input.event === 'WorktreeRemove' && ++removeHookCount === 1) {
        finishStarted.resolve();
        await allowFinish.promise;
      }
      return {action: 'continue', events: []};
    },
    shutdown: async () => {},
  };

  const promptsSeen: string[] = [];
  const m = createTestManager({
    worktrees,
    hooks,
    deliverToParent: (_parent, text) => {
      delivered.push(text);
      return 'queued';
    },
    run: async ctx => {
      promptsSeen.push(ctx.prompt);
      return `reply:${ctx.prompt}`;
    },
  });

  const started = await m.subagents.run('call-wt', {
    agent_type: 'worker',
    description: 'isolated bg worker',
    prompt: 'turn-1',
    background: true,
    isolation: 'worktree',
  });
  expect(started.status).toBe('ok');
  const id = JSON.parse(started.content).id as string;

  // Wait until turn 1 has finished consumeTurn and entered await closeWorktree().
  await finishStarted.promise;
  const liveTask = m.subagents.scheduler.getTask(id)!;
  expect(liveTask.status).toBe('running');
  expect(liveTask.settling).toBe(true);

  // Send two concurrent messages right inside the closeWorktree() window!
  const msg1Promise = m.subagents.message({id, message: 'follow-up-1'});
  const msg2Promise = m.subagents.message({id, message: 'follow-up-2'});

  // Release closeWorktree() so turn 1 finishes settling and the waiting message resumes cleanly.
  allowFinish.resolve();
  const [msg1, msg2] = await Promise.all([msg1Promise, msg2Promise]);
  expect(msg1.status).toBe('ok');
  expect(msg2.status).toBe('ok');
  const deliveries = [JSON.parse(msg1.content).delivery, JSON.parse(msg2.content).delivery].sort();
  expect(deliveries).toEqual(['queued', 'resumed']);

  await m.subagents.scheduler.getTask(id)?.done;
  expect(promptsSeen).toEqual(['turn-1', 'follow-up-1', 'follow-up-2']);
  expect(m.subagents.scheduler.getTask(id)?.inbox).toEqual([]);
  expect(acquireCalls).toHaveLength(2); // initial run + single resume after closeWorktree
  expect(delivered.some(d => d.includes('reply:follow-up-2'))).toBe(true);
});

// -----------------------------------------------------------------------------
// 3. Fix lost notification when agent_wait() aborts right at completion window
// -----------------------------------------------------------------------------

test('agent_wait aborted in the completion window flushes deferred parent notification without losing completion or duplicating on normal waits', async () => {
  // Case A: single waiter aborts right as the child settles (after notifyParent deferred due to waiters > 0).
  {
    const childGate = Promise.withResolvers<void>();
    const delivered: string[] = [];
    const notices: SubagentNotice[] = [];
    const m = createTestManager({
      deliverToParent: (_parent, text) => {
        delivered.push(text);
        return 'queued';
      },
      onNotice: notice => notices.push(notice),
      run: async () => {
        await childGate.promise;
        return 'CRITICAL_RESULT_ALPHA';
      },
    });

    const started = await m.subagents.run('bg-wait-abort', {
      agent_type: 'explore',
      description: 'race test',
      prompt: 'work',
      background: true,
    });
    const id = JSON.parse(started.content).id as string;
    const task = m.subagents.scheduler.getTask(id)!;

    const controller = new AbortController();
    const waitPromise = m.subagents.wait({ids: [id], timeout_ms: 5000}, controller.signal);
    expect(task.waiters).toBe(1);

    // Abort the waiter synchronously from a task listener fired inside settleChildRun(),
    // reproducing the exact microtask window between notifyListeners() + deferred notifyParent()
    // and agent_wait resuming after await.
    task.listeners.add(() => {
      if (task.status === 'completed') controller.abort();
    });

    childGate.resolve();
    await expect(waitPromise).rejects.toThrow(CosmewError);
    await task.done;

    expect(task.waiters).toBe(0);
    expect(task.deferredNotification).toBeUndefined();
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain('CRITICAL_RESULT_ALPHA');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({agentId: id, status: 'completed', delivery: 'queued'});
  }

  // Case B: two concurrent waiters — waiter 1 aborts while waiter 2 receives finals -> NO duplicate notifyParent.
  {
    const childGate = Promise.withResolvers<void>();
    const delivered: string[] = [];
    const m = createTestManager({
      deliverToParent: (_parent, text) => {
        delivered.push(text);
        return 'queued';
      },
      run: async () => {
        await childGate.promise;
        return 'SHARED_RESULT_BETA';
      },
    });
    const started = await m.subagents.run('bg-two-waiters', {
      agent_type: 'explore',
      description: 'two waiters',
      prompt: 'work',
      background: true,
    });
    const id = JSON.parse(started.content).id as string;
    const task = m.subagents.scheduler.getTask(id)!;

    const c1 = new AbortController();
    const c2 = new AbortController();
    const w1 = m.subagents.wait({ids: [id], timeout_ms: 5000}, c1.signal);
    const w2 = m.subagents.wait({ids: [id], timeout_ms: 5000}, c2.signal);
    expect(task.waiters).toBe(2);

    task.listeners.add(() => {
      if (task.status === 'completed') c1.abort();
    });

    childGate.resolve();
    await expect(w1).rejects.toThrow(CosmewError);
    const res2 = await w2;
    expect(res2.status).toBe('ok');
    expect(JSON.parse(res2.content).status[id]).toMatchObject({
      status: 'completed',
      summary: 'SHARED_RESULT_BETA',
    });
    await task.done;
    expect(delivered).toHaveLength(0);
  }
});

// -----------------------------------------------------------------------------
// 4. fork_context prompt_history hygiene, message() double-resume guard,
//    and agent_close cleaning up interrupted worktrees
// -----------------------------------------------------------------------------

test('fork_context copies parent messages via appendContext without polluting prompt_history', async () => {
  const m = createTestManager({
    messages: () => [
      {role: 'user', content: 'PARENT_PROMPT_ONE'},
      {role: 'assistant', content: 'Assistant answer one'},
      {role: 'user', content: 'PARENT_PROMPT_TWO'},
    ],
    run: async ctx => `forked:${ctx.initialMessages.length}`,
  });

  // Record parent's own prompt first so prompt_history has baseline rows.
  m.store.append(m.parentId, {role: 'user', content: 'PARENT_PROMPT_ONE'}, 'committed');
  const beforeTotal = (m.db.query('SELECT COUNT(*) AS n FROM prompt_history').get() as {n: number}).n;
  expect(beforeTotal).toBe(1);

  const outcome = await m.subagents.run('call-fork', {
    agent_type: 'general',
    description: 'forked child',
    prompt: 'continue from parent',
    fork_context: true,
  });
  expect(outcome.status).toBe('ok');
  expect(m.contexts[0]!.initialMessages).toHaveLength(3);

  const childId = m.contexts[0]!.agentId;
  const childHistoryRows = (
    m.db.query('SELECT COUNT(*) AS n FROM prompt_history WHERE conversation=?').get(childId) as {n: number}
  ).n;
  expect(childHistoryRows).toBe(0);

  const afterTotal = (m.db.query('SELECT COUNT(*) AS n FROM prompt_history').get() as {n: number}).n;
  expect(afterTotal).toBe(beforeTotal);

  // Copied messages must have created_at = NULL so future schema migrations never backfill them into prompt_history.
  const nonNullTimestamps = (
    m.db
      .query("SELECT COUNT(*) AS n FROM messages WHERE conversation=? AND role='user' AND created_at IS NOT NULL")
      .get(childId) as {n: number}
  ).n;
  expect(nonNullTimestamps).toBe(0);
});

test('SubagentManager.message() double-resume mutex prevents concurrent callers from starting two background loops', async () => {
  let acquireCount = 0;
  let activeTurns = 0;
  let peakConcurrentTurns = 0;
  const acquireGate = Promise.withResolvers<void>();
  const turnGate = Promise.withResolvers<void>();
  let holdNextAcquire = false;
  const seenPrompts: string[] = [];

  const worktrees: SubagentWorktreePort = {
    acquire: ((id: string) => {
      acquireCount++;
      const worktree = {path: `/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'};
      if (!holdNextAcquire) return {ok: true, worktree};
      return acquireGate.promise.then(() => ({ok: true as const, worktree}));
    }) as unknown as SubagentWorktreePort['acquire'],
    finish: id => ({
      changed: true,
      worktree: {path: `/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
    }),
  };

  const m = createTestManager({
    worktrees,
    run: async ctx => {
      activeTurns++;
      peakConcurrentTurns = Math.max(peakConcurrentTurns, activeTurns);
      seenPrompts.push(ctx.prompt);
      try {
        if (ctx.prompt === 'resume-1') await turnGate.promise;
        return `done:${ctx.prompt}`;
      } finally {
        activeTurns--;
      }
    },
  });

  // Initial background run completes and becomes idle.
  const initial = await m.subagents.run('call-init', {
    agent_type: 'worker',
    description: 'idle isolated worker',
    prompt: 'initial-turn',
    background: true,
    isolation: 'worktree',
  });
  const id = JSON.parse(initial.content).id as string;
  await m.subagents.scheduler.getTask(id)!.done;
  expect(acquireCount).toBe(1);

  // Now hold the async worktrees.acquire(id) during concurrent double-resume.
  holdNextAcquire = true;
  const p1 = m.subagents.message({id, message: 'resume-1'});
  const p2 = m.subagents.message({id, message: 'resume-2'});

  acquireGate.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  expect(r1.status).toBe('ok');
  expect(r2.status).toBe('ok');
  expect(acquireCount).toBe(2); // ONLY one acquire for the concurrent double-resume!

  turnGate.resolve();
  await m.subagents.scheduler.getTask(id)!.done;

  expect(peakConcurrentTurns).toBe(1);
  expect(seenPrompts).toEqual(['initial-turn', 'resume-1', 'resume-2']);
});

test('agent_close cleans up unchanged worktrees for interrupted subagents after restart while preserving changed ones', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-close-int-')));
  cleanups.push(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'repo');
  const wtBase = join(root, 'worktrees');
  mkdirSync(repo, {recursive: true});
  const git = (...args: string[]) =>
    spawnSync(
      'git',
      ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
      {encoding: 'utf8'},
    );
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'base\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');

  const gitWorktrees = new GitWorktrees({workspaceRoot: repo, baseDirectory: wtBase});
  // Simulate a fresh process whose in-memory worktreeInfos map is empty: finish() opens on demand.
  const restartedWorktreePort: SubagentWorktreePort = {
    acquire: id => {
      const info = gitWorktrees.open(id) ?? gitWorktrees.create(id);
      return {ok: true, worktree: {path: info.path, branch: info.branch, gitCommonDir: info.gitCommonDir}};
    },
    finish: id => {
      const info = gitWorktrees.open(id);
      if (!info) return undefined;
      const outcome = gitWorktrees.finish(info);
      return {
        changed: outcome.changed,
        worktree: {path: info.path, branch: info.branch, gitCommonDir: info.gitCommonDir},
      };
    },
  };

  const m = createTestManager({worktrees: restartedWorktreePort});

  const makeInterrupted = (changed: boolean) => {
    const childId = m.store.create(m.selection);
    const info = gitWorktrees.create(childId);
    if (changed) writeFileSync(join(info.path, 'dirty.txt'), 'keep me\n');
    m.store.saveSubagentSession({
      id: childId,
      parentConversationId: m.parentId,
      parentTurnId: null,
      callId: `call-${childId.slice(0, 8)}`,
      depth: 1,
      agentType: 'worker',
      description: changed ? 'dirty interrupted' : 'clean interrupted',
      prompt: 'interrupted work',
      selection: m.selection,
      forkContext: false,
      background: true,
      isolation: 'worktree',
      status: 'running', // no live task in scheduler => treated as 'interrupted'
      createdAt: new Date().toISOString(),
      finishedAt: null,
    });
    return {childId, info};
  };

  const cleanChild = makeInterrupted(false);
  const dirtyChild = makeInterrupted(true);

  const closeClean = await m.subagents.close({id: cleanChild.childId});
  expect(closeClean.status).toBe('ok');
  expect(JSON.parse(closeClean.content)).toEqual({previous_status: 'interrupted'});
  expect(existsSync(cleanChild.info.path)).toBe(false);
  expect(git('branch', '--list', cleanChild.info.branch).stdout.trim()).toBe('');

  const closeDirty = await m.subagents.close({id: dirtyChild.childId});
  expect(closeDirty.status).toBe('ok');
  expect(JSON.parse(closeDirty.content)).toEqual({previous_status: 'interrupted'});
  expect(existsSync(dirtyChild.info.path)).toBe(true);
  expect(readFileSync(join(dirtyChild.info.path, 'dirty.txt'), 'utf8')).toBe('keep me\n');
  gitWorktrees.remove(dirtyChild.info);
});

// -----------------------------------------------------------------------------
// 5 & 6. Runtime fallback for explore/plan small_model on AUTH / NOT_FOUND / PROVIDER_BILLING
// -----------------------------------------------------------------------------

function sseChatResponse(
  model: string,
  reply: {text?: string; calls?: {id: string; name: string; input: unknown}[]},
  counter: number,
): Response {
  const base = {id: `chunk-${counter}`, object: 'chat.completion.chunk', created: 123, model};
  const toolCalls = reply.calls?.map((c, index) => ({
    index,
    id: c.id,
    type: 'function',
    function: {name: c.name, arguments: JSON.stringify(c.input)},
  }));
  const packets = [
    {
      ...base,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            ...(reply.text !== undefined ? {content: reply.text} : {}),
            ...(toolCalls?.length ? {tool_calls: toolCalls} : {}),
          },
          finish_reason: null,
        },
      ],
    },
    {
      ...base,
      choices: [{index: 0, delta: {}, finish_reason: toolCalls?.length ? 'tool_calls' : 'stop'}],
      usage: {prompt_tokens: 12, completion_tokens: 6, total_tokens: 18},
    },
  ];
  return new Response(packets.map(p => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: {'content-type': 'text/event-stream'},
  });
}

test('explore and plan subagents routed via model_routing.small_model fall back to parent model on AUTH, NOT_FOUND, and PROVIDER_BILLING, while explicit model choices do not fall back', async () => {
  const runFallbackScenario = async (options: {
    configToml: string;
    agentType: 'explore' | 'plan';
    explicitModel?: string;
    smallFailureStatus: number;
    smallFailureBody?: Record<string, unknown>;
  }) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-small-fallback-')));
    cleanups.push(() => rmSync(root, {recursive: true, force: true}));
    const project = join(root, 'project');
    const home = join(root, 'home');
    const state = join(home, '.cosmew');
    mkdirSync(project, {recursive: true});
    mkdirSync(state, {recursive: true, mode: 0o700});
    const configPath = join(state, 'config.toml');
    writeFileSync(configPath, options.configToml, {mode: 0o600});
    chmodSync(configPath, 0o600);

    let seq = 0;
    const childAttemptedModels: string[] = [];
    let parentToolResult: {status?: string; content: string} | undefined;

    const fetchFixture = (async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'GET') {
        return Response.json({
          data: [
            {id: 'parent-model', context_length: 128_000, supported_parameters: ['tools']},
            {id: 'small-model', context_length: 128_000, supported_parameters: ['tools']},
          ],
        });
      }
      const body = (await request.json()) as Record<string, unknown>;
      const model = String(body.model ?? '');
      const view = scriptedView('chat', body);
      const isChild =
        view.system.includes('You are an explore subagent') ||
        view.system.includes('You are a read-only planning subagent');

      if (isChild) {
        childAttemptedModels.push(model);
        if (model === 'small-model') {
          return Response.json(options.smallFailureBody ?? {error: {message: `failed ${options.smallFailureStatus}`}}, {
            status: options.smallFailureStatus,
          });
        }
        return sseChatResponse(model, {text: `FALLBACK_OK_ON_${model}`}, ++seq);
      }

      if (!view.results.length) {
        return sseChatResponse(
          model,
          {
            calls: [
              {
                id: 'sub-1',
                name: 'agent',
                input: {
                  agent_type: options.agentType,
                  description: `run ${options.agentType}`,
                  prompt: 'inspect workspace',
                  ...(options.explicitModel ? {model: options.explicitModel} : {}),
                },
              },
            ],
          },
          ++seq,
        );
      }
      parentToolResult = {content: view.results[0]!.content};
      return sseChatResponse(model, {text: 'parent finished'}, ++seq);
    }) as typeof globalThis.fetch;

    const app = startup(state, {
      permissions: {mode: 'acceptEdits'},
      vault: memoryVault(),
      fetch: fetchFixture,
      skillsHome: home,
      memoriesHome: home,
      commands: () => stubCommands,
    });
    cleanups.push(async () => {
      await app.shutdownCommands();
      app.db.close();
    });
    app.registry.add(
      providerSchema.parse({
        id: 'fixture',
        name: 'Fixture',
        protocol: 'chat',
        baseURL: 'https://fixture.invalid/v1',
        auth: 'none',
        catalog: 'openai',
        metadataVersion: 1,
      }),
    );
    await app.accounts.add('fixture', 'main', {kind: 'none'});
    const client = app.createFutrynClient(project);
    await client.discoverModels();
    client.selectModel('parent-model');
    client.setToolsEnabled(true);

    const events: ModelEvent[] = [];
    for await (const event of client.sendMessage('delegate read-only task')) events.push(event);
    const toolResult = events.flatMap(e =>
      e.type === 'toolResult' && e.result.callId === 'sub-1' ? [e.result] : [],
    )[0];
    return {childAttemptedModels, toolResult, parentToolResult, subagents: client.subagents()};
  };

  // (a) explore + small_model fails with 401 AUTH -> automatically retries on parent-model and succeeds.
  const exploreAuth = await runFallbackScenario({
    configToml: '[model_routing]\nsmall_model = "small-model"\n',
    agentType: 'explore',
    smallFailureStatus: 401,
  });
  expect(exploreAuth.childAttemptedModels).toEqual(['small-model', 'parent-model']);
  expect(exploreAuth.toolResult?.status).toBe('ok');
  expect(exploreAuth.toolResult?.content).toContain('FALLBACK_OK_ON_parent-model');
  expect(exploreAuth.subagents[0]?.selection.modelId).toBe('parent-model');

  // (b) plan + small_model fails with 404 NOT_FOUND -> automatically retries on parent-model and succeeds.
  const planNotFound = await runFallbackScenario({
    configToml: '[model_routing]\nsmall_model = "small-model"\n',
    agentType: 'plan',
    smallFailureStatus: 404,
  });
  expect(planNotFound.childAttemptedModels).toEqual(['small-model', 'parent-model']);
  expect(planNotFound.toolResult?.status).toBe('ok');
  expect(planNotFound.toolResult?.content).toContain('FALLBACK_OK_ON_parent-model');
  expect(planNotFound.subagents[0]?.selection.modelId).toBe('parent-model');

  // (c) explore + small_model fails with 402 PROVIDER_BILLING -> automatically retries on parent-model and succeeds.
  const exploreBilling = await runFallbackScenario({
    configToml: '[model_routing]\nsmall_model = "small-model"\n',
    agentType: 'explore',
    smallFailureStatus: 402,
    smallFailureBody: {error: {code: 'insufficient_quota', message: 'Insufficient credits'}},
  });
  expect(exploreBilling.childAttemptedModels).toEqual(['small-model', 'parent-model']);
  expect(exploreBilling.toolResult?.status).toBe('ok');
  expect(exploreBilling.toolResult?.content).toContain('FALLBACK_OK_ON_parent-model');

  // (d) Explicit `model: "small-model"` on the agent tool call MUST NOT silently fall back to parent-model.
  const explicitArg = await runFallbackScenario({
    configToml: '[model_routing]\nsmall_model = "small-model"\n',
    agentType: 'explore',
    explicitModel: 'small-model',
    smallFailureStatus: 401,
  });
  expect(explicitArg.childAttemptedModels).toEqual(['small-model']);
  expect(explicitArg.toolResult?.status).toBe('error');
  expect(explicitArg.toolResult?.code).toBe('AUTH');

  // (e) Explicit `[agents.explore] model = "small-model"` MUST NOT silently fall back to parent-model.
  const explicitRole = await runFallbackScenario({
    configToml: '[model_routing]\nsmall_model = "small-model"\n[agents.explore]\nmodel = "small-model"\n',
    agentType: 'explore',
    smallFailureStatus: 404,
  });
  expect(explicitRole.childAttemptedModels).toEqual(['small-model']);
  expect(explicitRole.toolResult?.status).toBe('error');
  expect(explicitRole.toolResult?.code).toBe('NOT_FOUND');
});
