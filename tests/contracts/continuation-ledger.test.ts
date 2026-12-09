import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ConversationEvent, ExecutionEventData, Message, RecoveredConversation} from '@cosmew/contracts';
import {
  deriveContinuationLedger,
  ledgerFrame,
  missingLedgerItems,
} from '../../packages/core/src/context/continuation-ledger';
import {makeHarness} from '../fixtures/context-integrity';

const at = '2026-12-01T00:00:00.000Z';
const turnId = crypto.randomUUID();
const accepted: Message = {role: 'user', content: 'Preserve the original data.\nKeep all 25 columns.'};
const steer: Message = {role: 'user', content: 'Also retain the SQLite views.'};
const steerId = crypto.randomUUID();
const diagnostics = [
  'setup starting',
  ...Array<string>(32).fill('passing setup line'),
  'opening totals',
  'FAIL expected total to round up',
  'actual total was 12.34',
  ...Array<string>(32).fill('cleanup step'),
  'finished cleanup',
].join('\n');

function execution(data: ExecutionEventData[], messages = [accepted, steer]): RecoveredConversation {
  const events = data.map((data, index): ConversationEvent => ({seq: index + 1, turnId, at, data}));
  return {messages, turns: [{id: turnId, userRevision: 1, state: 'completed', events}]};
}

function run(id: string, command: string, exitCode: number, outputId?: string): ExecutionEventData[] {
  return [
    {type: 'tool.call', call: {id, name: 'exec_command', input: {cmd: command}}},
    {
      type: 'tool.result',
      result: {
        callId: id,
        name: 'exec_command',
        status: 'ok',
        exitCode,
        content: `Exit code: ${exitCode}\nOutput:\n${diagnostics}`,
        ...(outputId ? {evidenceOutputId: outputId} : {}),
      },
    },
  ];
}

const trackedWrite: ExecutionEventData[] = [
  {type: 'tool.call', call: {id: 'write', name: 'write', input: {path: 'cart.ts'}}},
  {type: 'tool.result', result: {callId: 'write', name: 'write', status: 'ok', content: '{}'}},
];

test('derives accepted, delivered and awaiting confirmation with exact text and event identities', () => {
  const events: ExecutionEventData[] = [
    {type: 'user.accepted', message: accepted},
    {type: 'user.steered', steerId, message: steer},
  ];
  const pending = deriveContinuationLedger(execution(events, [accepted]));
  expect(pending.requirements).toMatchObject([
    {id: 'user:1', seq: 1, source: 'user.accepted', status: 'active', text: accepted.content},
    {id: 'user:2', seq: 2, source: 'user.steered', status: 'needs-confirmation', text: steer.content},
  ]);
  const delivered = deriveContinuationLedger(execution(events));
  expect(delivered.requirements[1]).toMatchObject({status: 'active', digest: pending.requirements[1]!.digest});
});

test('tracked writes stale old checks, and only a subsequent success of the same command resolves failure', () => {
  const earlier = [...run('failed', 'bun test cart', 1), ...trackedWrite, ...run('other', 'bun run lint', 0)];
  const stale = deriveContinuationLedger(execution(earlier, []));
  expect(stale.checks).toMatchObject([
    {callId: 'failed', status: 'failed', exitCode: 1, stale: true, resolved: false},
    {callId: 'other', status: 'passed', exitCode: 0, stale: false},
  ]);
  const resolved = deriveContinuationLedger(execution([...earlier, ...run('retry', 'bun test cart', 0)], []));
  expect(resolved.checks[0]).toMatchObject({resolved: true, resolvedBy: resolved.checks[2]!.id});
});

test('final integrity restores a missing requirement and failure around the first error', () => {
  const recovery = execution(
    [{type: 'user.accepted', message: accepted}, ...run('failed', 'bun test cart', 1)],
    [accepted],
  );
  const ledger = deriveContinuationLedger(recovery);
  const initial = missingLedgerItems([], ledger, [], 8_000);
  expect(initial.counts).toEqual({required: 2, present: 0, restored: 0, missing: 2});
  const frame = ledgerFrame(initial.items)!;
  expect(frame.message.content).toContain(accepted.content);
  expect(frame.message.content).toContain('Exit code: 1');
  expect(frame.message.content).toContain('opening totals\nFAIL expected total to round up\nactual total was 12.34');
  expect(frame.message.content).toContain('finished cleanup');
  expect(missingLedgerItems([frame.message], ledger, [frame], 8_000).counts.missing).toBe(0);
});

test('oversized diagnostic detail becomes an archive reference while check identity and exit code remain', () => {
  const outputId = crypto.randomUUID();
  const ledger = deriveContinuationLedger(execution(run('failed', 'bun test cart', 1, outputId), []));
  const {items} = missingLedgerItems([], ledger, [], 200);
  const frame = ledgerFrame(items)!;
  expect(frame.message.content).toContain(`[tool_output output_id=${outputId}`);
  expect(frame.message.content).toContain('Command: bun test cart\nExit code: 1');
  expect(frame.message.content).not.toContain('opening totals');
});

test('long multi-line commands render bounded while exact matching still resolves the failure', () => {
  const long = `node -e '\n${'console.log("padding line of a very long inline script");\n'.repeat(40)}process.exit(1)'`;
  const earlier = [...run('failed', long, 1), ...trackedWrite];
  const ledger = deriveContinuationLedger(execution([...earlier, ...run('retry', long, 0)], []));
  expect(ledger.checks[0]).toMatchObject({command: long, resolved: true});
  const failing = deriveContinuationLedger(execution(earlier, []));
  expect(failing.checks[0]!.command).toBe(long);
  const frame = ledgerFrame(missingLedgerItems([], failing, [], 8_000).items)!;
  const content = frame.message.content;
  expect(content).toContain(`Command: ${long.split('\n')[0]}… (+41 lines, ${long.length} chars)`);
  expect(content).not.toContain('padding line');
  expect(content).not.toContain('process.exit(1)');
  expect(content.length).toBeLessThan(2_000);
  expect(ledgerFrame(missingLedgerItems([], failing, [], 8_000).items)!.message.content).toBe(content);
  const single = deriveContinuationLedger(execution(run('one', `echo ${'x'.repeat(500)}`, 1), []));
  const rendered = ledgerFrame(missingLedgerItems([], single, [], 8_000).items)!.message.content;
  expect(rendered).toContain(`Command: echo ${'x'.repeat(195)}… (505 chars)`);
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function harness(options: Parameters<typeof makeHarness>[1] = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-ledger-'));
  const fixture = makeHarness(root, options);
  cleanups.push(() => {
    fixture.close();
    rmSync(root, {force: true, recursive: true});
  });
  return fixture;
}

const bulk = {text: 'Background notes for the investigation. '.repeat(60)};
const command = {id: 'cart-test', name: 'exec_command', input: {cmd: 'bun test tests/cart.test.ts'}};
const wire = (messages: readonly {content: string | null}[]) => messages.map(message => message.content).join('\n');

test('explicit host supersession persists and removes the old requirement from requests', async () => {
  const h = harness();
  await h.send('Export as CSV.', [bulk]);
  await h.send('Use newline-delimited JSON for the export.', [bulk]);
  await h.compact('model');
  const requirements = deriveContinuationLedger(h.recovery()).requirements;
  expect(() => h.supersedeRequirement(requirements[1]!.id, requirements[0]!.id)).toThrow(
    expect.objectContaining({code: 'INVALID_INPUT'}),
  );
  h.supersedeRequirement(requirements[0]!.id, requirements[1]!.id);
  h.reopen();
  const {requests} = await h.send('Continue with the export.');
  expect(wire(requests[0]!.messages)).not.toContain('Export as CSV.');
  expect(wire(requests[0]!.messages)).toContain('Use newline-delimited JSON for the export.');
  expect(deriveContinuationLedger(h.recovery()).requirements[0]!.status).toBe('superseded');
});

test('legacy v1 snapshot restores a failed check and untruncated requirements after reopen', async () => {
  const h = harness({tools: 'exec_command', summary: 'All tests pass.'});
  await h.send(accepted.content, [command, bulk]);
  await h.compact('model');
  h.reopen({legacySnapshot: true});
  expect(h.recovery().compaction).toMatchObject({version: 1});
  expect(h.recovery().compaction?.ledger).toBeUndefined();
  const {requests} = await h.send('Continue.');
  const text = wire(requests[0]!.messages);
  expect(text).toContain(accepted.content);
  expect(text).toContain('Exit code: 1');
  expect(text.split('\n')).not.toContain('All tests pass.');
});

test('oversized active requirements refuse before the main wire request', async () => {
  const h = harness();
  await h.send(accepted.content + '\n' + 'Exact required constraint. '.repeat(180), [bulk]);
  await h.compact('model');
  h.contextWindowTokens = 1_000;
  expect((await h.send('Continue.', undefined, true)).requests).toHaveLength(0);
  expect(
    h
      .recovery()
      .turns.at(-1)
      ?.events.map(event => event.data.type),
  ).toContain('context.integrity');
  expect(
    h
      .recovery()
      .turns.at(-1)
      ?.events.map(event => event.data.type),
  ).not.toContain('model.requested');
});

test('rewind fork retains only prefix requirements, typed check evidence, and in-prefix supersession', async () => {
  const h = harness({tools: 'exec_command'});
  await h.send('Keep the legacy CSV export.', [command, bulk]);
  await h.send('Replace CSV with JSON.', [bulk]);
  const prefix = h.recovery().messages.length;
  const [first, second] = deriveContinuationLedger(h.recovery()).requirements;
  h.supersedeRequirement(first!.id, second!.id);
  await h.send('This suffix must not reach the fork.', [{...command, id: 'suffix-check'}, bulk]);
  h.forkPrefix(prefix);
  const ledger = deriveContinuationLedger(h.recovery());
  expect(ledger.requirements.map(entry => entry.status)).toEqual(['superseded', 'active']);
  expect(ledger.checks).toMatchObject([{callId: 'cart-test', exitCode: 1, status: 'failed'}]);
  const text = wire((await h.send('Continue from the checkpoint.')).requests[0]!.messages);
  expect(text).toContain('Replace CSV with JSON.');
  expect(text).not.toContain('This suffix must not reach the fork.');
  expect(text).not.toContain('Keep the legacy CSV export.');
});

test('serialized request messages from two consecutive rounds share a byte-identical checkpoint prefix', async () => {
  const h = harness({tools: 'read'});
  writeFileSync(join(h.workspace, 'notes.txt'), 'Work in progress');
  await h.send(accepted.content, [bulk]);
  await h.compact('model');
  const {requests} = await h.send('Read the current notes.', [
    {id: 'read-1', name: 'read', input: {path: 'notes.txt'}},
    {id: 'read-2', name: 'read', input: {path: 'notes.txt'}},
    {text: 'Done.'},
  ]);
  const [firstRound, secondRound] = requests.slice(1);
  expect(wire(firstRound!.messages)).toContain('[Cosmew continuation ledger');
  expect(secondRound!.tools).toEqual(firstRound!.tools);
  expect(JSON.stringify(secondRound!.messages.slice(0, firstRound!.messages.length))).toBe(
    JSON.stringify(firstRound!.messages),
  );
});

test('a reference produced for a typed check pages through ToolDispatcher and rechecks authorization', async () => {
  const h = harness({tools: 'exec_command', archive: true, commandOutput: 'FAIL ' + 'exact detail '.repeat(900)});
  await h.send('Run the targeted cart tests.', [command, bulk]);
  const ledger = deriveContinuationLedger(h.recovery());
  const check = ledger.checks[0]!;
  expect(check.outputId).toBeDefined();
  const {items} = missingLedgerItems([], ledger, [], 4_000);
  const frame = ledgerFrame(items)!;
  expect(frame.message.content).toContain(`[tool_output output_id=${check.outputId}`);
  expect(frame.message.content).not.toContain('exact detail');
  expect((await h.pageOutput(check.outputId!)).content).toContain('exact detail');
  h.setPermissionContext('new-rules');
  expect((await h.pageOutput(check.outputId!)).status).not.toBe('ok');
});

test('a supersession whose replacement is outside the rewind prefix does not affect the fork', async () => {
  const h = harness();
  await h.send('Use CSV for this export.', [bulk]);
  const prefix = h.recovery().messages.length;
  await h.send('Change the export to JSON.', [bulk]);
  const [first, second] = deriveContinuationLedger(h.recovery()).requirements;
  h.supersedeRequirement(first!.id, second!.id);
  h.forkPrefix(prefix);
  expect(deriveContinuationLedger(h.recovery()).requirements).toMatchObject([
    {text: 'Use CSV for this export.', status: 'active'},
  ]);
  expect(wire((await h.send('Continue from the checkpoint.')).requests[0]!.messages)).toContain(
    'Use CSV for this export.',
  );
});

test('missingLedgerItems handles duplicate toolCallIds, out-of-order calls, resolved checks, and superseded requirements identically to O(N*M)', () => {
  const events: ExecutionEventData[] = [
    {type: 'user.accepted', message: accepted},
    {type: 'user.steered', steerId: 's-1', message: steer},
    {type: 'user.steered', steerId: 's-2', message: {role: 'user', content: steer.content}},
    {type: 'requirement.superseded', id: 'user:1', byId: 'user:2'},
    ...run('c-visible', 'bun test a', 1),
    ...run('c-dup', 'bun test b', 1),
    ...run('c-after', 'bun test c', 1),
    ...run('c-shadowed', 'bun test d', 1),
    ...run('c-post-call', 'bun test e', 1),
    ...run('c-resolved', 'bun test f', 1),
    ...run('c-resolved', 'bun test f', 0),
  ];
  const recovery = execution(events, [accepted, steer, {role: 'user', content: steer.content}]);
  const ledger = deriveContinuationLedger(recovery);

  const visibleResult = (cmd: string): Message => ({
    role: 'tool',
    toolCallId: cmd,
    toolName: 'exec_command',
    content: `Exit code: 1\nOutput:\n${diagnostics}`,
  });

  const history: Message[] = [
    // Only 1 occurrence of steer text + 1 synthetic notification (must not satisfy the 2nd identical requirement).
    steer,
    {role: 'user', content: '<task-notification>\nBackground command "done"\n</task-notification>'},
    // c-visible: valid call strictly before result.
    {role: 'assistant', content: '', toolCalls: [{id: 'c-visible', name: 'exec_command', input: {cmd: 'bun test a'}}]},
    visibleResult('c-visible'),
    // c-dup: duplicate toolCallId -> must NOT be considered visible.
    {role: 'assistant', content: '', toolCalls: [{id: 'c-dup', name: 'exec_command', input: {cmd: 'bun test b'}}]},
    visibleResult('c-dup'),
    visibleResult('c-dup'),
    // c-after: call appears AFTER result -> must NOT be considered visible.
    visibleResult('c-after'),
    {role: 'assistant', content: '', toolCalls: [{id: 'c-after', name: 'exec_command', input: {cmd: 'bun test c'}}]},
    // c-shadowed: nearest call before result is a mismatched command -> must NOT fall back to older call.
    {role: 'assistant', content: '', toolCalls: [{id: 'c-shadowed', name: 'exec_command', input: {cmd: 'bun test d'}}]},
    {
      role: 'assistant',
      content: '',
      toolCalls: [{id: 'c-shadowed', name: 'exec_command', input: {cmd: 'bun test wrong'}}],
    },
    visibleResult('c-shadowed'),
    // c-post-call: valid call before result, plus an unrelated call with same id after result -> remains visible.
    {
      role: 'assistant',
      content: '',
      toolCalls: [{id: 'c-post-call', name: 'exec_command', input: {cmd: 'bun test e'}}],
    },
    visibleResult('c-post-call'),
    {role: 'assistant', content: '', toolCalls: [{id: 'c-post-call', name: 'read', input: {path: 'x'}}]},
  ];

  // Include a historical frame carrying the unresolved version of `c-resolved` so resolved follow-up is also checked.
  const unresolvedVersion = ledgerFrame([
    {
      id: `${ledger.checks[5]!.id}:failed`,
      text: 'historical unresolved',
      check: {...ledger.checks[5]!, resolved: false, resolvedBy: undefined},
    },
  ])!;
  history.push(unresolvedVersion.message);

  const res = missingLedgerItems(history, ledger, [unresolvedVersion], 8_000);
  // Active requirements: two copies of `steer` (`user:1` was superseded); 1 is in history -> 1 missing.
  expect(res.items.filter(item => item.requirement).map(item => item.requirement!.text)).toEqual([steer.content]);
  // Checks visible: c-visible, c-post-call. Checks missing: c-dup, c-after, c-shadowed, and resolved c-resolved (seq 6).
  const missingCheckIds = res.items.filter(item => item.check).map(item => item.check!.callId);
  expect(missingCheckIds).toEqual(['c-dup', 'c-after', 'c-shadowed', 'c-resolved']);
  expect(res.counts).toEqual({
    required: 2 + 6,
    present: 1 + 2,
    restored: 0,
    missing: 1 + 4,
  });

  // Same-message call+result must also be treated as missing because call is not strictly prior to result.
  const sameMsgHistory: Message[] = [
    {
      role: 'assistant',
      content: `Exit code: 1\nOutput:\n${diagnostics}`,
      toolCallId: 'c-visible',
      toolCalls: [{id: 'c-visible', name: 'exec_command', input: {cmd: 'bun test a'}}],
    },
  ];
  const sameMsgRes = missingLedgerItems(sameMsgHistory, ledger, [], 8_000);
  expect(sameMsgRes.items.some(item => item.check?.callId === 'c-visible')).toBe(true);
});

test('missingLedgerItems matches reference visibleCheck semantics across mixed multi-check histories', () => {
  const referenceVisibleCheck = (
    history: readonly Message[],
    check: ReturnType<typeof deriveContinuationLedger>['checks'][number],
  ) => {
    if (check.stale || check.resolved) return false;
    const index = history.findLastIndex(message => message.toolCallId === check.callId);
    if (index === -1 || history.findIndex(message => message.toolCallId === check.callId) !== index) return false;
    const result = history[index]!;
    const call = history.slice(0, index).findLast(message => message.toolCalls?.some(c => c.id === check.callId));
    return (
      !!call?.toolCalls?.some(
        c =>
          c.id === check.callId &&
          c.name === 'exec_command' &&
          typeof (c.input as {cmd?: unknown})?.cmd === 'string' &&
          (c.input as {cmd: string}).cmd === check.command,
      ) &&
      (typeof check.exitCode === 'number'
        ? result.content.startsWith(`Exit code: ${check.exitCode}\n`)
        : check.status === 'running' && result.content.startsWith('Running session: ')) &&
      check.excerpt.every(line => result.content.includes(line))
    );
  };

  const events: ExecutionEventData[] = [
    {type: 'user.accepted', message: accepted},
    ...run('k1', 'cmd-1', 1),
    ...run('k2', 'cmd-2', 1),
    ...run('k3', 'cmd-3', 1),
    ...trackedWrite,
    ...run('k4', 'cmd-4', 1),
  ];
  const recovery = execution(events, [accepted]);
  const ledger = deriveContinuationLedger(recovery);

  const history: Message[] = [
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        {id: 'k1', name: 'exec_command', input: {cmd: 'cmd-1'}},
        {id: 'k2', name: 'exec_command', input: {cmd: 'cmd-2'}},
      ],
    },
    {role: 'tool', toolCallId: 'k1', toolName: 'exec_command', content: `Exit code: 1\nOutput:\n${diagnostics}`},
    {role: 'tool', toolCallId: 'k4', toolName: 'exec_command', content: `Exit code: 1\nOutput:\n${diagnostics}`},
    {role: 'assistant', content: '', toolCalls: [{id: 'k4', name: 'exec_command', input: {cmd: 'cmd-4'}}]},
    {role: 'tool', toolCallId: 'k2', toolName: 'exec_command', content: `Exit code: 1\nOutput:\nwrong excerpt`},
  ];
  const actual = missingLedgerItems(history, ledger, [], 8_000);
  const expectedMissingChecks = ledger.checks.filter(c => !referenceVisibleCheck(history, c)).map(c => c.id);
  expect(actual.items.filter(i => i.check).map(i => i.check!.id)).toEqual(expectedMissingChecks);
  expect(expectedMissingChecks).toEqual(['check:3', 'check:5', 'check:7', 'check:11']);
});

test('visibleCheckIndexed accepts checks completed via write_stdin without emitting redundant integrity frames', () => {
  const sessionId = crypto.randomUUID();
  const events: ExecutionEventData[] = [
    {type: 'user.accepted', message: accepted},
    {type: 'tool.call', call: {id: 'exec-1', name: 'exec_command', input: {cmd: 'bun test slow'}}},
    {
      type: 'tool.result',
      result: {
        callId: 'exec-1',
        name: 'exec_command',
        status: 'ok',
        sessionId,
        content: `Running session: ${sessionId}. Poll or send input with write_stdin.`,
      },
    },
    {type: 'tool.call', call: {id: 'stdin-1', name: 'write_stdin', input: {session_id: sessionId, chars: ''}}},
    {
      type: 'tool.result',
      result: {
        callId: 'stdin-1',
        name: 'write_stdin',
        status: 'ok',
        exitCode: 1,
        content: `Exit code: 1\nOutput:\n${diagnostics}`,
      },
    },
  ];
  const ledger = deriveContinuationLedger(execution(events, [accepted]));
  const history: Message[] = [
    accepted,
    {role: 'assistant', content: '', toolCalls: [{id: 'exec-1', name: 'exec_command', input: {cmd: 'bun test slow'}}]},
    {
      role: 'tool',
      toolCallId: 'exec-1',
      toolName: 'exec_command',
      content: `Running session: ${sessionId}. Poll or send input with write_stdin.`,
    },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{id: 'stdin-1', name: 'write_stdin', input: {session_id: sessionId, chars: ''}}],
    },
    {
      role: 'tool',
      toolCallId: 'stdin-1',
      toolName: 'write_stdin',
      content: `Exit code: 1\nOutput:\n${diagnostics}`,
    },
  ];
  const visible = missingLedgerItems(history, ledger, [], 8_000);
  expect(visible.items).toEqual([]);
  expect(visible.counts.missing).toBe(0);

  // A mismatched session_id must NOT be accepted as visible evidence for that check.
  const wrongSessionHistory: Message[] = [
    accepted,
    {
      role: 'assistant',
      content: '',
      toolCalls: [{id: 'stdin-1', name: 'write_stdin', input: {session_id: crypto.randomUUID(), chars: ''}}],
    },
    {
      role: 'tool',
      toolCallId: 'stdin-1',
      toolName: 'write_stdin',
      content: `Exit code: 1\nOutput:\n${diagnostics}`,
    },
  ];
  expect(
    missingLedgerItems(wrongSessionHistory, ledger, [], 8_000).items.some(i => i.check?.callId === 'stdin-1'),
  ).toBe(true);
});

test('check staleness and failure resolution use startedSeq so pre-edit async checks polled post-edit remain stale', () => {
  const sessionId = crypto.randomUUID();
  const events: ExecutionEventData[] = [
    ...run('earlier-fail', 'bun test cart', 1),
    {type: 'tool.call', call: {id: 'async-start', name: 'exec_command', input: {cmd: 'bun test cart'}}},
    {type: 'tool.intent', callId: 'async-start', executionId: 'e1', capability: 'process.execute'},
    {
      type: 'tool.result',
      result: {
        callId: 'async-start',
        name: 'exec_command',
        status: 'ok',
        sessionId,
        content: `Running session: ${sessionId}.`,
      },
    },
    // File write happens AFTER async-start launched, BEFORE write_stdin collects exit code 0.
    ...trackedWrite,
    {type: 'tool.call', call: {id: 'async-poll', name: 'write_stdin', input: {session_id: sessionId, chars: ''}}},
    {
      type: 'tool.result',
      result: {
        callId: 'async-poll',
        name: 'write_stdin',
        status: 'ok',
        exitCode: 0,
        content: 'Exit code: 0\nOutput:\nall passed',
      },
    },
  ];
  const ledger = deriveContinuationLedger(execution(events, []));
  const earlierFail = ledger.checks.find(c => c.callId === 'earlier-fail')!;
  const polledPass = ledger.checks.find(c => c.callId === 'async-poll')!;
  expect(polledPass.status).toBe('passed');
  expect(polledPass.stale).toBe(true);
  // A pass that started before the write must NOT resolve the prior failure.
  expect(earlierFail.resolved).toBe(false);
});

test('boundedCommand never splits a UTF-16 surrogate pair at the 200-unit boundary', () => {
  const cmd = 'a'.repeat(199) + '🚀' + 'tail-after-emoji';
  const ledger = deriveContinuationLedger(execution(run('emoji-cmd', cmd, 1), []));
  const frame = ledgerFrame(missingLedgerItems([], ledger, [], 8_000).items)!;
  const line = frame.message.content.split('\n').find(l => l.startsWith('Command: '))!;
  expect(line).toBe(`Command: ${'a'.repeat(199)}… (${cmd.length} chars)`);
  expect(Buffer.from(line, 'utf8').toString('utf8')).toBe(line);
  expect(line).not.toContain('\uFFFD');
  for (let i = 0; i < line.length; i++) {
    const code = line.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = line.charCodeAt(i + 1);
      expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
    }
  }
});
