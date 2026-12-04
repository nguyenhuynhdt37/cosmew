import {expect, spyOn, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ModelRequest, ToolCall, VerificationReviewRequest} from '@cosmew/contracts';
import * as workspaceTools from '@cosmew/workspace';
import {estimateRequestInputTokens} from '@cosmew/models';
import {createExploratoryVerifier, type ExploratoryToolHost} from '../../apps/cli/src/bootstrap/verification-explorer';
import {
  captureVerificationChangedPaths,
  captureVerificationDiff,
} from '../../apps/cli/src/bootstrap/verification-qa-diff';
import {makeHarness} from '../fixtures/context-integrity';

const task = 'Edit app.ts.';
const answer = {text: 'Updated app.ts.'};
const write = {id: 'edit-app', name: 'write', input: {path: 'app.ts', content: 'export const label = "Ready";\n'}};
const qa = (id: string, input: Record<string, unknown> = {}) => ({id, name: 'verify_qa', input});
const usage = {inputTokens: 30, outputTokens: 10, costUSD: 0};
const allowRead = () => true;
const redact = (text: string) => text;
const url = 'http://127.0.0.1:3000/';
const browser = 'mcp__playwright__browser_navigate';
const note =
  '[Host note: A live browser target is ready. Stop reading source files and start live browser probing now.]';
const passing = {status: 'pass' as const, summary: 'Checked the label.', evidenceIds: []};

type Harness = ReturnType<typeof makeHarness>;
type HarnessOptions = Parameters<typeof makeHarness>[1];

async function withHarness(options: HarnessOptions, use: (h: Harness) => Promise<void>) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-phase11-')));
  const h = makeHarness(root, {tools: ['write'], ...options});
  try {
    await use(h);
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
}

test('scratch path recognition matches whole case-insensitive segments on either platform', () => {
  expect(workspaceTools.isVerificationScratchPath('sub\\.PLAYWRIGHT-MCP\\a.yml')).toBe(true);
  expect(workspaceTools.isVerificationScratchPath('.playwright-mcp/console.log')).toBe(true);
  expect(workspaceTools.isVerificationScratchPath('sub/.playwright-mcp-backup/a.yml')).toBe(false);
  expect(workspaceTools.isVerificationScratchPath('sub/report.playwright-mcp')).toBe(false);
});

test('browser scratch keeps the Git fingerprint and fresh QA result until a real workspace change', async () => {
  const scratchPaths = ['.playwright-mcp/page.png', '.playwright-mcp/console.log', 'sub/.playwright-mcp/a.yml'];
  const trackedScratch = '.playwright-mcp/tracked.txt';
  let reviews = 0;
  await withHarness(
    {
      tools: ['read', 'write'],
      verification: {mode: 'strict', qaSubagent: 'interactive', maxCorrectionRounds: 0},
      workspaceFingerprint: workspaceTools.createWorkspaceFingerprint,
      reviewer: {
        async review() {
          reviews++;
          return {usage, stepsUsed: 1, exploratory: {...passing, scenariosPlanned: 1, scenariosRun: 1}};
        },
      },
    },
    async h => {
      const git = (...args: string[]) => execFileSync('git', args, {cwd: h.workspace});
      const file = (path: string) => join(h.workspace, path);
      git('init', '-q');
      mkdirSync(file('.playwright-mcp'));
      writeFileSync(file(trackedScratch), 'tracked baseline\n');
      writeFileSync(file('app.ts'), 'export const label = "Before";\n');
      git('add', '--', trackedScratch, 'app.ts');
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
      const fingerprint = workspaceTools.createWorkspaceFingerprint(h.workspace);
      const signal = new AbortController().signal;
      const capture = () => fingerprint.capture([], async () => undefined, signal);
      const snapshots: workspaceTools.WorkspaceFingerprint[] = [];
      let changedPaths: string[] | undefined;
      let diff: string | undefined;
      const result = await h.send(task, [
        {id: 'read-app', name: 'read', input: {path: 'app.ts'}},
        write,
        qa('fresh'),
        {
          async respond() {
            snapshots.push(await capture());
            mkdirSync(file('sub/.playwright-mcp'), {recursive: true});
            for (const path of scratchPaths) writeFileSync(file(path), 'scratch data\n');
            snapshots.push(await capture());
            return qa('cached');
          },
        },
        {
          async respond() {
            changedPaths = await captureVerificationChangedPaths(h.workspace, allowRead, redact, signal);
            diff = await captureVerificationDiff(
              h.workspace,
              ['app.ts', ...scratchPaths],
              allowRead,
              redact,
              12_000,
              signal,
            );
            writeFileSync(file('app.ts'), 'export const label = "Normal external change";\n');
            return qa('normal-change');
          },
        },
        {
          async respond() {
            snapshots.push(await capture());
            writeFileSync(file(trackedScratch), 'modified tracked scratch file\n');
            snapshots.push(await capture());
            return qa('tracked-change');
          },
        },
        answer,
      ]);
      expect(snapshots).toHaveLength(4);
      expect(result.tools.find(tool => tool.callId === write.id)?.status).toBe('ok');
      const [beforeScratch, afterScratch, beforeTrackedEdit, afterTrackedEdit] = snapshots;
      expect(beforeScratch?.coverage).toBe('complete');
      expect(afterScratch).toEqual(beforeScratch);
      expect([...(afterScratch?.records.keys() ?? [])]).toEqual(['app.ts']);
      expect(changedPaths).toEqual(['app.ts']);
      expect(diff).toContain('diff -- file "app.ts"');
      expect(diff).not.toContain('.playwright-mcp/');
      expect(afterTrackedEdit?.records.has(trackedScratch)).toBe(true);
      expect(afterTrackedEdit?.gitDigest).not.toBe(beforeTrackedEdit?.gitDigest);
      expect(afterTrackedEdit?.digest).not.toBe(beforeTrackedEdit?.digest);
      const report = (id: string) => result.tools.find(tool => tool.callId === id)?.content ?? '';
      const generation = (id: string) => {
        const value = /generation (\d+)/.exec(report(id))?.[1];
        if (value === undefined) throw new Error('Missing QA generation for ' + id);
        return Number(value);
      };
      expect(reviews).toBe(3);
      expect(report('fresh')).toContain('status=pass');
      expect(report('cached')).toContain('Cached QA result');
      expect(report('cached')).toContain('status=pass');
      expect(generation('cached')).toBe(generation('fresh'));
      expect(generation('normal-change')).toBeGreaterThan(generation('cached'));
      expect(generation('tracked-change')).toBeGreaterThan(generation('normal-change'));
      expect(h.verification()).toMatchObject({
        generation: generation('tracked-change'),
        workspaceDigest: afterTrackedEdit?.digest,
        exploratory: {status: 'pass'},
      });
    },
  );
}, 20_000);

test.each([
  {mode: 'interactive', expected: undefined, steps: undefined, calls: undefined},
  {mode: 'readonly', expected: 90_000, steps: 5, calls: 12},
  {mode: undefined, expected: 60_000, steps: 4, calls: 8},
] as const)('verification reserves $expected ms, $steps steps, and $calls calls', async row => {
  await withHarness({verification: {mode: 'strict', qaSubagent: row.mode}}, async h => {
    await h.send(task, [write, answer]);
    const limits = h.verification()?.budget.limits;
    expect(limits?.maxDurationMs).toBe(row.expected);
    expect(limits?.maxSteps).toBe(row.steps);
    expect(limits?.maxToolCalls).toBe(row.calls);
  });
});

test.each([
  {configured: 120_000, turn: 640_000, expected: 120_000},
  {configured: 150_000, turn: 320_000, expected: 150_000},
])('explicit interactive QA respects configured and remaining turn duration ($expected ms)', async row => {
  await withHarness(
    {
      verification: {mode: 'strict', qaSubagent: 'interactive', budget: {maxDurationMs: row.configured}},
      budget: {maxDurationMs: row.turn},
    },
    async h => {
      await h.send(task, [write, answer]);
      expect(h.verification()?.budget.limits.maxDurationMs).toBe(row.expected);
    },
  );
});

test('explicit QA forwards larger configured limits and constrains them to the remaining turn', async () => {
  const requests: VerificationReviewRequest[] = [];
  await withHarness(
    {
      verification: {mode: 'strict', qaSubagent: 'interactive', budget: {maxSteps: 20, maxToolCalls: 48}},
      budget: {maxSteps: 30, maxToolCalls: 40},
      reviewer: {
        async review(input) {
          requests.push(input);
          return {usage};
        },
      },
    },
    async h => {
      await h.send(task, [write, answer]);
      expect(requests[0]?.budget).toMatchObject({maxSteps: 20, maxToolCalls: 39, maxTokens: Infinity});
      expect(requests[0]?.contextWindowTokens).toBeGreaterThan(0);
    },
  );
});

const read = (id: string, name = 'read'): ToolCall => ({id, name, input: {path: 'app.ts'}});
const navigate: ToolCall = {id: 'navigate', name: browser, input: {url}};
const fill: ToolCall = {id: 'fill', name: 'mcp__playwright__browser_fill_form', input: {fields: []}};
const snapshot: ToolCall = {id: 'snapshot', name: 'mcp__playwright__browser_snapshot', input: {}};
const readTools = ['read', 'grep', 'glob', 'list_directory'];
const descriptors: ExploratoryToolHost['descriptors'] = () => [
  ...readTools.map(name => ({name, capability: 'fs.read' as const, description: name, inputSchema: {type: 'object'}})),
  ...[navigate, fill, snapshot].map(({name}) => ({
    name,
    capability: 'network.fetch' as const,
    description: name,
    inputSchema: {type: 'object'},
  })),
];
const reviewInput: VerificationReviewRequest = {
  selection: {accountId: 'fixture', modelId: 'fixture'},
  observationPacket: 'Check whether the label renders.',
  budget: {maxSteps: 8, maxToolCalls: 16, maxTokens: 100_000, maxDurationMs: 60_000},
  qaMode: 'interactive',
  liveServerUrls: [url],
};

function explore(
  replies: readonly (readonly ToolCall[] | string)[],
  invoke: ExploratoryToolHost['invoke'] = async () => ({
    status: 'ok',
    content: 'Observed the label.',
    verifiedFiles: ['app.ts'],
  }),
) {
  const requests: ModelRequest[] = [];
  const verifier = createExploratoryVerifier({
    tools: {descriptors, invoke},
    async *stream(request) {
      const reply = replies[requests.length];
      requests.push(request);
      if (typeof reply === 'string') {
        yield {type: 'textDelta', text: reply};
        yield {type: 'completed', finishReason: 'stop', usage};
        return;
      }
      if (!reply) throw new Error('Unexpected exploration step');
      for (const call of reply) yield {type: 'toolCallComplete', call};
      yield {type: 'completed', finishReason: 'tool_calls', usage};
    },
  });
  return {
    requests,
    review: (input: Partial<VerificationReviewRequest> = {}) =>
      verifier.review({...reviewInput, ...input}, new AbortController().signal),
  };
}

const browserReceipts = {
  navigate: {action: 'navigate', digest: 'a'.repeat(64)},
  fill: {action: 'interact', digest: 'b'.repeat(64)},
  snapshot: {action: 'snapshot', digest: 'c'.repeat(64)},
} as const;

const observeBrowser: ExploratoryToolHost['invoke'] = async call => {
  const original = [navigate, fill, snapshot].find(action => action.name === call.name)!;
  const {action, digest} = browserReceipts[original.id as keyof typeof browserReceipts];
  return {
    status: 'ok',
    content: 'Browser action returned.',
    probe: {
      kind: 'browser',
      target: {server: 'playwright', tool: call.name, url},
      observation: {action, observed: true, urlConfirmed: true},
      digest,
      excerpt: 'Browser action returned.',
    },
  };
};

test.each([
  {calls: [navigate, fill], cited: 'fill', scenariosRun: 1, status: 'unknown'},
  {calls: [navigate, snapshot, fill], cited: 'snapshot', scenariosRun: 1, status: 'unknown'},
  {calls: [navigate, fill, snapshot], cited: 'snapshot', scenariosRun: 0, status: 'unknown'},
  {calls: [navigate, fill, snapshot], cited: 'snapshot', scenariosRun: 1, status: 'pass'},
] as const)('browser QA with $cited evidence and $scenariosRun scenarios settles as $status', async row => {
  const {review} = explore(
    [
      row.calls,
      JSON.stringify({
        ...passing,
        scenariosPlanned: 1,
        scenariosRun: row.scenariosRun,
        evidenceIds: [browserReceipts[row.cited].digest],
      }),
    ],
    observeBrowser,
  );
  const result = await review({
    budget: {...reviewInput.budget, maxSteps: 2},
    requestedScenarios: ['Create a password, sign in and confirm the signed-in page.'],
  });
  expect(result.exploratory?.status).toBe(row.status);
  if (row.status === 'unknown') expect(result.exploratory?.summary).toContain('incomplete');
});

test('explicit interactive browser QA continues past repeated premature verdicts and old step and call caps', async () => {
  const resultFor = (receipt: typeof browserReceipts.fill | typeof browserReceipts.snapshot) =>
    JSON.stringify({...passing, scenariosPlanned: 1, scenariosRun: 1, evidenceIds: [receipt.digest]});
  const unfinished = resultFor(browserReceipts.fill);
  const earlierSteps = Array.from({length: 7}, (_, index) => [
    {...fill, id: `fill-${index}-a`},
    {...fill, id: `fill-${index}-b`},
  ]);
  const {review, requests} = explore(
    [[navigate, fill], unfinished, ...earlierSteps, unfinished, [snapshot], resultFor(browserReceipts.snapshot)],
    observeBrowser,
  );
  const result = await review({
    budget: {...reviewInput.budget, maxSteps: Infinity, maxToolCalls: Infinity, maxDurationMs: Infinity},
  });
  expect(result.exploratory?.status).toBe('pass');
  expect(result.toolCallsUsed).toBe(17);
  expect(requests[2]?.messages.at(-1)?.content).toContain('Continue the unfinished scenarios');
  expect(requests[10]?.messages.at(-1)?.content).toContain('Continue the unfinished scenarios');
  expect(requests).toHaveLength(12);
});

test.each([false, true])('QA preserves fresh browser evidence while reusing output (line delta: %s)', async delta => {
  const repeated = Array.from({length: 48}, (_, i) => `- row "Order ${i} awaiting fulfillment"`).join('\n');
  const changed = delta
    ? repeated.replace('- row "Order 17 awaiting fulfillment"', 'Order 17 shipped.')
    : 'Order 17 shipped.';
  const screenshot = {
    mime: 'image/png' as const,
    name: 'orders.png',
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRXcAAAAASUVORK5CYII=',
  };
  const snapshots = Array.from({length: 5}, (_, i) => ({...snapshot, id: `orders-${i}`}));
  const receipts = ['c', 'd', 'e', 'f', '0'].map(digit => digit.repeat(64));
  let observed = 0;
  const {review, requests} = explore(
    [
      [navigate, fill],
      ...snapshots.map(call => [call]),
      JSON.stringify({...passing, scenariosPlanned: 1, scenariosRun: 1, evidenceIds: [receipts[4]]}),
    ],
    async (call, signal, mode) => {
      const result = await observeBrowser(call, signal, mode);
      if (call.name !== snapshot.name || result.probe?.kind !== 'browser') return result;
      const i = observed++;
      return {
        ...result,
        content: i === 3 ? changed : repeated,
        probe: {...result.probe, digest: receipts[i]!},
        ...(delta ? {evidenceId: receipts[i]} : {}),
        attachments: [i === 3 ? {...screenshot, data: screenshot.data.replace('P8/', 'P9/')} : screenshot],
      };
    },
  );
  const result = await review();
  if (process.env.COSMEW_BENCH_QA === '1' && !delta) {
    console.log(
      'QA fixture estimated input tokens:',
      requests.reduce((total, request) => total + estimateRequestInputTokens(request), 0),
    );
  }
  expect(result.exploratory).toMatchObject({status: 'pass', evidenceIds: [receipts[4]]});
  expect(observed).toBe(5);
  const tools = requests.at(-1)?.messages.filter(message => message.toolName === snapshot.name) ?? [];
  expect(tools).toHaveLength(5);
  receipts.forEach((receipt, i) => expect(tools[i]?.content?.split('\n')[1]).toBe(`evidenceId: ${receipt}`));
  expect(tools.filter(message => message.content?.includes(repeated))).toHaveLength(1);
  expect(tools[3]?.content).toContain('Order 17 shipped.');
  if (delta) {
    expect(tools[3]?.content).toContain(`From receipt ${receipts[0]}`);
    const edit = /keep first (\d+) and last (\d+) lines, replace the middle with 1 lines:\n([^\n]+)/.exec(
      tools[3]?.content ?? '',
    );
    expect(edit).not.toBeNull();
    const original = repeated.split('\n');
    expect([...original.slice(0, Number(edit![1])), edit![3], ...original.slice(-Number(edit![2]))].join('\n')).toBe(
      changed,
    );
  }
  expect(tools.flatMap(message => message.attachments ?? [])).toHaveLength(2);
});

test.each([
  {mode: 'interactive', duration: 180_000, elapsed: 165_000},
  {mode: 'readonly', duration: 4_000, elapsed: 3_000},
] as const)('$mode QA reserves a tool-free verdict step near its deadline', async row => {
  let time = Date.now();
  const clock = spyOn(Date, 'now').mockImplementation(() => time);
  try {
    const {requests, review} = explore(
      [[read('read-app')], JSON.stringify({...passing, scenariosPlanned: 1})],
      async () => {
        time += row.elapsed;
        return {status: 'ok', content: 'Observed the label.', verifiedFiles: ['app.ts']};
      },
    );
    const result = await review({qaMode: row.mode, budget: {...reviewInput.budget, maxDurationMs: row.duration}});
    expect(requests).toHaveLength(2);
    expect(requests[0]?.tools.map(tool => tool.name)).toContain('read');
    expect(requests[1]?.tools).toEqual([]);
    expect(requests[1]?.messages.at(-1)?.content).toContain('Reply now with the final JSON verdict only.');
    expect(result.exploratory).toMatchObject({status: 'pass', scenariosPlanned: 1, scenariosRun: 1});
  } finally {
    clock.mockRestore();
  }
});

test('the browser packet starts QA live and the third consecutive workspace read prompts it to probe', async () => {
  const {requests, review} = explore(
    [
      [read('one'), read('two', 'grep'), read('three', 'glob')],
      [navigate, read('four', 'list_directory')],
      JSON.stringify(passing),
    ],
    async () => ({status: 'ok', content: 'x'.repeat(5000), verifiedFiles: ['app.ts']}),
  );
  await review();
  const packet = requests[0]?.messages[0]?.content;
  expect(packet).toContain('LIVE-FIRST');
  expect(packet).toContain('step 1');
  expect(packet).toContain('1-2 targeted reads');
  expect(packet).toContain(url);
  const results = requests[2]?.messages.filter(message => message.role === 'tool') ?? [];
  expect(results.map(message => message.toolCallId)).toEqual(['one', 'two', 'three', 'navigate', 'four']);
  expect(results.filter(message => message.content?.includes(note)).map(message => message.toolCallId)).toEqual([
    'three',
  ]);
  const nudged = results.find(message => message.toolCallId === 'three')?.content ?? '';
  expect(nudged.endsWith(note)).toBe(true);
  expect(nudged.length).toBeLessThanOrEqual(4000);
});

test.each(['refused', 'denied', 'no target', 'readonly', 'no browser tools'] as const)(
  'browser nudge honors the live QA preconditions (%s)',
  async variant => {
    const probe = variant === 'refused' ? {...navigate, input: {url: 'https://undeclared.example/'}} : navigate;
    const {requests, review} = explore(
      [[probe, read('one'), read('two'), read('three')], JSON.stringify(passing)],
      async call =>
        call.name === browser
          ? {status: 'denied', content: 'Denied by dispatcher.'}
          : {status: 'ok', content: 'Observed the label.', verifiedFiles: ['app.ts']},
    );
    await review(
      variant === 'no target'
        ? {liveServerUrls: []}
        : variant === 'readonly'
          ? {qaMode: 'readonly'}
          : variant === 'no browser tools'
            ? {qaBrowser: {server: 'chrome-devtools'}}
            : {},
    );
    const expected = variant === 'refused' || variant === 'denied';
    expect(requests[0]?.messages[0]?.content?.includes('LIVE-FIRST') ?? false).toBe(expected);
    expect(requests[1]?.messages.find(message => message.toolCallId === 'three')?.content?.includes(note)).toBe(
      expected,
    );
  },
);

test.each([
  {verdict: {status: 'unknown', scenariosPlanned: 0}, planned: 0, run: 0},
  {verdict: {status: 'unknown', scenariosPlanned: 0, scenariosRun: 14}, planned: 0, run: 0},
  {verdict: {status: 'unknown', scenariosPlanned: 4}, planned: 4, run: 0},
  {verdict: {status: 'pass', scenariosPlanned: 3, scenariosRun: 14}, planned: 3, run: 3},
  {verdict: {status: 'pass', scenariosRun: 8}, planned: 8, run: 8},
  {verdict: {status: 'pass', scenariosRun: 8}, planned: 2, run: 2, calls: 2},
  {verdict: {status: 'pass', scenariosPlanned: 3}, planned: 3, run: 3},
  {verdict: {status: 'pass'}, planned: 0, run: 0},
  {verdict: undefined, planned: 0, run: 0},
])('interactive QA resolves scenario counts to $run/$planned from $verdict', async row => {
  const calls = Array.from({length: row.calls ?? 14}, (_, index) => read('read-' + index));
  const text = row.verdict ? JSON.stringify({...passing, ...row.verdict}) : 'No JSON verdict';
  const {review} = explore([calls, text]);
  const result = await review({liveServerUrls: []});
  expect(result.toolCallsUsed).toBe(calls.length);
  expect(result.exploratory).toMatchObject({
    status: row.verdict?.status ?? 'unknown',
    scenariosPlanned: row.planned,
    scenariosRun: row.run,
  });
});

test('proactive QA preserves the relaxed hint bounds through dispatch and the model packet', async () => {
  const focus = 'f'.repeat(500);
  const scenarios = Array.from({length: 8}, (_, index) => String(index).repeat(250));
  const {requests, review} = explore([JSON.stringify(passing)]);
  await withHarness(
    {
      verification: {mode: 'strict', qaSubagent: 'interactive'},
      reviewer: {review: input => review(input)},
    },
    async h => {
      const result = await h.send(task, [write, qa('with-hints', {focus, scenarios}), answer]);
      expect(result.tools.find(tool => tool.callId === 'with-hints')).toMatchObject({status: 'ok'});
      const packet = requests[0]?.messages[0]?.content;
      expect(packet).toContain('Focus: ' + focus + '\n');
      expect(packet).toContain('Requested scenarios: ' + JSON.stringify(scenarios));
      expect(result.requests[1]?.tools).toContainEqual(
        expect.objectContaining({
          function: expect.objectContaining({
            name: 'verify_qa',
            parameters: expect.objectContaining({
              properties: expect.objectContaining({
                focus: expect.objectContaining({maxLength: 800}),
                scenarios: expect.objectContaining({maxItems: 8, items: expect.objectContaining({maxLength: 400})}),
              }),
            }),
          }),
        }),
      );
    },
  );
});

test('verify_qa names the first invalid field without including the submitted value', async () => {
  const secret = 'secret-value-for-test';
  const cases = [
    {field: 'focus', input: {focus: secret.repeat(50), scenarios: Array(9).fill(secret)}},
    {field: 'scenarios', input: {scenarios: Array(9).fill(secret)}},
    {field: 'scenarios.1', input: {scenarios: ['valid', secret.repeat(30)]}},
    {field: 'url', input: {url: 'http://' + secret + '@localhost/'}},
    {field: 'input', input: {[secret]: 'unexpected value'}},
  ];
  await withHarness(
    {
      verification: {mode: 'strict', qaSubagent: 'interactive'},
      reviewer: {
        async review() {
          return {usage};
        },
      },
    },
    async h => {
      const result = await h.send(task, [write, ...cases.map(({field, input}) => qa(field, input)), answer]);
      for (const {field} of cases) {
        const tool = result.tools.find(tool => tool.callId === field);
        expect(tool).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
        expect(tool?.content).toContain('Invalid verify_qa input (' + field + ': ');
        expect(tool?.content).not.toContain(secret);
      }
    },
  );
});
