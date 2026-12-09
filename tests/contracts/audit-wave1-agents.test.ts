import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  CosmewError,
  parseSyntheticSystemNotification,
  type HookInput,
  type HookOutcome,
  type HookPort,
  type ModelEvent,
  type ModelInfo,
  type SubagentParentLimits,
  type SubagentWorktreePort,
  type ToolDescriptor,
  type Usage,
} from '@cosmew/contracts';
import {
  BUILTIN_AGENT_PROFILES,
  SubagentManager,
  filterSubagentTools,
  formatSubagentNotification,
  isToolAllowedForProfile,
  profileFromDefinition,
  truncateBalanced,
  type ChildRunContext,
} from '@cosmew/agents';
import {SqliteConversations, openPrivateDatabase} from '@cosmew/persistence';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

const usage = (input: number, output: number, cost: number | null = null): Usage => ({
  inputTokens: input,
  outputTokens: output,
  costUSD: cost,
});

function createManager(options: {
  maxThreads?: number;
  maxChildTokens?: number;
  limits?: () => SubagentParentLimits | undefined;
  hooks?: HookPort;
  worktrees?: SubagentWorktreePort;
  onParentUsage?: (u: Usage) => void;
  onBackgroundEvent?: () => void;
  onNotice?: () => void;
  deliverToParent?: (parentId: string, text: string) => 'steered' | 'queued';
  runEvents?: (context: ChildRunContext, signal: AbortSignal) => AsyncIterable<ModelEvent>;
  run?: (context: ChildRunContext, signal: AbortSignal) => Promise<string>;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-audit-wave1-'));
  const db = openPrivateDatabase(dir);
  cleanup.push(() => {
    try {
      db.close();
    } catch {
      /* already closed in fault-injection tests */
    }
    rmSync(dir, {recursive: true, force: true});
  });
  const store = new SqliteConversations(db, s => s);
  const selection = {accountId: '00000000-0000-4000-8000-000000000020', modelId: 'fixture-model'};
  const parentId = store.create(selection);
  const contexts: ChildRunContext[] = [];

  const subagents = new SubagentManager({
    getConfig: () => ({
      maxThreads: options.maxThreads ?? 4,
      maxDepth: 2,
      ...(options.maxChildTokens !== undefined ? {maxChildTokens: options.maxChildTokens} : {}),
    }),
    getParentState: () => ({
      sessionId: parentId,
      selection,
      analysisOnly: false,
      messages: [],
      limits: options.limits?.(),
    }),
    lookupModel: () => ({
      selection,
      model: {id: 'fixture-model', capabilities: {tools: 'supported'}} as unknown as ModelInfo,
    }),
    availableModelIds: () => ['fixture-model'],
    store,
    hooks: options.hooks,
    worktrees: options.worktrees,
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
    onBackgroundEvent: () => options.onBackgroundEvent?.(),
    onNotice: () => options.onNotice?.(),
    deliverToParent: options.deliverToParent,
    redact: text => text,
    waitMinMs: 5,
  });

  return {subagents, store, db, parentId, contexts, selection};
}

function makeHooks(run: (input: HookInput, signal?: AbortSignal) => Promise<HookOutcome>): HookPort {
  return {
    snapshot: () => ({supported: true, hooks: []}),
    shutdown: async () => {},
    run,
  };
}

// ---- 1. Pending reservation race condition across async hooks / worktrees -----------------------------------

test('pending reservation prevents concurrent siblings from oversubscribing parent budget across await runSpawnHook', async () => {
  let hookStarted!: () => void;
  const waitHookStarted = new Promise<void>(resolve => (hookStarted = resolve));
  let releaseHook!: () => void;
  const hookGate = new Promise<void>(resolve => (releaseHook = resolve));
  let hookCalls = 0;

  const hooks = makeHooks(async input => {
    hookCalls++;
    if (input.event === 'SubagentStart' && hookCalls === 1) {
      hookStarted();
      await hookGate;
    }
    return {action: 'continue', events: []};
  });

  const m = createManager({
    hooks,
    maxChildTokens: 1000,
    limits: () => ({budget: {maxTokens: 1000}, usage: null, elapsedMs: 0}),
  });

  // First child enters async SubagentStart hook and holds the entire 1000-token remainder as pending reservation.
  const firstPromise = m.subagents.run('call-1', {
    agent_type: 'explore',
    description: 'first child',
    prompt: 'first',
  });
  await waitHookStarted;

  // Concurrent second child arrives while first is still awaiting SubagentStart: must be refused immediately.
  const secondOutcome = await m.subagents.run('call-2', {
    agent_type: 'explore',
    description: 'second child',
    prompt: 'second',
  });
  expect(secondOutcome).toMatchObject({status: 'error', code: 'AGENT_BUDGET_EXHAUSTED'});
  expect(hookCalls).toBe(1);

  releaseHook();
  const firstOutcome = await firstPromise;
  expect(firstOutcome.status).toBe('ok');
  expect(m.contexts).toHaveLength(1);
  expect(m.contexts[0]!.limits.budget.maxTokens).toBe(1000);
  expect(m.subagents.scheduler.activeCount()).toBe(0);
});

test('concurrent capped siblings sum multiple pending reservations accurately across await runSpawnHook', async () => {
  const gates: Array<() => void> = [];
  let entered = 0;
  let twoEntered!: () => void;
  const waitTwoEntered = new Promise<void>(resolve => (twoEntered = resolve));

  const m = createManager({
    maxChildTokens: 600,
    limits: () => ({budget: {maxTokens: 1000}, usage: null, elapsedMs: 0}),
    hooks: makeHooks(async input => {
      if (input.event === 'SubagentStart') {
        entered++;
        if (entered === 2) twoEntered();
        await new Promise<void>(resolve => gates.push(resolve));
      }
      return {action: 'continue', events: []};
    }),
  });

  const p1 = m.subagents.run('p1', {agent_type: 'explore', description: 'd1', prompt: 'one'});
  const p2 = m.subagents.run('p2', {agent_type: 'explore', description: 'd2', prompt: 'two'});
  await waitTwoEntered;

  // Both p1 (600) and p2 (400) are awaiting SubagentStart; p3 must see 1000 reserved and be rejected.
  const p3Outcome = await m.subagents.run('p3', {agent_type: 'explore', description: 'd3', prompt: 'three'});
  expect(p3Outcome).toMatchObject({status: 'error', code: 'AGENT_BUDGET_EXHAUSTED'});

  for (const release of gates) release();
  const [r1, r2] = await Promise.all([p1, p2]);
  expect(r1.status).toBe('ok');
  expect(r2.status).toBe('ok');
  expect(m.contexts.map(c => c.limits.budget.maxTokens)).toEqual([600, 400]);
  expect(m.subagents.scheduler.activeCount()).toBe(0);
});

test('pending reservation is released in finally when SubagentStart/WorktreeCreate hook blocks, throws, or worktree acquire fails', async () => {
  let releaseFirstHook!: () => void;
  const firstHookGate = new Promise<void>(resolve => (releaseFirstHook = resolve));
  let firstHookEntered!: () => void;
  const waitFirstHook = new Promise<void>(resolve => (firstHookEntered = resolve));
  let mode: 'block' | 'throw' | 'block-wt' | 'allow' = 'block';

  const hooks = makeHooks(async input => {
    if (input.event === 'SubagentStart') {
      if (mode === 'block') {
        firstHookEntered();
        await firstHookGate;
        return {action: 'block', reason: 'blocked by policy hook', events: []};
      }
      if (mode === 'throw') throw new Error('hook crashed');
    }
    if (input.event === 'WorktreeCreate' && mode === 'block-wt') {
      return {action: 'block', reason: 'worktree hook blocked', events: []};
    }
    return {action: 'continue', events: []};
  });

  const dummyWorktrees: SubagentWorktreePort = {
    acquire: id => ({
      ok: true,
      worktree: {path: `/tmp/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
    }),
    finish: id => ({
      changed: false,
      worktree: {path: `/tmp/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
    }),
  };

  const m = createManager({
    hooks,
    worktrees: dummyWorktrees,
    maxChildTokens: 600,
    limits: () => ({budget: {maxTokens: 1000}, usage: null, elapsedMs: 0}),
  });

  // Spawn 1 reserves 600 tokens while blocked in SubagentStart hook.
  const blockedPromise = m.subagents.run('c-block', {
    agent_type: 'explore',
    description: 'blocked',
    prompt: 'one',
  });
  await waitFirstHook;
  releaseFirstHook();
  const blocked = await blockedPromise;
  expect(blocked).toMatchObject({status: 'denied', code: 'HOOK_BLOCKED'});
  expect(m.subagents.scheduler.activeCount()).toBe(0);

  mode = 'throw';
  const thrown = await m.subagents.run('c-throw', {
    agent_type: 'explore',
    description: 'throws',
    prompt: 'two',
  });
  expect(thrown).toMatchObject({status: 'error', code: 'EXECUTION_FAILED'});
  expect(m.subagents.scheduler.activeCount()).toBe(0);

  mode = 'block-wt';
  const wtHookBlocked = await m.subagents.run('c-wt-hook', {
    agent_type: 'worker',
    description: 'wt blocked',
    prompt: 'three',
    isolation: 'worktree',
  });
  expect(wtHookBlocked).toMatchObject({status: 'denied', code: 'HOOK_BLOCKED'});
  expect(m.subagents.scheduler.activeCount()).toBe(0);

  // If any failed pre-run spawn leaked its 600-token reservation, this child could not get 600.
  mode = 'allow';
  const recovered = await m.subagents.run('c-ok', {
    agent_type: 'explore',
    description: 'recovered',
    prompt: 'four',
  });
  expect(recovered.status).toBe('ok');
  expect(m.contexts).toHaveLength(1);
  expect(m.contexts[0]!.limits.budget.maxTokens).toBe(600);

  // Also verify failed worktree acquire cleans up pending reservation and slot.
  const failingWt: SubagentWorktreePort = {
    acquire: () => ({ok: false, code: 'UNSUPPORTED', message: 'not a git repo'}),
    finish: () => undefined,
  };
  const wtManager = createManager({
    worktrees: failingWt,
    limits: () => ({budget: {maxTokens: 500}, usage: null, elapsedMs: 0}),
  });
  const wtFailed = await wtManager.subagents.run('c-wt-fail', {
    agent_type: 'worker',
    description: 'wt fail',
    prompt: 'work',
    isolation: 'worktree',
  });
  expect(wtFailed).toMatchObject({status: 'error', code: 'UNSUPPORTED'});
  expect(wtManager.subagents.scheduler.activeCount()).toBe(0);

  const wtAfter = await wtManager.subagents.run('c-wt-after', {
    agent_type: 'explore',
    description: 'after wt fail',
    prompt: 'ok',
  });
  expect(wtAfter.status).toBe('ok');
  expect(wtManager.contexts[0]!.limits.budget.maxTokens).toBe(500);
});

test('rechecks parent budget after async hook in case parent usage increased while hook waited', async () => {
  let parentSpent: Usage | null = null;
  let hookWaiting!: () => void;
  const waitHook = new Promise<void>(resolve => (hookWaiting = resolve));
  let releaseHook!: () => void;
  const gateHook = new Promise<void>(resolve => (releaseHook = resolve));

  const m = createManager({
    limits: () => ({budget: {maxTokens: 1000}, usage: parentSpent, elapsedMs: 0}),
    hooks: makeHooks(async () => {
      hookWaiting();
      await gateHook;
      return {action: 'continue', events: []};
    }),
  });

  const pending = m.subagents.run('call-recheck', {
    agent_type: 'explore',
    description: 'recheck',
    prompt: 'go',
  });
  await waitHook;
  // While the hook was awaiting, the parent spent the entire 1000-token budget.
  parentSpent = usage(700, 300);
  releaseHook();

  const outcome = await pending;
  expect(outcome).toMatchObject({status: 'error', code: 'AGENT_BUDGET_EXHAUSTED'});
  expect(m.contexts).toHaveLength(0);
  expect(m.subagents.scheduler.activeCount()).toBe(0);
});

// ---- 2. startBackgroundLoop exception & resource cleanup -----------------------------------------------------

test('startBackgroundLoop catches post-turn/settlement errors without unhandledRejection and cleans up slot, reservation, status, and worktree', async () => {
  const rejections: unknown[] = [];
  const onUnhandled = (reason: unknown) => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  cleanup.push(() => process.off('unhandledRejection', onUnhandled));

  const finishCalls: string[] = [];
  const worktrees: SubagentWorktreePort = {
    acquire: id => ({
      ok: true,
      worktree: {path: `/tmp/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
    }),
    finish: id => {
      finishCalls.push(id);
      return {
        changed: false,
        worktree: {path: `/tmp/wt/${id}`, branch: `cosmew/agent-${id.slice(0, 8)}`, gitCommonDir: '/repo/.git'},
      };
    },
  };

  // Scenario A: addParentUsage throws inside settleChildRun, and observer callbacks throw too.
  const m1 = createManager({
    maxThreads: 1,
    limits: () => ({budget: {maxTokens: 1000}, usage: null, elapsedMs: 0}),
    worktrees,
    onParentUsage: () => {
      throw new Error('parent usage ledger failure');
    },
    onBackgroundEvent: () => {
      throw new Error('background observer failure');
    },
    onNotice: () => {
      throw new Error('notice observer failure');
    },
    runEvents: async function* () {
      yield {type: 'started', requestId: crypto.randomUUID()};
      yield {type: 'textDelta', text: 'partial work'};
      yield {type: 'completed', finishReason: 'stop', usage: usage(50, 25)};
    },
  });

  const started1 = await m1.subagents.run('bg-err-1', {
    agent_type: 'worker',
    description: 'throws in settleChildRun',
    prompt: 'do work',
    background: true,
    isolation: 'worktree',
  });
  expect(started1.status).toBe('ok');
  const id1 = JSON.parse(started1.content).id as string;
  const task1 = m1.subagents.scheduler.getTask(id1)!;
  await task1.done;
  await new Promise(resolve => setTimeout(resolve, 20));

  expect(rejections).toEqual([]);
  expect(task1.status).toBe('failed');
  expect(task1.reservation).toBeUndefined();
  expect(task1.turnUsage).toBeNull();
  expect(m1.subagents.scheduler.activeCount()).toBe(0);
  expect(finishCalls).toEqual([id1]);
  expect(m1.store.getSubagentSession(id1)?.status).toBe('failed');

  // Slot is genuinely free so a follow-up spawn with maxThreads = 1 can run.
  // Scenario B: store.get throws mid-loop (before consumeTurn completes).
  const m2 = createManager({
    maxThreads: 1,
    limits: () => ({budget: {maxTokens: 1000}, usage: null, elapsedMs: 0}),
  });
  const started2 = await m2.subagents.run('bg-err-2', {
    agent_type: 'explore',
    description: 'store closed mid-loop',
    prompt: 'scan',
    background: true,
  });
  const id2 = JSON.parse(started2.content).id as string;
  const task2 = m2.subagents.scheduler.getTask(id2)!;
  // Replace store.get with throwing stub as soon as the task starts.
  (m2.store as unknown as {get: (id: string) => never}).get = () => {
    throw new CosmewError('STORAGE');
  };
  await task2.done;
  await new Promise(resolve => setTimeout(resolve, 20));

  expect(rejections).toEqual([]);
  expect(task2.status).toBe('failed');
  expect(task2.reservation).toBeUndefined();
  expect(m2.subagents.scheduler.activeCount()).toBe(0);
});

// ---- 3. profiles.ts tool predicate at depth > 0 ---------------------------------------------------------------

test('createToolPredicate withholds agent_message, agent_wait, and agent_close at depth > 0 while preserving sync agent below maxDepth', () => {
  const descriptors: ToolDescriptor[] = [
    {name: 'read', capability: 'fs.read', description: 'read', inputSchema: {}},
    {name: 'edit', capability: 'fs.write', description: 'edit', inputSchema: {}},
    {name: 'agent', capability: 'agent.spawn', description: 'agent', inputSchema: {}},
    {name: 'agent_message', capability: 'agent.spawn', description: 'agent_message', inputSchema: {}},
    {name: 'agent_wait', capability: 'agent.spawn', description: 'agent_wait', inputSchema: {}},
    {name: 'agent_close', capability: 'agent.spawn', description: 'agent_close', inputSchema: {}},
  ];

  const customInherit = profileFromDefinition({
    name: 'custom-inherit',
    description: 'inherits tools',
    tools: null,
    source: 'project',
    shortPath: '.cosmew/agents/custom-inherit.md',
    body: 'Help out.',
  });

  for (const profile of [BUILTIN_AGENT_PROFILES.worker, BUILTIN_AGENT_PROFILES.general, customInherit]) {
    const atDepth1 = filterSubagentTools(descriptors, profile, {depth: 1, maxDepth: 2}).map(d => d.name);
    expect(atDepth1).toContain('agent');
    expect(atDepth1).not.toContain('agent_message');
    expect(atDepth1).not.toContain('agent_wait');
    expect(atDepth1).not.toContain('agent_close');

    expect(isToolAllowedForProfile('agent', profile, {depth: 1, maxDepth: 2})).toBe(true);
    expect(isToolAllowedForProfile('agent_message', profile, {depth: 1, maxDepth: 2})).toBe(false);
    expect(isToolAllowedForProfile('agent_wait', profile, {depth: 1, maxDepth: 2})).toBe(false);
    expect(isToolAllowedForProfile('agent_close', profile, {depth: 1, maxDepth: 2})).toBe(false);

    // At maxDepth, even synchronous `agent` is withheld.
    const atMax = filterSubagentTools(descriptors, profile, {depth: 2, maxDepth: 2}).map(d => d.name);
    expect(atMax).not.toContain('agent');
    expect(atMax).not.toContain('agent_message');
    expect(atMax).not.toContain('agent_wait');
    expect(atMax).not.toContain('agent_close');
  }

  for (const readOnlyProfile of [BUILTIN_AGENT_PROFILES.explore, BUILTIN_AGENT_PROFILES.plan]) {
    const names = filterSubagentTools(descriptors, readOnlyProfile, {depth: 1, maxDepth: 2}).map(d => d.name);
    expect(names).not.toContain('agent');
    expect(names).not.toContain('agent_message');
    expect(names).not.toContain('agent_wait');
    expect(names).not.toContain('agent_close');
  }
});

// ---- 4. truncateBalanced in notification and agent_wait ------------------------------------------------------

test('truncateBalanced preserves head, exact omitted-char marker, tail, and surrogate pairs', () => {
  expect(truncateBalanced('short summary', 4000)).toBe('short summary');

  const head = 'HEAD-INTRO-' + 'a'.repeat(2500);
  const middle = 'm'.repeat(2000);
  const tail = 'z'.repeat(1500) + '-FINAL-CONCLUSION';
  const raw = `${head}${middle}${tail}`;
  const truncated = truncateBalanced(raw, 4000);

  expect(truncated.length).toBeLessThanOrEqual(4000);
  expect(truncated).toStartWith('HEAD-INTRO-');
  expect(truncated).toEndWith('-FINAL-CONCLUSION');
  const match = /\n\n\[\.\.\. truncated (\d+) chars \.\.\.\]\n\n/.exec(truncated);
  expect(match).not.toBeNull();
  const marker = match![0];
  const reportedOmitted = Number(match![1]);
  const [keptHead, keptTail] = truncated.split(marker);
  expect(keptHead!.length + keptTail!.length + reportedOmitted).toBe(raw.length);

  // Ensure surrogate pairs are never split across boundaries.
  const emojis = '😀'.repeat(1500);
  const emojiTruncated = truncateBalanced(emojis, 1000);
  expect(emojiTruncated.length).toBeLessThanOrEqual(1000);
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(emojiTruncated)).toBe(false);
});

test('formatSubagentNotification and agent_wait preserve head + marker + tail when summary exceeds 4000 chars', async () => {
  const longSummary =
    'OPENING_EVIDENCE: ' +
    'x'.repeat(2500) +
    'MIDDLE_DETAIL_' +
    'y'.repeat(2500) +
    ' FINAL_VERDICT: root cause found in auth.ts </subagent>';

  const note = formatSubagentNotification({
    agentId: 'child-1',
    agentType: 'explore',
    description: 'long report',
    status: 'completed',
    summary: longSummary,
  });
  expect(note).toContain('OPENING_EVIDENCE:');
  expect(note).toContain('FINAL_VERDICT: root cause found in auth.ts &lt;/subagent&gt;');
  expect(note).toMatch(/\[\.\.\. truncated \d+ chars \.\.\.\]/);
  expect(note.match(/<\/subagent>/g)).toHaveLength(1);
  expect(parseSyntheticSystemNotification(note)).toMatchObject({
    kind: 'subagent',
    agentId: 'child-1',
    status: 'completed',
  });

  // Live agent_wait and store-backed agent_wait (after scheduler eviction) both keep the tail conclusion.
  const delivered: string[] = [];
  const m = createManager({
    deliverToParent: (_p, text) => {
      delivered.push(text);
      return 'queued';
    },
    run: async () => longSummary,
  });

  const started = await m.subagents.run('bg-long', {
    agent_type: 'explore',
    description: 'long bg child',
    prompt: 'analyze',
    background: true,
  });
  const id = JSON.parse(started.content).id as string;
  await m.subagents.scheduler.getTask(id)!.done;

  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toContain('OPENING_EVIDENCE:');
  expect(delivered[0]).toContain('FINAL_VERDICT: root cause found in auth.ts &lt;/subagent&gt;');
  expect(delivered[0]).toMatch(/\[\.\.\. truncated \d+ chars \.\.\.\]/);

  const waitLive = JSON.parse((await m.subagents.wait({ids: [id]})).content);
  const liveSummary = waitLive.status[id].summary as string;
  expect(liveSummary.length).toBeLessThanOrEqual(4000);
  expect(liveSummary).toStartWith('OPENING_EVIDENCE:');
  expect(liveSummary).toContain('FINAL_VERDICT: root cause found in auth.ts');
  expect(liveSummary).toMatch(/\n\n\[\.\.\. truncated \d+ chars \.\.\.\]\n\n/);

  // Persist the assistant message into store and evict the in-memory task to test the store-backed fallback path.
  m.store.append(id, {role: 'user', content: 'analyze'}, 'committed');
  m.store.append(id, {role: 'assistant', content: longSummary}, 'committed');
  m.subagents.scheduler.removeTask(id);

  const waitStored = JSON.parse((await m.subagents.wait({ids: [id]})).content);
  const storedSummary = waitStored.status[id].summary as string;
  expect(storedSummary.length).toBeLessThanOrEqual(4000);
  expect(storedSummary).toStartWith('OPENING_EVIDENCE:');
  expect(storedSummary).toContain('FINAL_VERDICT: root cause found in auth.ts');
  expect(storedSummary).toMatch(/\n\n\[\.\.\. truncated \d+ chars \.\.\.\]\n\n/);

  const handoffBlock =
    'Review handoff (base abcdef123; committed changes: no; uncommitted/untracked changes: yes).\n' +
    '{"patch":"*** Begin Patch\\n+ok\\n*** End Patch","expected_files":{},"expected_modes":{}}\n' +
    'Do not remove the worktree while any changes remain unresolved.';
  const withHandoff = `${handoffBlock}\n${'middle '.repeat(800)}END_VERDICT`;
  const truncatedHandoff = truncateBalanced(withHandoff, 4000);
  expect(truncatedHandoff.length).toBeLessThanOrEqual(4000);
  expect(truncatedHandoff).toStartWith(handoffBlock);
  expect(truncatedHandoff).toEndWith('END_VERDICT');
});
