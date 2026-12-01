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
