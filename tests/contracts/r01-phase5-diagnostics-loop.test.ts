import {expect, test} from 'bun:test';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  verificationDiagnosticSchema,
  type CommandRuntime,
  type ProductSurfaceProfile,
  type VerificationProbe,
  type VerificationReviewRequest,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {
  buildDiagnosticBundle,
  formatDiagnosticCorrection,
} from '../../packages/core/src/agent/verification-diagnostics';
import {makeHarness, type WireRequest} from '../fixtures/context-integrity';

const command = 'bun app.ts';
const requirement = 'CLI command `bun app.ts` prints `Ready`.';
const check = (id: string) => ({id, name: 'exec_command', input: {cmd: command}});
const answer = {text: 'The application is ready.'};

async function fixture(
  options: Parameters<typeof makeHarness>[1],
  run: (h: ReturnType<typeof makeHarness>) => Promise<void>,
) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-r01-phase5-')));
  const h = makeHarness(root, {tools: 'exec_command', commandNames: [command], ...options});
  try {
    await run(h);
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
}

test('a repeated gap stops after one corrective round', async () => {
  await fixture({verification: {mode: 'strict'}, commandOutput: 'TypeError: bug A'}, async h => {
    await h.send(requirement, [check('first'), answer, check('same-failure'), answer]);
    expect(h.verification()).toMatchObject({
      status: 'fail',
      stopReason: 'repeated_failure',
      correctionRounds: 1,
    });
  });
});

const write = (path: string) => ({id: 'write-' + path, name: 'write', input: {path, content: 'export {};'}});
const checked = (id: string, cmd: string) => ({...check(id), input: {cmd}});
const second = 'bun second.ts';
const bugA = 'TypeError: bug A\n    at render (src/first.ts:12:3)';
const bugB = 'ReferenceError: bug B\n    at render (src/second.ts:22:4)';
const commands =
  (result: (cwd: string, command: string) => string) =>
  (cwd: string): CommandRuntime => ({
    id: 'phase5-fixture',
    label: 'Scripted command observations',
    availability: () => ({ok: true}),
    capabilities: () => ({
      modes: ['danger-full-access'],
      network: false,
      tty: false,
      unsandboxed: true,
      shells: ['bash'],
      tools: [],
    }),
    async run(request) {
      const stderr = result(cwd, request.command);
      return {
        kind: 'exited',
        exitCode: 0,
        signal: null,
        stdout: 'Ready',
        stderr,
        output: 'Ready\n' + stderr,
        omittedBytes: 0,
        durationMs: 1,
      };
    },
  });
const fixA = 'fix-a.ts';
const fixB = 'fix-b.ts';
const progressive = commands(cwd => (existsSync(join(cwd, fixB)) ? '' : existsSync(join(cwd, fixA)) ? bugB : bugA));
const correctionPrompts = (requests: readonly WireRequest[]) =>
  requests.map(
    request => request.messages.findLast(message => message.content?.includes('Host verification correction'))?.content,
  );

test('two changed gaps get fresh corrective prompts and a final pass in one reserve', async () => {
  await fixture(
    {tools: ['write', 'exec_command'], verification: {mode: 'strict'}, commandRuntime: progressive},
    async h => {
      const result = await h.send(requirement, [
        check('bug-a'),
        answer,
        {calls: [write(fixA), check('bug-b')]},
        answer,
        {calls: [write(fixB), check('clean')]},
        answer,
      ]);
      expect(result.tools.map(tool => tool.status)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
      const prompts = correctionPrompts(result.requests);
      expect(prompts[2]).toContain('Host verification correction 1/2');
      expect(prompts[2]).toContain('Command stderr');
      expect(prompts[2]).toContain('bug A');
      expect(prompts[2]).toContain('src/first.ts');
      expect(prompts[4]).toContain('Host verification correction 2/2');
      expect(prompts[4]).toContain('bug B');
      expect(prompts[4]).toContain('src/second.ts');
      expect(prompts[4]).toContain(fixA);
      const updates = result.events.filter(event => event.type === 'verification.updated' && event.continuing);
      expect(updates).toHaveLength(2);
      expect(updates[1]).toMatchObject({verdict: {diagnostic: {candidateModules: ['src/second.ts', fixA]}}});
      expect(h.verification()).toMatchObject({
        status: 'pass',
        stopReason: 'verified',
        correctionRounds: 2,
        budget: {corrections: 2, used: {steps: 4, toolCalls: 4}},
      });
      expect(h.verification()?.diagnostic).toBeUndefined();
      expect(h.verification()!.generation).toBeGreaterThan(0);
    },
  );
});

test('returning to an earlier gap stops even after real edits', async () => {
  const runtime = commands(cwd => (existsSync(join(cwd, fixB)) ? bugA : existsSync(join(cwd, fixA)) ? bugB : bugA));
  await fixture(
    {tools: ['write', 'exec_command'], verification: {mode: 'strict', maxCorrectionRounds: 3}, commandRuntime: runtime},
    async h => {
      const result = await h.send(requirement, [
        check('bug-a'),
        answer,
        {calls: [write(fixA), check('bug-b')]},
        answer,
        {calls: [write(fixB), check('bug-a-again')]},
        answer,
      ]);
      expect(result.requests).toHaveLength(6);
      expect(h.verification()).toMatchObject({status: 'fail', stopReason: 'repeated_failure', correctionRounds: 2});
    },
  );
});

test.each(['failed', 'stale'] as const)('reports a previously passing criterion that is now %s', async outcome => {
  const runtime = commands((cwd, cmd) =>
    cmd === second ? (existsSync(join(cwd, fixA)) ? '' : bugB) : existsSync(join(cwd, fixA)) ? bugA : '',
  );
  await fixture(
    {
      tools: ['write', 'exec_command'],
      verification: {mode: 'strict', maxCorrectionRounds: 1},
      commandNames: [command, second],
      commandRuntime: runtime,
    },
    async h => {
      const result = await h.send(`- ${requirement}\n- CLI command \`${second}\` prints \`Ready\`.`, [
        check('initial-pass'),
        checked('initial-fail', second),
        answer,
        {calls: [write(fixA), checked('new-pass', second), ...(outcome === 'failed' ? [check('new-fail')] : [])]},
        answer,
      ]);
      const initial = result.events.find(event => event.type === 'verification.updated' && event.continuing);
      expect(initial).toMatchObject({verdict: {criteria: [{status: 'pass'}, {status: 'fail'}]}});
      const verdict = h.verification()!;
      expect(verdict.status).toBe(outcome === 'failed' ? 'fail' : 'unknown');
      expect(verdict).toMatchObject({
        stopReason: 'budget',
        correctionRounds: 1,
        criteria: [{status: outcome === 'failed' ? 'fail' : 'unknown'}, {status: 'pass'}],
      });
      expect(verdict.diagnostic?.regressedCriteria).toEqual([verdict.criteria[0]!.id]);
      expect(verdict.diagnostic?.evidenceSnippets.map(item => item.detail).join()).not.toContain('bug B');
    },
  );
});

test('a changed gap cannot start another correction after spending the turn reserve', async () => {
  await fixture(
    {
      tools: ['write', 'exec_command'],
      verification: {mode: 'strict', maxCorrectionRounds: 3},
      budget: {maxSteps: 8},
      commandRuntime: progressive,
    },
    async h => {
      const result = await h.send(requirement, [
        check('bug-a'),
        answer,
        {calls: [write(fixA), check('bug-b')]},
        answer,
      ]);
      expect(result.requests).toHaveLength(4);
      expect(h.verification()).toMatchObject({
        status: 'fail',
        stopReason: 'budget',
        correctionRounds: 1,
        budget: {limits: {maxSteps: 2}, used: {steps: 2}},
        diagnostic: {candidateModules: ['src/second.ts', fixA]},
      });
    },
  );
});

test('zero corrective rounds preserves the observed failure without another request', async () => {
  await fixture({verification: {mode: 'strict', maxCorrectionRounds: 0}, commandRuntime: progressive}, async h => {
    const result = await h.send(requirement, [check('bug-a'), answer]);
    expect(result.requests).toHaveLength(2);
    expect(h.verification()).toMatchObject({
      status: 'fail',
      stopReason: 'budget',
      budget: {corrections: 0, used: {steps: 0}},
    });
    expect(h.verification()?.correctionRounds).toBeUndefined();
  });
});

const surface = {
  surfaces: ['cli'],
  multiSurface: false,
  signals: ['CLI entry point'],
  launchHints: [],
} satisfies ProductSurfaceProfile;

test.each(['strict', 'off'] as const)('exploratory reviewer metadata and results in %s mode', async mode => {
  const requests: VerificationReviewRequest[] = [];
  await fixture(
    {
      tools: ['write', 'exec_command'],
      verification: {mode, exploratory: true},
      verificationSurface: () => async () => surface,
      commandRuntime: commands(() => ''),
      reviewer: {
        async review(request) {
          requests.push(request);
          return {
            usage: {inputTokens: 30, outputTokens: 10, costUSD: null},
            stepsUsed: 3,
            toolCallsUsed: 2,
            exploratory: {
              status: 'fail',
              scenariosPlanned: 2,
              scenariosRun: 1,
              summary: 'A read-only scenario reported a failure.',
              evidenceIds: request.knownEvidenceIds ?? [],
            },
          };
        },
      },
    },
    async h => {
      const result = await h.send(requirement, [write(fixA), check('clean'), answer]);
      if (mode === 'off') {
        expect(requests).toHaveLength(0);
        expect(h.verification()).toBeNull();
        expect(result.events.some(event => event.type.startsWith('verification.'))).toBe(false);
        return;
      }
      expect(requests).toHaveLength(1);
      const verdict = h.verification()!;
      expect(requests[0]).toMatchObject({
        exploratory: true,
        surface,
        changedPaths: [fixA],
        knownEvidenceIds: verdict.criteria[0]!.evidenceIds,
        budget: {maxSteps: 4, maxToolCalls: 8},
      });
      expect(verdict).toMatchObject({
        status: 'pass',
        exploratory: {status: 'fail', scenariosRun: 1},
        budget: {used: {steps: 3, toolCalls: 2}},
        diagnostic: {
          symptoms: expect.arrayContaining(['Exploratory verification: A read-only scenario reported a failure.']),
        },
      });
    },
  );
});

const secret = 'fixture-secret';
const redact = (text: string) => text.replaceAll(secret, '[REDACTED]');
const endpoint = 'http://127.0.0.1:3210/api';
const probeBase = {digest: '0'.repeat(64), excerpt: ''};
const assert404 = {assertion: {kind: 'status', equals: 404}, passed: false} as const;
const commandProbe = {
  ...probeBase,
  kind: 'command',
  target: {command: 'bun app.ts ' + secret, cwd: '.'},
  observation: {
    exitCode: 0,
    truncated: false,
    runtimeErrors: [`TypeError: ${secret}`],
    stderrExcerpt:
      `TypeError: ${secret}\n    at render (./src/cart.ts:12:3)\n    at render (src\\cart.ts:9:7)\n` +
      '    at rejected (/private/service.ts:15:2)\n    at rejected (../other.ts:15:2)\n' +
      '    at rejected (https://example.test/remote.ts:15:2)\nFake module src/made-up.ts:7:4',
    orphanWarning: 'An owned child process remained active.',
  },
} satisfies VerificationProbe;
const httpProbe = {
  ...probeBase,
  kind: 'http',
  target: {
    taskId: '12345678-1234-4234-8234-123456789abc',
    workspaceScoped: true,
    origin: new URL(endpoint).origin,
    url: endpoint + '?key=' + secret,
    method: 'GET',
  },
  observation: {
    status: 500,
    serverLogs:
      'unrelated startup banner '.repeat(100) + `\nFile "app.py", line 4, in handler\nRuntimeError: ${secret}`,
  },
  assertions: [assert404],
} satisfies VerificationProbe;
const terminalProbe = {
  ...probeBase,
  kind: 'terminal',
  target: {command: 'bun menu.ts', cwd: '.', keys: 'x'},
  observation: {
    screen: 'Loading',
    rows: 24,
    cols: 80,
    cursorRow: 1,
    timeline: [
      {stepIndex: 1, action: 'key x', cursorRow: 1, cursorCol: 2, changedLines: ['- Ready', '+ Loading ' + secret]},
      {stepIndex: 2, action: 'wait', cursorRow: 1, cursorCol: 2, changedLines: []},
    ],
    renderHealth: {frameCount: 20, redrawBursts: 3, flickerDetected: true, quietMs: 0},
  },
  assertions: [{assertion: {kind: 'text_present', text: 'Selected'}, passed: false}],
} satisfies VerificationProbe;
const browserProbe = {
  ...probeBase,
  kind: 'browser',
  target: {server: 'browser', tool: 'snapshot', url: endpoint},
  observation: {
    action: 'snapshot',
    observed: true,
    urlConfirmed: true,
    actionTrail: ['Navigate to /cart', 'Click checkout ' + secret],
    pageErrors: ['TypeError: checkout'],
    consoleErrors: ['Cart unmounted'],
    failedRequests: [{method: 'GET', url: endpoint, status: 500}],
    layoutIssues: [{kind: 'clipped_text', detail: 'Checkout title is clipped'}],
    visual: {
      blankScreen: true,
      unchangedAfterAction: true,
      visionSummary: 'Only the background is visible.',
      visionIssues: [{severity: 'high', area: 'main', description: 'Checkout panel missing'}],
    },
    serverLogs: `request failed ${secret}\n  --> src/main.rs:10:5`,
  },
} satisfies VerificationProbe;
const uiProbe = (kind: 'desktop' | 'mobile'): VerificationProbe => ({
  ...probeBase,
  kind,
  target: {server: kind, tool: 'crash_logs', app: 'Cart'},
  observation: {
    action: 'logs',
    observed: true,
    targetConfirmed: true,
    actionTrail: ['Open cart settings'],
    crashLogs: [`Crash with ${secret}\n  at display (src/settings.ts:8:5)`],
    runtimeErrors: ['Settings runtime fault'],
    visual: {blankScreen: true},
  },
});

function probeVerdict(probe: VerificationProbe): VerificationVerdict {
  return {
    turnId: 'turn',
    mode: 'strict',
    status: 'fail',
    stopReason: 'in_progress',
    generation: 2,
    criteria: [
      {
        id: 'cart',
        sourceId: 'user:1',
        sourceDigest: 'source',
        acceptedSeq: 1,
        text: 'Verify the cart ' + secret,
        binding: true,
        oracles: [],
        status: 'fail',
        reason: 'The host check failed.',
        evidenceIds: ['fresh', 'stale'],
      },
    ],
    evidence: [
      {
        id: 'fresh',
        callId: 'check',
        kind: 'check',
        generation: 2,
        stale: false,
        status: 'fail',
        reason: 'The host check failed.',
        probe,
      },
      {
        id: 'stale',
        callId: 'older',
        kind: 'check',
        generation: 1,
        stale: true,
        status: 'fail',
        reason: 'Earlier generation',
        probe: {
          ...commandProbe,
          observation: {...commandProbe.observation, stderrExcerpt: '  at stale (src/stale.ts:8:5)'},
        },
      },
    ],
    required: 1,
    passed: 0,
    budget: {limits: {}, used: {steps: 0, toolCalls: 0, tokens: 0, durationMs: 0, knownCostUSD: 0}, corrections: 0},
  };
}

const probes = [
  {
    probe: commandProbe,
    symptoms: ['code 0', 'runtime error', 'child process'],
    step: 'bun app.ts',
    snippet: 'Command stderr',
    module: 'src/cart.ts',
  },
  {
    probe: httpProbe,
    symptoms: ['500', 'Failed HTTP assertion'],
    step: 'GET ' + endpoint,
    snippet: 'HTTP server logs',
    module: 'app.py',
  },
  {
    probe: terminalProbe,
    symptoms: ['Failed screen assertion', 'flicker'],
    step: 'Terminal step 1: key x',
    snippet: 'Terminal timeline',
    module: undefined,
  },
  {
    probe: browserProbe,
    symptoms: [
      'Browser page error',
      'Browser request failed',
      'blank screen',
      'unchanged screen',
      'layout issue',
      'Checkout panel missing',
    ],
    step: 'Click checkout',
    snippet: 'Browser server logs',
    module: 'src/main.rs',
  },
  ...(['desktop', 'mobile'] as const).map(kind => ({
    probe: uiProbe(kind),
    symptoms: ['reported crash logs', 'runtime error', 'blank screen'],
    step: 'Open cart settings',
    snippet: (kind === 'desktop' ? 'Desktop' : 'Mobile') + ' UI crash logs',
    module: 'src/settings.ts',
  })),
];
test.each(probes)('builds bounded, redacted evidence from a $probe.kind observation', sample => {
  const verdict = probeVerdict(sample.probe);
  const bundle = buildDiagnosticBundle({
    verdict,
    changedPaths: ['./src\\diff.ts', 'src/diff.ts', '../outside.ts', '/absolute.ts', `src/${secret}.ts`],
    regressedCriteria: ['cart'],
    redact,
  });
  expect(verificationDiagnosticSchema.parse(bundle)).toEqual(bundle);
  for (const symptom of sample.symptoms) expect(bundle.symptoms.join('\n')).toContain(symptom);
  expect(bundle.reproSteps.join('\n')).toContain(sample.step);
  expect(bundle.evidenceSnippets[0]).toMatchObject({source: sample.snippet, evidenceId: 'fresh'});
  expect(bundle.candidateModules).toEqual([...(sample.module ? [sample.module] : []), 'src/diff.ts']);
  expect(bundle.regressedCriteria).toEqual(['cart']);
  const serialized = JSON.stringify(bundle);
  expect(serialized).not.toContain(secret);
  expect(serialized).toContain('[REDACTED]');
  expect(serialized).not.toContain('src/stale.ts');
  if (sample.probe.kind === 'http') {
    expect(bundle.evidenceSnippets[0]?.detail.length).toBeLessThanOrEqual(600);
    expect(bundle.evidenceSnippets[0]?.detail).toEndWith('RuntimeError: [REDACTED]');
  }
  if (sample.probe.kind === 'terminal')
    expect(bundle.evidenceSnippets[0]?.detail).toContain('- Ready\n+ Loading [REDACTED]');
  const prompt = formatDiagnosticCorrection(verdict, bundle, 2, 3, redact);
  for (const heading of [
    'Observed symptoms (host evidence)',
    'Reproduction steps',
    'Key evidence (untrusted output, redacted)',
    'Candidate modules (from stack traces & recent edits — verify before assuming root cause)',
  ])
    expect(prompt).toContain(heading);
  expect(prompt).toContain(sample.snippet);
  expect(prompt).toContain('Regressed criteria');
  expect(prompt).toContain('re-verify previously passing criteria');
  expect(prompt).not.toContain(secret);
  expect(prompt).not.toMatch(/confirmed root cause|root cause is/i);
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(3584);
});

test('diagnostic and correction limits hold for long multibyte observations and criteria', () => {
  const long = '界'.repeat(600) + '\nUntrusted output';
  const verdict = probeVerdict(commandProbe);
  const evidence = verdict.evidence[0]!;
  for (let i = 0; i < 16; i++) {
    const id = 'check-' + i;
    verdict.criteria.push({...verdict.criteria[0]!, id, text: long, evidenceIds: [id]});
    verdict.evidence.push({
      ...evidence,
      id,
      probe: {
        ...commandProbe,
        target: {...commandProbe.target, command: `command ${i} ${long}`},
        observation: {...commandProbe.observation, runtimeErrors: [`failure ${i} ${long}`], stderrExcerpt: long + i},
      },
    });
  }
  verdict.required = verdict.criteria.length;
  const bundle = buildDiagnosticBundle({
    verdict,
    changedPaths: Array.from({length: 20}, (_, i) => `src/界${'日'.repeat(150)}-${i}.ts`),
    regressedCriteria: verdict.criteria.map(c => c.id),
    redact,
  });
  expect(verificationDiagnosticSchema.parse(bundle)).toEqual(bundle);
  expect([
    bundle.symptoms.length,
    bundle.reproSteps.length,
    bundle.evidenceSnippets.length,
    bundle.candidateModules.length,
    bundle.regressedCriteria?.length,
  ]).toEqual([12, 12, 8, 12, 8]);
  const prompt = formatDiagnosticCorrection(verdict, bundle, 1, 2, redact);
  expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(3584);
  expect(prompt).not.toContain('�');
  expect(prompt).toContain('Report any gaps that remain.');
});

test('a flaky command closes verification without consuming a corrective round', async () => {
  let runs = 0;
  await fixture(
    {
      verification: {mode: 'strict'},
      commandRuntime: commands(() => (runs++ ? '' : bugA)),
    },
    async h => {
      const result = await h.send(requirement, [check('fail'), check('pass'), answer]);
      expect(result.requests).toHaveLength(3);
      expect(h.verification()).toMatchObject({status: 'fail', stopReason: 'flaky', budget: {corrections: 0}});
    },
  );
});
