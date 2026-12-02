import {expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {
  BackgroundTask,
  ToolDescriptor,
  VerificationProbe,
  VerificationQaBrowser,
  VerificationReviewRequest,
  VerificationReviewerPort,
} from '@cosmew/contracts';
import {
  createExploratoryVerifier,
  isAllowedQaBrowserNavigateUrl,
} from '../../apps/cli/src/bootstrap/verification-explorer';
import {makeHarness} from '../fixtures/context-integrity';

const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-r01-qa-evidence-')));
const probe = {
  kind: 'browser',
  target: {server: 'qa', tool: 'mcp__qa__browser_snapshot', origin: 'http://localhost:3000'},
  observation: {action: 'snapshot', observed: true, urlConfirmed: true},
  digest: 'a'.repeat(64),
  excerpt: 'The requested UI is visible.',
} satisfies VerificationProbe;
const usage = {inputTokens: 10, outputTokens: 5, costUSD: 0};

test('whole-message continuation nudges do not create requirements', async () => {
  const root = scratch();
  const h = makeHarness(root, {verification: {mode: 'strict', maxCorrectionRounds: 0}});
  try {
    for (const prompt of [
      '  TIẾP?! ',
      'Tieesp.',
      'tiếp đi',
      'tiếp tục',
      'làm tiếp',
      'chạy tiếp',
      'oke',
      'OKAY',
      'ừ',
      'uh',
      'được',
      'duoc',
      'rồi',
      'xong chưa?',
      'continue',
      'proceed',
      'go on',
      'Keep Going!',
      'next',
      'resume',
      'yes',
      'yep',
      'sure',
      'go ahead',
      'do it',
    ]) {
      await h.send(prompt, [{text: 'Acknowledged.'}]);
      expect(h.verification()?.criteria.some(criterion => criterion.binding)).toBe(false);
    }
    for (const prompt of ['tiếp tục sửa src/a.ts', 'continue and run npm test', 'continue `npm test`', '/continue']) {
      await h.send(prompt, [{text: 'Acknowledged.'}]);
      expect(h.verification()?.criteria.some(criterion => criterion.binding && criterion.text.includes(prompt))).toBe(
        true,
      );
    }
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test.each(['pass', 'unattested', 'uncited', 'error', 'not-observed', 'blocking', 'off'] as const)(
  'prose-only criteria use current successful and cited runtime attestations (%s)',
  async scenario => {
    const root = scratch();
    let reviews = 0;
    const h = makeHarness(root, {
      verification: {mode: 'strict', maxCorrectionRounds: 0, qaSubagent: scenario === 'off' ? 'off' : 'interactive'},
      reviewer: {
        async review(request) {
          reviews++;
          if (scenario !== 'unattested') {
            request.onProbe?.(
              crypto.randomUUID(),
              scenario === 'not-observed' ? {...probe, observation: {...probe.observation, observed: false}} : probe,
              scenario === 'error' ? 'error' : 'ok',
            );
          }
          return {
            usage,
            exploratory: {
              status: 'pass',
              scenariosPlanned: 1,
              scenariosRun: 1,
              summary: 'The product behavior was checked.',
              evidenceIds: scenario === 'uncited' ? ['read-digest'] : [probe.digest],
              findings:
                scenario === 'blocking'
                  ? [
                      {
                        scenario: 'Other input',
                        symptom: 'The product crashes.',
                        severity: 'blocking',
                        evidenceId: probe.digest,
                      },
                    ]
                  : [],
            },
          };
        },
      },
    });
    try {
      await h.send('Explain the new checkout flow in a friendly tone.', [{text: 'The checkout is friendly.'}]);
      const verdict = h.verification()!;
      expect(reviews).toBe(scenario === 'off' ? 0 : 1);
      expect(verdict.criteria[0]?.status).toBe(scenario === 'pass' ? 'pass' : 'unknown');
      if (scenario === 'pass') {
        expect(verdict.criteria[0]?.reason).toBe(
          `Verified by QA Subagent with fresh host probe evidence (${probe.digest}).`,
        );
        expect(verdict.criteria[0]?.evidenceIds).toEqual([probe.digest]);
        expect(verdict.evidence).toContainEqual(
          expect.objectContaining({
            id: probe.digest,
            kind: 'probe',
            stale: false,
            generation: verdict.generation,
            probe,
          }),
        );
      }
    } finally {
      h.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test('a later write invalidates a cited QA runtime receipt even when the reviewer cites it again', async () => {
  const root = scratch();
  let reviews = 0;
  const h = makeHarness(root, {
    tools: ['write'],
    verification: {mode: 'strict', qaSubagent: 'interactive', maxCorrectionRounds: 1},
    correctionReplies: [
      {id: 'fix', name: 'write', input: {path: 'page.ts', content: 'export const fixed = true;'}},
      {text: 'Corrected the page.'},
    ],
    reviewer: {
      async review(request) {
        if (++reviews === 1) request.onProbe?.(crypto.randomUUID(), probe, 'ok');
        return {
          usage,
          exploratory: {
            status: 'pass',
            scenariosPlanned: 1,
            scenariosRun: 1,
            summary: 'QA checked the page.',
            evidenceIds: [probe.digest],
          },
        };
      },
    },
  });
  try {
    // Give the prose criterion its own span. The unmet HTTP check is owned by QA and drives the correction.
    const result = await h.send('- Make the dashboard feel welcoming.\n- GET `/health` returns 200.', [
      {text: 'Updated the dashboard.'},
    ]);
    expect(reviews).toBe(2);
    const correction = result.events.find(event => event.type === 'verification.updated' && event.continuing);
    if (correction?.type !== 'verification.updated') throw new Error('Expected a correction after the runtime gap.');
    const prose = correction.verdict.criteria.find(criterion => criterion.text.includes('feel welcoming'));
    expect(prose).toMatchObject({status: 'pass', evidenceIds: [probe.digest]});
    expect(result.tools).toContainEqual(expect.objectContaining({name: 'write', status: 'ok'}));
    const final = h.verification()!;
    expect(final.generation).toBeGreaterThan(correction.verdict.generation);
    expect(final.exploratory?.evidenceIds).toEqual([probe.digest]);
    expect(final.criteria.find(criterion => criterion.id === prose?.id)).toMatchObject({
      status: 'unknown',
      evidenceIds: [],
    });
    expect(final.evidence.some(evidence => evidence.id === probe.digest)).toBe(false);
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('live QA receives only bounded loopback URLs from running owned tasks and the configured browser origin', async () => {
  const root = scratch();
  const task = (id: string, outputTail: string, status: BackgroundTask['status'] = 'running'): BackgroundTask => ({
    id,
    kind: 'shell',
    description: 'serve',
    status,
    startedAt: new Date(0).toISOString(),
    outputTail,
  });
  const qaBrowser = {baseUrl: 'https://preview.example.test/dashboard', engine: 'chromium', headless: true} as const;
  let review: VerificationReviewRequest | undefined;
  const reviewer: VerificationReviewerPort = {
    async review(input) {
      review = input;
      return {
        usage,
        exploratory: {
          status: 'unknown',
          scenariosPlanned: 0,
          scenariosRun: 0,
          summary: 'No checks yet.',
          evidenceIds: [],
        },
      };
    },
  };
  const h = makeHarness(root, {
    tools: ['exec_command'],
    commandRuntime: () => ({
      id: 'qa-discovery-fixture',
      label: 'QA discovery fixture',
      availability: () => ({ok: true}),
      async run() {
        throw new Error('URL discovery must not start processes');
      },
      backgroundTasks: () => [
        task(
          'ours',
          '➜  Local: http://localhost:3000/demo?token=kept-out (ready)\nListening on http://127.0.0.1:4000\nServer: http://example.test/',
        ),
        task('unowned', 'Local: http://localhost:4444'),
        task('finished', 'Local: http://localhost:5555', 'done'),
      ],
      verificationTask: id => (id === 'unowned' ? undefined : {cwd: root, processId: 1, startedAt: 1}),
    }),
    verification: {mode: 'strict', qaSubagent: 'interactive', maxCorrectionRounds: 0, qaBrowser},
    reviewer,
  });
  try {
    writeFileSync(join(h.workspace, 'package.json'), '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"^6"}}');
    const result = await h.send('Make the landing page feel welcoming.', [{text: 'Done.'}]);
    expect(review?.qaBrowser).toEqual(qaBrowser);
    expect(review?.liveServerUrls).toEqual(['http://localhost:3000/demo', 'http://127.0.0.1:4000/']);
    expect(review?.allowedBrowserOrigins).toEqual([
      'https://preview.example.test',
      'http://localhost:3000',
      'http://127.0.0.1:4000',
    ]);
    expect(JSON.stringify(result.requests)).toContain(
      'Keep a loopback dev/preview server running as a background task',
    );
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('interactive reviewer receives the browser packet and only the selected browser descriptors', async () => {
  const qaBrowser: VerificationQaBrowser = {
    server: 'qa',
    engine: 'chrome',
    headless: false,
    baseUrl: 'https://preview.example.test/app',
    viewports: [
      {width: 1024, height: 720},
      {width: 390, height: 844},
    ],
    executablePath: '/private/browser',
    cdpEndpoint: 'ws://localhost:9000/private',
  };
  const descriptor = (name: string): ToolDescriptor => ({
    name,
    description: 'QA observer',
    capability: 'mcp.call',
    inputSchema: {type: 'object'},
  });
  const browser = descriptor('mcp__qa__browser_navigate');
  const other = descriptor('mcp__other__browser_snapshot');
  const verifier = createExploratoryVerifier({
    async *stream(request) {
      expect(request.tools?.map(tool => tool.name)).toEqual([browser.name]);
      const packet = request.messages[0]?.content;
      expect(packet).toContain('"engine":"chrome","headless":false,"viewports":"1024x720, 390x844"');
      expect(packet).toContain('https://preview.example.test/app');
      expect(packet).toContain('http://localhost:3000/');
      expect(packet).toContain('browser_resize or resize_page');
      expect(packet).toContain('console and network errors');
      expect(packet).not.toContain('/private/browser');
      expect(packet).not.toContain('9000/private');
      yield {
        type: 'textDelta',
        text: JSON.stringify({status: 'unknown', summary: 'No scenarios run.', evidenceIds: []}),
      };
      yield {type: 'completed', finishReason: 'stop', usage};
    },
    tools: {
      descriptors: () => [browser, other, descriptor('mcp__qa__browser_evaluate')],
      async invoke() {
        throw new Error('Unexpected invocation');
      },
    },
  });
  const result = await verifier.review(
    {
      selection: {accountId: crypto.randomUUID(), modelId: 'fixture'},
      observationPacket: 'Inspect the landing page',
      budget: {maxSteps: 3, maxToolCalls: 4, maxTokens: 8000, maxDurationMs: 10_000},
      qaMode: 'interactive',
      qaBrowser,
      liveServerUrls: ['http://localhost:3000/', 'https://not-loopback.test/', 'http://user@localhost/'],
      allowedBrowserOrigins: ['https://preview.example.test'],
    },
    new AbortController().signal,
  );
  expect(result.exploratory?.status).toBe('unknown');
  expect(isAllowedQaBrowserNavigateUrl({url: qaBrowser.baseUrl}, ['https://preview.example.test'])).toBe(true);
  expect(
    isAllowedQaBrowserNavigateUrl({url: 'https://user@preview.example.test/app'}, ['https://preview.example.test']),
  ).toBe(false);
});
