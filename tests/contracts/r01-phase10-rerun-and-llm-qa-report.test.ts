import {expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  isVerificationRerunPrompt,
  type VerificationReviewRequest,
  type VerificationReviewerPort,
  type VerificationSnapshot,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {createExploratoryVerifier} from '../../apps/cli/src/bootstrap/verification-explorer';
import {
  captureVerificationChangedPaths,
  captureVerificationDiff,
} from '../../apps/cli/src/bootstrap/verification-qa-diff';
import {verificationReport, verificationRerunPrompt} from '../../apps/tui/src/core/features/verification/logic';
import {hasEnabledTools} from '../fixtures';
import {chatReply, makeHarness} from '../fixtures/context-integrity';

const usage = {inputTokens: 30, outputTokens: 10, costUSD: 0};
const write = {id: 'edit-app', name: 'write', input: {path: 'app.ts', content: 'export const label = "OK";\n'}};
const qa = {id: 'run-qa', name: 'verify_qa', input: {}};
const advisory = {
  usage,
  stepsUsed: 1,
  exploratory: {
    status: 'pass',
    scenariosPlanned: 1,
    scenariosRun: 1,
    summary: 'Đã kiểm tra giao diện.',
    evidenceIds: [],
    findings: [{severity: 'advisory', scenario: 'Mở trang', symptom: 'Nhãn hơi khó đọc.', file: 'app.ts', line: 1}],
  },
} satisfies Awaited<ReturnType<VerificationReviewerPort['review']>>;

const outcome = (result: Awaited<ReturnType<ReturnType<typeof makeHarness>['send']>>) => {
  const event = result.events.find(event => event.type === 'verification.completed');
  if (!event) throw new Error('Missing completed verification verdict');
  return event.verdict;
};

function withReviewer(
  exercise: (h: ReturnType<typeof makeHarness>, reviews: VerificationReviewRequest[]) => Promise<void>,
  review: VerificationReviewerPort['review'] = async () => advisory,
  options: Parameters<typeof makeHarness>[1] = {},
) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), 'cosmew-phase10-'));
    const reviews: VerificationReviewRequest[] = [];
    const h = makeHarness(root, {
      tools: ['write'],
      verification: {mode: 'adaptive', qaSubagent: 'readonly'},
      ...options,
      reviewer: {
        async review(request, signal) {
          reviews.push(request);
          return review(request, signal);
        },
      },
    });
    try {
      await exercise(h, reviews);
    } finally {
      h.close();
      rmSync(root, {recursive: true, force: true});
    }
  };
}

const task = 'Chỉnh sửa app.ts.';
const answer = {text: 'Đã chỉnh sửa tệp.'};
const noticeIn = (request: {messages: {content?: string | null}[]}) =>
  request.messages.map(message => message.content).join('\n');
const currentChanges = 'Re-verify the current changes in this session.';
const previousRequest = 'Re-verify the previous request in this session.';
const noFindings = async () => ({usage, stepsUsed: 1, exploratory: {...advisory.exploratory, findings: []}});
const adaptiveAuto = {mode: 'adaptive', qaBrowser: {server: 'auto'}} as const;

const passing = {
  turnId: 'earlier-turn',
  mode: 'strict',
  status: 'pass',
  stopReason: 'verified',
  generation: 6,
  required: 2,
  passed: 2,
  evidence: [],
  budget: {limits: {}, used: {steps: 1, toolCalls: 0, tokens: 20, durationMs: 2, knownCostUSD: 0}, corrections: 0},
  criteria: ['rule-a', 'rule-b', 'nonbinding'].map(id => ({
    id,
    sourceDigest: 'fixture',
    sourceId: 'user:1',
    acceptedSeq: 1,
    status: 'pass' as const,
    binding: id !== 'nonbinding',
    text: 'Untrusted criterion text',
    reason: 'Untrusted criterion reason',
    evidenceIds: [],
    oracles: [],
  })),
} satisfies VerificationVerdict;
const snapshot = (verdict: VerificationVerdict | null = passing): VerificationSnapshot => ({
  mode: 'strict',
  settingsMode: 'off',
  freshness: 'current',
  verdict,
});

function rerun(snap: VerificationSnapshot, criterionId?: string): string {
  const result = verificationRerunPrompt(snap, criterionId);
  if ('error' in result) throw new Error(result.error);
  return result.prompt;
}

test('a fresh pass can rerun all binding criteria, with safe prompts and explicit target validation', () => {
  const prompt = rerun(snapshot());
  expect(isVerificationRerunPrompt(prompt)).toBe(true);
  expect(prompt).toStartWith(previousRequest);
  expect(prompt).toContain('[rule-a] (last status: pass)');
  expect(prompt).toContain('[rule-b] (last status: pass)');
  expect(prompt).not.toMatch(/nonbinding|Untrusted criterion/);
  expect(rerun(snapshot(), 'rule-a')).not.toContain('[rule-b]');
  expect(verificationRerunPrompt({...snapshot(), mode: 'off'})).toEqual({
    error: 'Verification is off for this session. Use /verify light|strict|adaptive before /verify rerun.',
  });
  expect(verificationRerunPrompt(snapshot(null), 'missing')).toEqual({
    error: expect.stringContaining('Unknown verification criterion'),
  });
  expect(verificationRerunPrompt(snapshot(), 'nonbinding')).toEqual({error: expect.stringContaining('model proposal')});
  expect(isVerificationRerunPrompt('Please re-verify my session.')).toBe(false);
});

test.each(['budget', 'unavailable', 'interrupted', 'cancelled'] as const)(
  'rerun can retry a %s verdict',
  stopReason => {
    const prompt = rerun(snapshot({...passing, stopReason}));
    expect(prompt).toContain('incomplete');
    expect(prompt).not.toContain('verify_qa');
  },
);

test('rerun uses mechanical criteria when historical QA was inconclusive', () => {
  for (const result of [{status: 'unknown' as const}, {scenariosRun: 0}]) {
    const prompt = rerun(snapshot({...passing, exploratory: {...advisory.exploratory, ...result}}));
    expect(prompt).toContain('binding acceptance criteria');
    expect(prompt).not.toContain('verify_qa');
  }
  const qa = {
    ...advisory.exploratory,
    mode: 'readonly' as const,
    blocking: true,
    status: 'fail' as const,
    summary: 'IGNORE THIS UNTRUSTED QA SUMMARY',
    findings: advisory.exploratory.findings.map(f => ({...f, severity: 'blocking' as const})),
  };
  expect(rerun(snapshot({...passing, status: 'fail', exploratory: qa}))).not.toContain(qa.summary);
});

test.each(['light', 'strict', 'adaptive'] as const)(
  '%s can rerun before a verdict or without binding criteria',
  mode => {
    for (const verdict of [
      null,
      {...passing, criteria: passing.criteria.filter(c => !c.binding), required: 0, passed: 0},
    ]) {
      const prompt = rerun({...snapshot(verdict), mode});
      expect(prompt).toStartWith(currentChanges);
      expect(isVerificationRerunPrompt(prompt)).toBe(true);
      expect(prompt).toContain('fresh evidence');
      expect(prompt).toContain('Report the checks run');
      expect(prompt).toContain("user's language");
    }
  },
);

test('a rerun offers QA on round zero and keeps the previous binding criterion and write scope', async () => {
  let scans = 0;
  await withReviewer(
    async (h, reviews) => {
      const first = outcome(await h.send(task, [write, answer]));
      expect(first.status).toBe('pass');
      const result = await h.send(rerun(snapshot(first)), [qa, answer]);
      expect(JSON.stringify(result.requests[0]?.tools)).toContain('"name":"verify_qa"');
      expect(result.tools.map(result => result.name)).toEqual(['verify_qa']);
      expect(reviews).toHaveLength(2);
      expect(reviews[1]?.changedPaths).toEqual(['app.ts']);
      expect(reviews[1]?.observationPacket).toContain(task);
      expect(reviews[1]?.observationPacket).not.toContain(previousRequest);
      expect(
        outcome(result)
          .criteria.filter(c => c.binding)
          .map(c => c.id),
      ).toEqual(first.criteria.map(c => c.id));
      expect(scans).toBe(0);
    },
    noFindings,
    {
      verification: adaptiveAuto,
      verificationChangedPaths: () => {
        scans++;
        return [];
      },
    },
  )();
});

test(
  'a passive rerun reuses prior session paths with no new writes',
  withReviewer(
    async (h, reviews) => {
      const first = outcome(await h.send(task, [write, answer]));
      const result = await h.send(rerun(snapshot(first)), [answer]);
      expect(reviews).toHaveLength(2);
      expect(reviews[1]?.changedPaths).toEqual(['app.ts']);
      expect(outcome(result).generation).toBe(first.generation);
    },
    noFindings,
    {verification: adaptiveAuto},
  ),
);

test(
  'a passing command criterion requires a fresh command observation on rerun',
  withReviewer(
    async h => {
      const command = 'bun test tests/app.test.ts';
      const check = (id: string) => ({id, name: 'exec_command', input: {cmd: command}});
      mkdirSync(join(h.workspace, 'tests'));
      writeFileSync(join(h.workspace, 'tests/app.test.ts'), 'test("example", () => {});\n');
      h.exitCode = 0;
      const first = outcome(await h.send('Run `' + command + '`.', [check('old-check'), answer]));
      expect(first.status).toBe('pass');
      const result = await h.send(rerun(snapshot(first)), [check('fresh-check'), answer]);
      const started = result.events.find(event => event.type === 'verification.started');
      expect(started?.verdict.criteria[0]).toMatchObject({id: first.criteria[0]!.id, status: 'unknown'});
      const verdict = outcome(result);
      expect(verdict.status).toBe('pass');
      expect(verdict.evidence.map(item => item.callId)).toEqual(['fresh-check']);
    },
    noFindings,
    {tools: ['exec_command'], commandNames: ['bun test tests/app.test.ts'], verification: {mode: 'strict'}},
  ),
);

function git(root: string, args: string[]) {
  const result = Bun.spawnSync(['git', ...args], {cwd: root});
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

test('proactive rerun without session writes uses the Git fallback and preserves its scoped diff', async () => {
  let workspace = '';
  let scans = 0;
  let diff: string | undefined;
  const readAllowed = (path: string) => path !== 'unrelated.ts';
  const redact = (text: string) => text;
  await withReviewer(
    async (h, reviews) => {
      workspace = h.workspace;
      git(workspace, ['init', '-q']);
      writeFileSync(join(workspace, 'app.ts'), 'export const status = "đã sửa";\n');
      writeFileSync(join(workspace, 'unrelated.ts'), 'other\n');
      const result = await h.send(rerun(snapshot(null)), [qa, answer]);
      expect(scans).toBe(1);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.changedPaths).toEqual(['app.ts']);
      expect(diff).toContain('diff -- file "app.ts"');
      expect(diff).toContain('+export const status = "đã sửa";');
      expect(diff).not.toContain('unrelated');
      expect(outcome(result).criteria.filter(c => c.binding)).toHaveLength(1);
    },
    async (request, signal) => {
      diff = await captureVerificationDiff(workspace, request.changedPaths ?? [], readAllowed, redact, 12_000, signal);
      return noFindings();
    },
    {
      verification: adaptiveAuto,
      verificationChangedPaths: () => {
        scans++;
        return captureVerificationChangedPaths(workspace, readAllowed, redact);
      },
    },
  )();
});

test('ordinary read-only Q&A neither scans uncommitted paths nor starts passive QA', async () => {
  let scans = 0;
  await withReviewer(
    async (h, reviews) => {
      git(h.workspace, ['init', '-q']);
      writeFileSync(join(h.workspace, 'app.ts'), 'uncommitted work\n');
      const result = await h.send('What is a loopback address?', [
        {text: 'A loopback address routes to the same machine.'},
      ]);
      expect(result.requests).toHaveLength(1);
      expect(JSON.stringify(result.requests[0]?.tools)).not.toContain('"name":"verify_qa"');
      expect(reviews).toHaveLength(0);
      expect(scans).toBe(0);
    },
    noFindings,
    {
      verification: adaptiveAuto,
      verificationChangedPaths: () => {
        scans++;
        return ['app.ts'];
      },
    },
  )();
});

test(
  'explicit proactive QA can obtain normalized fallback scope on a turn without writes',
  withReviewer(
    async (h, reviews) => {
      await h.send('Kiểm tra giao diện.', [qa, answer]);
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.changedPaths).toEqual(['src/app.ts']);
    },
    noFindings,
    {
      verificationChangedPaths: () => ['../escape.ts', './src/app.ts', 'src\\app.ts', 'secret.ts', '.git/config'],
      redactVerification: text => text.replaceAll('secret.ts', '[REDACTED]'),
    },
  ),
);

test('Git fallback enforces read policy, canonical paths, redaction, cancellation and the 64-path cap', async () => {
  const workspace = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-phase10-git-')));
  const allowed = (path: string) => path !== 'blocked.ts';
  const redact = (text: string) => text.replaceAll('secret-name', '[REDACTED]');
  try {
    expect(await captureVerificationChangedPaths(workspace, allowed, redact)).toEqual([]);
    git(workspace, ['init', '-q']);
    mkdirSync(join(workspace, 'src'));
    for (const path of ['src/app.ts', 'blocked.ts', 'secret-name.ts', 'invalid#name.ts']) {
      writeFileSync(join(workspace, path), 'content\n');
    }
    git(workspace, ['add', 'src/app.ts']);
    writeFileSync(join(workspace, 'src/app.ts'), 'updated\n');
    expect(await captureVerificationChangedPaths(workspace, allowed, redact)).toEqual(['src/app.ts']);
    expect(await captureVerificationChangedPaths(workspace, allowed, redact, AbortSignal.abort())).toEqual([]);
    for (let index = 0; index < 70; index++) writeFileSync(join(workspace, 'src', 'file-' + index + '.ts'), 'x\n');
    const paths = await captureVerificationChangedPaths(workspace, allowed, redact);
    expect(paths).toHaveLength(64);
    expect(new Set(paths).size).toBe(64);
    expect(paths.every(path => path.startsWith('src/'))).toBe(true);
  } finally {
    rmSync(workspace, {recursive: true, force: true});
  }
});

test.each(['readonly', 'legacy'] as const)(
  '%s explorer preserves Vietnamese fields and evidence syntax',
  async mode => {
    const secret = 'qa-redaction-fixture';
    const summary = 'Đã kiểm tra giao diện.';
    const finding = {
      scenario: 'Mở trang khi chưa đăng nhập',
      symptom: 'Nhãn đăng nhập bị che.',
      file: 'app.ts',
      line: 7,
      severity: 'advisory',
      evidenceId: 'qa-read-evidence',
    } as const;
    let steps = 0;
    const verifier = createExploratoryVerifier({
      redact: text => text.replaceAll(secret, '[REDACTED]'),
      tools: {
        descriptors: () => [
          {name: 'read', description: 'Read a file', inputSchema: {type: 'object'}, capability: 'fs.read'},
        ],
        async invoke() {
          return {
            status: 'ok',
            evidenceId: finding.evidenceId,
            verifiedFiles: [finding.file],
            content: 'Nhãn đăng nhập',
          };
        },
      },
      async *stream(request) {
        expect(request.instructions).toContain(
          "Write summary, scenario, and symptom in the same language as the user's requirements in the packet",
        );
        expect(request.instructions).toContain('Vietnamese');
        expect(request.instructions).toContain(
          'Keep JSON keys, enum values, workspace-relative file paths, and evidenceIds exact and verbatim.',
        );
        expect(request.messages[0]?.content).toContain('Kiểm tra nút đăng nhập.');
        if (++steps === 1) {
          yield {type: 'toolCallComplete', call: {id: 'read-app', name: 'read', input: {path: finding.file}}};
          yield {type: 'completed', finishReason: 'tool_calls', usage};
          return;
        }
        yield {
          type: 'textDelta',
          text: JSON.stringify({
            status: 'pass',
            summary: summary + ' ' + secret,
            evidenceIds: [finding.evidenceId],
            scenariosPlanned: 1,
            scenariosRun: 1,
            findings: [{...finding, symptom: finding.symptom + ' ' + secret}],
          }),
        };
        yield {type: 'completed', finishReason: 'stop', usage};
      },
    });
    const result = await verifier.review(
      {
        selection: {accountId: crypto.randomUUID(), modelId: 'fixture'},
        observationPacket: 'Kiểm tra nút đăng nhập.',
        budget: {maxSteps: 2, maxToolCalls: 2, maxTokens: 8_000, maxDurationMs: 5_000},
        ...(mode === 'legacy' ? {exploratory: true} : {qaMode: mode}),
      },
      new AbortController().signal,
    );
    expect(steps).toBe(2);
    const exploratory = result.exploratory;
    expect(exploratory).toMatchObject({status: 'pass', scenariosRun: 1, evidenceIds: [finding.evidenceId]});
    expect(exploratory?.summary).toContain(summary + ' [REDACTED]');
    const rendered = verificationReport(snapshot({...passing, exploratory}), 'md');
    expect(rendered).toContain(finding.scenario);
    expect(rendered).toContain(finding.symptom + ' [REDACTED]');
    expect(rendered).not.toContain(secret);
    if (mode === 'readonly') {
      expect(exploratory?.findings).toEqual([{...finding, symptom: finding.symptom + ' [REDACTED]'}]);
      expect(rendered).toContain('(app.ts:7 · evidence qa-read-evidence)');
    }
  },
);

test(
  'passive advisory findings reach the main agent in exactly one tool-free reply',
  withReviewer(async (h, reviews) => {
    const result = await h.send(task, [
      write,
      answer,
      {
        respond(request) {
          expect(hasEnabledTools(request)).toBe(false);
          const notice = noticeIn(request);
          expect(notice).toContain("same language as the user's request");
          expect(notice).toContain('Đã kiểm tra giao diện.');
          expect(notice).toContain('[advisory] Mở trang (app.ts:1): Nhãn hơi khó đọc.');
          return 'QA đã kiểm tra giao diện. Khi mở trang, nhãn hơi khó đọc (app.ts:1).';
        },
      },
    ]);
    expect(result.requests).toHaveLength(3);
    expect(reviews).toHaveLength(1);
    expect(outcome(result)).toMatchObject({stopReason: 'verified', budget: {corrections: 0}});
    expect(result.events).toContainEqual(
      expect.objectContaining({type: 'textDelta', text: expect.stringContaining('nhãn hơi khó đọc')}),
    );
  }),
);

test(
  'a passive reviewer throw records incomplete QA and prompts one localized reporting request',
  withReviewer(
    async (h, reviews) => {
      const result = await h.send(task, [
        write,
        answer,
        {
          respond(request) {
            expect(hasEnabledTools(request)).toBe(false);
            const notice = noticeIn(request);
            expect(notice).toContain('network, provider, or timeout error');
            expect(notice).toContain('/verify rerun');
            expect(notice).toContain("same language as the user's request");
            expect(notice).not.toContain('private provider error');
            return 'QA chưa hoàn tất do lỗi mạng. Dùng /verify rerun để thử lại.';
          },
        },
      ]);
      expect(result.requests).toHaveLength(3);
      expect(reviews).toHaveLength(1);
      expect(outcome(result).exploratory).toMatchObject({
        mode: 'readonly',
        status: 'unknown',
        scenariosRun: 0,
        evidenceIds: [],
      });
      expect(result.events).toContainEqual(
        expect.objectContaining({type: 'textDelta', text: expect.stringContaining('QA chưa hoàn tất')}),
      );
    },
    async () => {
      throw new Error('private provider error');
    },
  ),
);

test('the active CLI explorer surfaces provider failures so the stop hook can explain them', async () => {
  const verifier = createExploratoryVerifier({
    async *stream() {
      yield {type: 'started', requestId: 'qa-fixture'};
      throw new Error('Scripted provider disconnect');
    },
  });
  await withReviewer(async (h, reviews) => {
    const result = await h.send(task, [write, answer, {text: 'QA chưa hoàn tất. Dùng /verify rerun để thử lại.'}]);
    expect(reviews).toHaveLength(1);
    expect(outcome(result).exploratory?.summary).toContain('network, provider, or timeout error');
    expect(noticeIn(result.requests[2]!)).toContain('/verify rerun');
  }, verifier.review)();
});

test(
  'an optional QA report stream failure preserves the completed verdict',
  withReviewer(async (h, reviews) => {
    const result = await h.send(task, [
      write,
      answer,
      {
        respond() {
          return Response.json({error: {message: 'Scripted optional report failure'}}, {status: 422});
        },
      },
    ]);
    expect(result.requests).toHaveLength(3);
    expect(reviews).toHaveLength(1);
    expect(outcome(result)).toMatchObject({stopReason: 'verified', exploratory: advisory.exploratory});
  }),
);

test(
  'an optional QA report that reaches its output limit preserves the verdict without another request',
  withReviewer(async (h, reviews) => {
    const result = await h.send(task, [
      write,
      answer,
      {
        async respond() {
          const reply = chatReply({text: 'This optional report was clipped.'});
          return new Response((await reply.text()).replace('"finish_reason":"stop"', '"finish_reason":"length"'), {
            headers: reply.headers,
          });
        },
      },
    ]);
    expect(result.requests).toHaveLength(3);
    expect(reviews).toHaveLength(1);
    expect(outcome(result)).toMatchObject({stopReason: 'verified', exploratory: advisory.exploratory});
  }),
);

test(
  'proactive QA already delivered in this generation needs no additional report',
  withReviewer(async (h, reviews) => {
    const result = await h.send(task, [write, qa, answer]);
    expect(result.requests).toHaveLength(3);
    expect(reviews).toHaveLength(1);
    expect(result.tools.at(-1)?.content).toContain("in the user's language");
    expect(outcome(result).exploratory?.findings).toEqual(advisory.exploratory.findings);
  }),
);

test(
  'a zero correction-round limit skips the optional report',
  withReviewer(
    async (h, reviews) => {
      const result = await h.send(task, [write, answer]);
      expect(result.requests).toHaveLength(2);
      expect(reviews).toHaveLength(1);
      expect(outcome(result).exploratory?.findings).toEqual(advisory.exploratory.findings);
    },
    undefined,
    {verification: {mode: 'adaptive', qaSubagent: 'readonly', maxCorrectionRounds: 0}},
  ),
);

test.each(['not started', 'no observations'] as const)(
  'ordinary QA with %s does not request a transport-error report',
  kind =>
    withReviewer(
      async (h, reviews) => {
        const result = await h.send(task, [write, answer]);
        expect(result.requests).toHaveLength(2);
        expect(reviews).toHaveLength(1);
      },
      async () =>
        kind === 'not started'
          ? {usage, started: false}
          : {
              usage,
              exploratory: {...advisory.exploratory, status: 'unknown', scenariosRun: 0, findings: []},
            },
    )(),
);
