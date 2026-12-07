import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  FutrynError,
  isSyntheticSystemNotification,
  parseSyntheticSystemNotification,
  syntheticNotificationSummary,
  type BackgroundTask,
  type HookInput,
  type HookPort,
  type ModelEvent,
  type ModelPort,
  type ModelRequest,
  type SkillsPort,
  type ToolCall,
  type ToolPort,
  type ToolResult,
} from '@cosmew/contracts';
import {Conversation} from '@cosmew/core';
import {openPrivateDatabase, SqliteConversations} from '@cosmew/persistence';
import {
  compactModelVisibleHistory,
  compactSubagentResultForModel,
  compactTaskNotificationForModel,
} from '../../packages/core/src/context/builder';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
});

const usage = {inputTokens: 40, outputTokens: 20, costUSD: null};
const selection = {accountId: crypto.randomUUID(), modelId: 'fixture'};

function createStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cosmew-synthetic-notif-'));
  const db = openPrivateDatabase(dir);
  cleanups.push(() => {
    db.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return {dir, db, store: new SqliteConversations(db)};
}

function buildTaskNotification(task: BackgroundTask, headline?: string): string {
  const summary =
    headline ??
    `Background command ${JSON.stringify(task.description)} ${task.status === 'done' ? 'completed' : task.status}${task.exitCode === undefined ? '' : ` (exit code ${task.exitCode})`}`;
  return `<task-notification>\n${summary}\nThis background command has already exited; do not call write_stdin on this session if the output below is sufficient.\n${JSON.stringify(task)}\n</task-notification>`;
}

function buildSubagentNotification(options: {
  id?: string;
  status?: string;
  type?: string;
  description?: string;
  error?: string;
  body?: string;
}): string {
  const id = options.id ?? 'agent-123';
  const status = options.status ?? 'completed';
  const type = options.type ?? 'explore';
  const description = options.description ?? 'Scan auth flow';
  const errorAttr = options.error !== undefined ? ` error="${options.error}"` : '';
  const body = options.body ?? 'Finished scanning files.';
  return `<subagent id="${id}" status="${status}" type="${type}" description="${description}"${errorAttr}>\n${body}\n</subagent>`;
}

function buildForegroundSubagentResult(options: {
  activityLines?: number;
  summary: string;
  agentId?: string;
  agentType?: string;
  description?: string;
}): string {
  const agentId = options.agentId ?? 'sub-001';
  const agentType = options.agentType ?? 'explore';
  const description = options.description ?? 'Inspect runtime';
  const toolCount = options.activityLines ?? 0;
  const header = `Subagent [${agentType}] "${description}" (agent_id: ${agentId}, tools: ${toolCount}, usage: 1500 tokens (1200 in / 300 out))`;
  const parts = [header];
  if (toolCount > 0) {
    const lines = ['Activity:'];
    for (let i = 0; i < toolCount; i++) {
      lines.push(`- read packages/core/src/module_${i}/long_component_name_${i}.ts [ok]`);
    }
    parts.push(lines.join('\n'));
  }
  parts.push(`Result:\n${options.summary}`);
  return parts.join('\n\n');
}

test('isSyntheticSystemNotification, parseSyntheticSystemNotification, and syntheticNotificationSummary handle valid and spoofed inputs', () => {
  const subagentOk = buildSubagentNotification({
    id: 'sa-1',
    status: 'completed',
    type: 'reviewer',
    description: 'Check &quot;auth&quot; &lt;v2&gt; &amp; tests',
    body: 'All checks passed.',
  });
  expect(isSyntheticSystemNotification(subagentOk)).toBe(true);
  const parsedOk = parseSyntheticSystemNotification(subagentOk);
  expect(parsedOk).toEqual({
    kind: 'subagent',
    agentId: 'sa-1',
    status: 'completed',
    agentType: 'reviewer',
    description: 'Check "auth" <v2> & tests',
    summary: 'Subagent reviewer "Check "auth" <v2> & tests" · completed',
    body: 'All checks passed.\n',
  });
  expect(syntheticNotificationSummary(subagentOk)).toBe('Subagent reviewer "Check "auth" <v2> & tests" · completed');

  const subagentErr = buildSubagentNotification({
    id: 'sa-2',
    status: 'failed',
    type: 'worker',
    description: 'Run migrations',
    error: 'TIMEOUT &amp; ABORT',
    body: 'Timed out after 60s.',
  });
  expect(isSyntheticSystemNotification(subagentErr)).toBe(true);
  expect(parseSyntheticSystemNotification(subagentErr)).toMatchObject({
    kind: 'subagent',
    errorCode: 'TIMEOUT & ABORT',
    summary: 'Subagent worker "Run migrations" · failed (TIMEOUT & ABORT)',
  });
  expect(syntheticNotificationSummary(subagentErr)).toBe('Subagent worker "Run migrations" · failed (TIMEOUT & ABORT)');

  const subagentNoDesc = buildSubagentNotification({
    id: 'sa-3',
    status: 'completed',
    type: 'explore',
    description: '',
    body: 'Done.',
  });
  expect(syntheticNotificationSummary(subagentNoDesc)).toBe('Subagent explore · completed');

  const taskNotif = buildTaskNotification({
    id: 'bg-1',
    kind: 'shell',
    description: 'bun test',
    status: 'done',
    startedAt: '2026-11-30T00:00:00.000Z',
    exitCode: 0,
    outputTail: '3 pass\n',
  });
  expect(isSyntheticSystemNotification(taskNotif)).toBe(true);
  expect(syntheticNotificationSummary(taskNotif)).toBe('Background command "bun test" completed (exit code 0)');

  // Normal user prompts and spoofed/unclosed tags must NOT match.
  const nonSynthetic = [
    '',
    'Please check <task-notification> handling',
    '<task-notification>inline without newline</task-notification>',
    '<task-notification>\nUnclosed headline\nstill running',
    'prefix\n<task-notification>\nHeadline\nbody\n</task-notification>',
    '<subagent id="a" status="completed" type="explore" description="x">\nUnclosed body',
    '<subagent id="a" status="completed" type="explore" description="x">missing newline</subagent>',
    'User text before <subagent id="a" status="completed" type="explore" description="x">\nbody\n</subagent>',
  ];
  for (const text of nonSynthetic) {
    expect(isSyntheticSystemNotification(text)).toBe(false);
    expect(syntheticNotificationSummary(text)).toBeUndefined();
  }
});

test('compactSubagentResultForModel and compactModelVisibleHistory strip Activity, bound >12k Result, and preserve plain errors', () => {
  const withActivity = buildForegroundSubagentResult({
    activityLines: 25,
    summary: 'Found 3 call sites in packages/core/src/agent/turn.ts.',
  });
  const compacted = compactSubagentResultForModel(withActivity);
  const rawBytes = Buffer.byteLength(withActivity);
  const compactedBytes = Buffer.byteLength(compacted);
  expect(compactedBytes).toBeLessThan(rawBytes - 1_200);
  expect(compacted).not.toContain('\nActivity:\n');
  expect(compacted).toContain('Subagent [explore] "Inspect runtime" (agent_id: sub-001');
  expect(compacted).toContain('\n\nResult:\nFound 3 call sites in packages/core/src/agent/turn.ts.');
  // Idempotent on repeated calls.
  expect(compactSubagentResultForModel(compacted)).toBe(compacted);

  // Without Activity and within 12k chars: unchanged.
  const noActivityShort = buildForegroundSubagentResult({
    activityLines: 0,
    summary: 'Short summary only.',
  });
  expect(compactSubagentResultForModel(noActivityShort)).toBe(noActivityShort);

  // Huge Result (>12_000 chars): head 9_500 + marker + tail 2_000.
  const head = 'H'.repeat(9_500);
  const middle = 'M'.repeat(8_000);
  const tail = 'T'.repeat(2_000);
  const huge = buildForegroundSubagentResult({
    activityLines: 10,
    summary: head + middle + tail,
  });
  const compactedHuge = compactSubagentResultForModel(huge);
  const resultPrefix = '\n\nResult:\n';
  const resultStart = compactedHuge.indexOf(resultPrefix);
  expect(resultStart).toBeGreaterThan(0);
  const compactedResultBody = compactedHuge.slice(resultStart + resultPrefix.length);
  expect(compactedResultBody).toBe(`${head}\n\n[... subagent result truncated for model context ...]\n\n${tail}`);
  expect(compactedResultBody.length).toBeLessThanOrEqual(12_000);
  expect(compactSubagentResultForModel(compactedHuge)).toBe(compactedHuge);

  // Plain-text errors remain verbatim.
  const plainError = '[error: TIMEOUT] Subagent timed out before returning a result.';
  expect(compactSubagentResultForModel(plainError)).toBe(plainError);
  const malformedHeader = 'Subagent [explore] missing rest of header';
  expect(compactSubagentResultForModel(malformedHeader)).toBe(malformedHeader);

  // compactModelVisibleHistory handles toolName === 'agent' and Subagent [ prefix without mutating inputs.
  const messages = [
    {role: 'user' as const, content: 'Inspect the codebase'},
    {role: 'tool' as const, toolCallId: 'a1', toolName: 'agent', content: withActivity},
    {role: 'tool' as const, toolCallId: 'a2', toolName: 'agent_wait', content: withActivity},
    {role: 'tool' as const, toolCallId: 'r1', toolName: 'read', content: 'export const x = 1;'},
  ];
  const history = compactModelVisibleHistory(messages);
  expect(history[1]!.content).toBe(compacted);
  expect(history[2]!.content).toBe(compacted);
  expect(history[3]!.content).toBe('export const x = 1;');
  expect(messages[1]!.content).toBe(withActivity);
});

test('a legacy long command is synthetic when a session resumes with verification enabled', async () => {
  const {store} = createStore();
  const description = 'bun test ' + 'packages/a-long-path.test.ts '.repeat(16) + 'tests/final.test.ts';
  const notification = buildTaskNotification({
    id: 'legacy-shell',
    kind: 'shell',
    description,
    status: 'done',
    startedAt: '2026-11-30T00:00:00.000Z',
    exitCode: 0,
    outputTail: 'pass',
  });
  const id = store.create(selection);
  const userRequirement = 'Run `bun test tests/reference.test.ts`.';
  store.append(id, {role: 'user', content: userRequirement}, 'committed');
  store.append(id, {role: 'user', content: notification}, 'committed');
  let seen: ModelRequest | undefined;
  const model: ModelPort = {
    generate: async () => {
      throw new Error('stream only');
    },
    async *stream(request) {
      seen = request;
      yield {type: 'textDelta', text: 'Acknowledged.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };
  const conv = new Conversation(selection, model, store, {id, messages: []}, undefined, undefined, undefined, {
    verification: () => ({mode: 'strict', maxCorrectionRounds: 0}),
  });
  for await (const _ of conv.send(notification)) void _;

  const summary = notification.split('\n')[1]!;
  expect(summary.length).toBeGreaterThan(400);
  expect(isSyntheticSystemNotification(notification)).toBe(true);
  expect(parseSyntheticSystemNotification(notification)?.summary).toBe(summary.slice(0, 239) + '…');
  expect(seen?.messages.at(-1)?.content).toContain(JSON.stringify(description));
  expect(store.recover(id).task).toBeUndefined();
  const verdict = conv.verification();
  expect(verdict?.criteria.map(criterion => criterion.text)).toEqual([userRequirement]);
});

test('compactTaskNotificationForModel unpacks 8 KB JSON outputTail to <=4 KB without double-escaping and reduces size by >50%', () => {
  // Build ~8 KB outputTail full of newlines and quotes so JSON.stringify inflates it via escaping.
  const line = 'PASS "tests/unit/case.test.ts" => {"ok":true,"note":"line\\ncheck"}\n';
  const outputTail = line.repeat(Math.ceil(8_192 / line.length)).slice(-8_192);
  expect(outputTail.length).toBe(8_192);

  const task: BackgroundTask = {
    id: 'shell-42',
    kind: 'shell',
    description: 'bun test packages/core',
    status: 'done',
    startedAt: '2026-11-30T04:00:00.000Z',
    exitCode: 0,
    outputTail,
  };
  const raw = buildTaskNotification(task);
  const compacted = compactTaskNotificationForModel(raw);

  const rawBytes = Buffer.byteLength(raw);
  const compactedBytes = Buffer.byteLength(compacted);
  expect(compactedBytes).toBeLessThan(rawBytes * 0.5);

  expect(compacted).toStartWith(
    '<task-notification>\nBackground command "bun test packages/core" completed (exit code 0)\nThis background command has already exited; do not call write_stdin on this session if the output below is sufficient.\ntask_id: shell-42 · status: done · exit_code: 0\noutput_tail:\n[... truncated ...]\n',
  );
  expect(compacted).toEndWith('\n</task-notification>');

  const tailMarker = '\noutput_tail:\n[... truncated ...]\n';
  const tailStart = compacted.indexOf(tailMarker) + tailMarker.length;
  const tailEnd = compacted.lastIndexOf('\n</task-notification>');
  const extractedTail = compacted.slice(tailStart, tailEnd);
  expect(extractedTail).toBe(outputTail.slice(-4_000));
  expect(extractedTail.length).toBe(4_000);
  // Output tail is plain text, not double-escaped JSON.
  expect(extractedTail).toContain('PASS "tests/unit/case.test.ts"');
  expect(parseSyntheticSystemNotification(compacted)?.kind).toBe('task-notification');
  // Idempotent on repeated calls.
  expect(compactTaskNotificationForModel(compacted)).toBe(compacted);

  // Short outputTail ending with a JSON line still remains idempotent after compaction.
  const jsonTailTask: BackgroundTask = {
    id: 'shell-43',
    kind: 'shell',
    description: 'echo json',
    status: 'failed',
    startedAt: '2026-11-30T04:00:00.000Z',
    outputTail: 'booting\n{"id":"inner","status":"done","outputTail":"nested"}',
  };
  const compactedJsonTail = compactTaskNotificationForModel(buildTaskNotification(jsonTailTask));
  expect(compactedJsonTail).toContain('task_id: shell-43 · status: failed\noutput_tail:\nbooting\n');
  expect(compactedJsonTail).not.toContain('exit_code:');
  expect(compactedJsonTail).not.toContain('[... truncated ...]');
  expect(compactTaskNotificationForModel(compactedJsonTail)).toBe(compactedJsonTail);

  // Empty outputTail omits output_tail block.
  const emptyTailTask: BackgroundTask = {
    id: 'shell-44',
    kind: 'shell',
    description: 'true',
    status: 'done',
    startedAt: '2026-11-30T04:00:00.000Z',
    exitCode: 0,
    outputTail: '',
  };
  const compactedEmpty = compactTaskNotificationForModel(buildTaskNotification(emptyTailTask));
  expect(compactedEmpty).toContain('task_id: shell-44 · status: done · exit_code: 0\n</task-notification>');
  expect(compactedEmpty).not.toContain('output_tail:');

  // Malformed JSON or non-task notification stays verbatim.
  const nonJson = '<task-notification>\nBackground command done\nPlain text without json\n</task-notification>';
  expect(compactTaskNotificationForModel(nonJson)).toBe(nonJson);
  const badJson = '<task-notification>\nBackground command done\n{"broken":\n</task-notification>';
  expect(compactTaskNotificationForModel(badJson)).toBe(badJson);
  const unrelatedJson = '<task-notification>\nHeadline\n{"foo":"bar"}\n</task-notification>';
  expect(compactTaskNotificationForModel(unrelatedJson)).toBe(unrelatedJson);

  // compactModelVisibleHistory compacts user <task-notification> without mutating input.
  const messages = [{role: 'user' as const, content: raw}];
  const compactedHistory = compactModelVisibleHistory(messages);
  expect(compactedHistory[0]!.content).toBe(compacted);
  expect(messages[0]!.content).toBe(raw);
});

test('SqliteConversations.retractQueuedInput skips synthetic notifications by default while moveQueuedInputToInbox preserves them', () => {
  const {store} = createStore();
  const id = store.create(selection);

  const taskNotif = buildTaskNotification({
    id: 'bg-9',
    kind: 'shell',
    description: 'bun run lint',
    status: 'done',
    startedAt: '2026-11-30T04:00:00.000Z',
    exitCode: 0,
    outputTail: 'clean',
  });
  const subagentNotif = buildSubagentNotification({
    id: 'sa-9',
    status: 'completed',
    type: 'explore',
    description: 'Check persistence',
    body: 'All good.',
  });

  store.enqueueNextTurn(id, taskNotif);
  store.enqueueNextTurn(id, 'user queued follow-up');
  store.enqueueNextTurn(id, subagentNotif);

  // Default user retraction removes only the user prompt and leaves synthetic notifications intact.
  const retracted = store.retractQueuedInput(id);
  expect(retracted.map(item => item.content)).toEqual(['user queued follow-up']);
  expect(store.listNextTurn(id).map(item => item.content)).toEqual([taskNotif, subagentNotif]);

  // A sole user shell command alongside synthetic notifications is still treated as alone for shellOnlyWhenAlone.
  store.enqueueNextTurn(id, '!git status');
  const retractedShell = store.retractQueuedInput(id, [], {includeShell: true, shellOnlyWhenAlone: true});
  expect(retractedShell.map(item => item.content)).toEqual(['!git status']);
  expect(store.listNextTurn(id).map(item => item.content)).toEqual([taskNotif, subagentNotif]);

  // Explicit includeSynthetic: true retracts them too.
  const retractedAll = store.retractQueuedInput(id, [], {includeSynthetic: true});
  expect(retractedAll.map(item => item.content)).toEqual([taskNotif, subagentNotif]);
  expect(store.listNextTurn(id)).toEqual([]);

  // Active turn steering: default retractQueuedInput leaves synthetic steering alone, while
  // moveQueuedInputToInbox transfers both user steering and synthetic notifications to next_turn_input.
  const turnId = crypto.randomUUID();
  store.beginExecution(
    id,
    {role: 'user', content: 'start turn'},
    {
      requestId: turnId,
      accountId: selection.accountId,
      modelId: selection.modelId,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      outcome: 'pending',
      usage: null,
      context: null,
    },
  );
  const steerSyntheticId = crypto.randomUUID();
  const steerUserId = crypto.randomUUID();
  store.recordExecution(id, turnId, {
    type: 'user.steered',
    steerId: steerSyntheticId,
    message: {role: 'user', content: subagentNotif},
  });
  store.recordExecution(id, turnId, {
    type: 'user.steered',
    steerId: steerUserId,
    message: {role: 'user', content: 'please also update docs'},
  });

  const live = [
    {steerId: steerSyntheticId, content: subagentNotif},
    {steerId: steerUserId, content: 'please also update docs'},
  ];

  // User retraction only removes user steering; synthetic steering stays untouched.
  const retractedSteering = store.retractQueuedInput(id, live);
  expect(retractedSteering.map(item => item.steerId)).toEqual([steerUserId]);

  // moveQueuedInputToInbox preserves the remaining synthetic steering by transferring it to next_turn_input.
  store.moveQueuedInputToInbox(id, [{steerId: steerSyntheticId, content: subagentNotif}]);
  expect(store.listNextTurn(id).map(item => item.content)).toEqual([subagentNotif]);
});

test('Conversation send() and steer() do not overwrite latestRequest, load skills, or run UserPromptSubmit for synthetic notifications', async () => {
  const {store} = createStore();
  const seenRequests: ModelRequest[] = [];
  const loadedSkillPrompts: string[] = [];
  const hookEvents: HookInput[] = [];

  const skills: SkillsPort = {
    instructions: () => '',
    loadPrompt: async prompt => {
      loadedSkillPrompts.push(prompt);
      return [];
    },
  };
  const hooks: HookPort = {
    snapshot: () => ({supported: true, enabled: true, hooks: []}),
    run: async input => {
      hookEvents.push(input);
      return {action: 'continue', events: []};
    },
  };

  let conv!: Conversation;
  let turnIndex = 0;
  let turn1Round = 0;
  const steeredSynthetic = buildSubagentNotification({
    id: 'sa-steer-1',
    status: 'completed',
    type: 'explore',
    description: 'Background audit',
    body: 'Mentions /deploy and $secret-skill in summary.',
  });

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(request): AsyncGenerator<ModelEvent> {
      seenRequests.push(structuredClone(request));
      if (turnIndex === 0) {
        if (turn1Round++ === 0) {
          // Deliver a synthetic notification via steer() while turn 1 is active.
          const outcome = conv.steer(steeredSynthetic, undefined, {preempt: false});
          expect(outcome.accepted).toBe(true);
          yield {type: 'toolCallComplete', call: {id: 'r1', name: 'read', input: {path: 'README.md'}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage};
          return;
        }
        yield {type: 'textDelta', text: 'Handled feature request and subagent notice.'};
        yield {type: 'completed', finishReason: 'stop', usage};
        return;
      }
      yield {type: 'textDelta', text: 'Acknowledged synthetic notification.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const tools: ToolPort = {
    descriptors: () => [{name: 'read', description: 'Read file', capability: 'fs.read', inputSchema: {type: 'object'}}],
    invoke: async (call: ToolCall): Promise<ToolResult> => ({
      callId: call.id,
      name: call.name,
      status: 'ok',
      content: '# README',
    }),
  };

  conv = new Conversation(selection, model, store, undefined, tools, undefined, undefined, {skills, hooks});

  // Turn 1: real user prompt + synthetic notification delivered via steer() mid-turn.
  const steeredEvents: string[] = [];
  for await (const ev of conv.send('Refactor auth module')) {
    if (ev.type === 'steered') steeredEvents.push(ev.content);
  }
  expect(steeredEvents).toEqual([steeredSynthetic]);
  expect(store.recover(conv.id).task?.latestRequest).toBe('Refactor auth module');
  expect(loadedSkillPrompts).toEqual(['Refactor auth module']);
  expect(hookEvents.map(e => e.event)).toEqual([
    'SessionStart',
    'UserPromptSubmit',
    'PreModelRequest',
    'PostToolBatch',
    'PostModelRequest',
    'PreModelRequest',
    'PostModelRequest',
    'Stop',
  ]);

  // Turn 2: synthetic <subagent> delivered via send() with /skill and $skill text inside body.
  turnIndex = 1;
  const sentSubagent = buildSubagentNotification({
    id: 'sa-send-2',
    status: 'completed',
    type: 'worker',
    description: 'Audit logs',
    body: 'See /release and $my-skill for follow-up.',
  });
  for await (const _ of conv.send(sentSubagent)) {
    /* drain */
  }
  expect(store.recover(conv.id).task?.latestRequest).toBe('Refactor auth module');
  expect(loadedSkillPrompts).toEqual(['Refactor auth module']);
  expect(hookEvents.map(e => e.event)).toEqual([
    'SessionStart',
    'UserPromptSubmit',
    'PreModelRequest',
    'PostToolBatch',
    'PostModelRequest',
    'PreModelRequest',
    'PostModelRequest',
    'Stop',
    'PreModelRequest',
    'PostModelRequest',
    'Stop',
  ]);

  // Turn 3: synthetic <task-notification> with 8 KB JSON payload delivered via send().
  // Model receives compacted text while SQLite retains verbatim JSON payload.
  turnIndex = 2;
  const bigTail = 'line "output" ok\n'.repeat(500).slice(-8_192);
  const sentTask = buildTaskNotification({
    id: 'bg-send-3',
    kind: 'shell',
    description: 'bun test',
    status: 'done',
    startedAt: '2026-11-30T04:00:00.000Z',
    exitCode: 0,
    outputTail: bigTail,
  });
  for await (const _ of conv.send(sentTask)) {
    /* drain */
  }

  expect(store.recover(conv.id).task?.latestRequest).toBe('Refactor auth module');
  expect(loadedSkillPrompts).toEqual(['Refactor auth module']);
  expect(hookEvents.filter(e => e.event === 'UserPromptSubmit')).toHaveLength(1);

  const turn3Req = seenRequests.at(-1)!;
  const modelTaskMsg = turn3Req.messages.at(-1)!;
  expect(modelTaskMsg.role).toBe('user');
  expect(modelTaskMsg.content).toContain('task_id: bg-send-3 · status: done · exit_code: 0');
  expect(Buffer.byteLength(modelTaskMsg.content)).toBeLessThan(Buffer.byteLength(sentTask) * 0.5);

  const storedTaskMsg = store.recover(conv.id).messages.find(m => m.role === 'user' && m.content === sentTask);
  expect(storedTaskMsg?.content).toBe(sentTask);
});

test('Conversation handles a synthetic notification as the very first turn without an existing task checkpoint', async () => {
  const {store} = createStore();
  const loadedSkillPrompts: string[] = [];
  const hookEvents: HookInput[] = [];

  const model: ModelPort = {
    generate: async () => {
      throw new FutrynError('UNSUPPORTED');
    },
    async *stream(): AsyncGenerator<ModelEvent> {
      yield {type: 'textDelta', text: 'Noted.'};
      yield {type: 'completed', finishReason: 'stop', usage};
    },
  };

  const conv = new Conversation(selection, model, store, undefined, undefined, undefined, undefined, {
    skills: {
      instructions: () => '',
      loadPrompt: async prompt => {
        loadedSkillPrompts.push(prompt);
        return [];
      },
    },
    hooks: {
      snapshot: () => ({supported: true, enabled: true, hooks: []}),
      run: async input => {
        hookEvents.push(input);
        return {action: 'continue', events: []};
      },
    },
  });

  const notif = buildTaskNotification({
    id: 'bg-first',
    kind: 'shell',
    description: 'init',
    status: 'done',
    startedAt: '2026-11-30T04:00:00.000Z',
    exitCode: 0,
    outputTail: 'ready',
  });
  for await (const _ of conv.send(notif)) {
    /* drain */
  }

  expect(store.recover(conv.id).task).toBeUndefined();
  expect(loadedSkillPrompts).toEqual([]);
  expect(hookEvents.map(e => e.event)).toEqual(['SessionStart', 'PreModelRequest', 'PostModelRequest', 'Stop']);
});
