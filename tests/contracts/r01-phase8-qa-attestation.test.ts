import {expect, test} from 'bun:test';
import {existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {
  BackgroundTask,
  ToolDescriptor,
  VerificationProbe,
  VerificationQaBrowser,
  VerificationReviewRequest,
  VerificationReviewerPort,
  VerificationSettings,
} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {
  createExploratoryVerifier,
  isAllowedQaBrowserNavigateUrl,
} from '../../apps/cli/src/bootstrap/verification-explorer';
import {makeHarness} from '../fixtures/context-integrity';
import {sandboxConfig} from '../sandbox-config';

const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-r01-qa-evidence-')));
const probe = {
  kind: 'browser',
  target: {server: 'qa', tool: 'mcp__qa__browser_snapshot', origin: 'http://localhost:3000'},
  observation: {action: 'snapshot', observed: true, urlConfirmed: true},
  digest: 'a'.repeat(64),
  excerpt: 'The requested UI is visible.',
} satisfies VerificationProbe;
const usage = {inputTokens: 10, outputTokens: 5, costUSD: 0};
const navigate = 'mcp__playwright__browser_navigate';
const snapshot = 'mcp__playwright__browser_snapshot';
const browserTools = () =>
  [navigate, snapshot].map(name => ({name, description: name, inputSchema: {type: 'object'}, identity: 'playwright'}));
const writeDashboard = (content: string) => ({id: content, name: 'write', input: {path: 'dashboard.ts', content}});

test.each(['adaptive', 'strict'] as const)(
  '%s automatically isolates browser QA, corrects blocking findings, and attests prose from fresh observations',
  async mode => {
    const root = scratch();
    const url = 'http://localhost:3000/dashboard';
    const adapterCalls: string[] = [];
    const reviews: VerificationReviewRequest[] = [];
    const packets: string[] = [];
    const qaTools: string[][] = [];
    let observedUrl: string | undefined;
    const mcp = {
      tools: browserTools,
      async call(name: string, input: Record<string, unknown>) {
        adapterCalls.push(name);
        if (name === navigate && typeof input.url === 'string') observedUrl = input.url;
        const content = readFileSync(join(h.workspace, 'dashboard.ts'), 'utf8');
        const heading = content.includes('Welcome') ? 'Welcome' : 'Unavailable';
        return `- Page URL: ${observedUrl}\n### Snapshot\n- heading: ${heading}`;
      },
    };
    const explorer = createExploratoryVerifier({
      async *stream(request) {
        const observation = request.messages.find(message => message.toolName === snapshot)?.content;
        if (!observation) {
          packets.push(request.messages[0]?.content ?? '');
          qaTools.push(request.tools?.map(tool => tool.name) ?? []);
          yield {type: 'toolCallComplete', call: {id: 'navigate', name: navigate, input: {url}}};
          yield {type: 'toolCallComplete', call: {id: 'snapshot', name: snapshot, input: {}}};
        } else {
          const evidenceId = /evidenceId: ([0-9a-f]{64})/.exec(observation)?.[1];
          const failed = observation.includes('Unavailable');
          yield {
            type: 'textDelta',
            text: JSON.stringify({
              status: failed ? 'fail' : 'pass',
              summary: 'QA observed the dashboard.',
              evidenceIds: [evidenceId],
              findings: failed
                ? [
                    {
                      scenario: 'Open the dashboard',
                      symptom: 'The dashboard is unavailable.',
                      severity: 'blocking',
                      evidenceId,
                    },
                  ]
                : [],
            }),
          };
        }
        yield {type: 'completed', finishReason: observation ? 'stop' : 'tool_calls', usage};
      },
      tools: {
        descriptors: () => dispatcher.verificationMcpDescriptors(),
        async invoke(call, signal) {
          const result = await dispatcher.invoke(call, signal, undefined, undefined, {propose: async () => false});
          return {status: result.status, content: result.content, probe: result.verification?.probe};
        },
      },
    });
    const h = makeHarness(root, {
      tools: ['write', navigate, snapshot],
      verification: {mode, maxCorrectionRounds: 1},
      mcp,
      correctionReplies: [writeDashboard('export const heading = "Welcome";'), {text: 'Fixed the dashboard.'}],
      reviewer: {
        async review(request, signal) {
          reviews.push(request);
          return await explorer.review(request, signal);
        },
      },
    });
    const dispatcher = new ToolDispatcher({
      workspace: new WorkspaceRoot(h.workspace),
      grants: new SessionGrants(),
      sandbox: () => sandboxConfig({enabled: false}),
      sessionId: () => h.id,
      approve: async () => 'once',
      redact: text => text,
      mcp,
    });
    try {
      const result = await h.send('Make the dashboard feel welcoming.', [
        writeDashboard('export const heading = "Unavailable";'),
        {text: 'Updated the dashboard.'},
      ]);
      expect(reviews.map(({qaMode, changedPaths}) => ({qaMode, changedPaths}))).toEqual(
        Array(2).fill({qaMode: 'interactive', changedPaths: ['dashboard.ts']}),
      );
      expect(reviews[0]?.budget).toMatchObject({maxSteps: 8, maxToolCalls: 16});
      expect(qaTools).toEqual([
        [navigate, snapshot],
        [navigate, snapshot],
      ]);
      expect(adapterCalls).toEqual([navigate, snapshot, navigate, snapshot]);
      expect(packets).toHaveLength(2);
      for (const packet of packets) expect(packet).toContain('"viewports":"1280x800, 390x844"');
      for (const request of result.requests) {
        const names = (request.tools as {function: {name: string}}[] | undefined)?.map(tool => tool.function.name);
        expect(names).not.toContain(navigate);
        expect(names).not.toContain(snapshot);
      }
      const correction = result.events.find(event => event.type === 'verification.updated' && event.continuing);
      expect(correction).toMatchObject({
        verdict: {
          status: 'fail',
          exploratory: {mode: 'interactive', blocking: true, findings: [{severity: 'blocking'}]},
        },
      });
      const verdict = h.verification()!;
      expect(verdict).toMatchObject({
        status: 'pass',
        budget: {corrections: 1},
        exploratory: {mode: 'interactive', blocking: true, status: 'pass'},
        criteria: [{status: 'pass', reason: expect.stringContaining('with fresh host probe evidence')}],
      });
      expect(verdict.evidence).toContainEqual(
        expect.objectContaining({
          id: verdict.criteria[0]?.evidenceIds[0],
          generation: verdict.generation,
          stale: false,
          probe: expect.objectContaining({kind: 'browser', observation: expect.objectContaining({action: 'snapshot'})}),
        }),
      );
    } finally {
      h.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test.each([
  ['browser', 'Web page `http://localhost:3000/dashboard` shows `Welcome`.'],
  ['desktop', 'Desktop window `Settings` shows `Dark mode`.'],
  ['mobile', 'Mobile app `Shop` shows `Checkout`.'],
] as const)('a %s criterion activates QA even without an adapter or a workspace write', async (kind, prompt) => {
  const root = scratch();
  const reviews: VerificationReviewRequest[] = [];
  const h = makeHarness(root, {
    tools: ['write'],
    verification: {mode: 'adaptive', maxCorrectionRounds: 0},
    reviewer: {
      async review(request) {
        reviews.push(request);
        return {usage};
      },
    },
  });
  try {
    await h.send(prompt, [{text: 'The runtime needs checking.'}]);
    expect(h.verification()?.criteria[0]?.runtime?.kind).toBe(kind);
    expect(reviews).toEqual([
      expect.objectContaining({
        qaMode: 'interactive',
        changedPaths: [],
        budget: expect.objectContaining({maxSteps: 8, maxToolCalls: 16}),
      }),
    ]);
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test.each(['browser configuration', 'late loopback server'] as const)(
  '%s alone activates interactive QA',
  async capability => {
    const root = scratch();
    const url = 'http://localhost:3000/';
    const qaBrowser = capability === 'browser configuration' ? {baseUrl: url} : undefined;
    const reviews: VerificationReviewRequest[] = [];
    const h = makeHarness(root, {
      tools: ['write', 'exec_command'],
      verification: {mode: 'strict', maxCorrectionRounds: 0, qaBrowser},
      commandRuntime: workspace => ({
        id: 'qa-loopback-fixture',
        label: 'QA loopback fixture',
        availability: () => ({ok: true}),
        async run() {
          throw new Error('URL discovery must not start processes');
        },
        backgroundTasks: () =>
          !qaBrowser && existsSync(join(workspace, 'dashboard.ts'))
            ? [
                {
                  id: 'server',
                  kind: 'shell',
                  description: 'serve',
                  status: 'running',
                  startedAt: new Date(0).toISOString(),
                  outputTail: `Listening on ${url}`,
                },
              ]
            : [],
        verificationTask: () => ({cwd: workspace, processId: 1, startedAt: 1}),
      }),
      reviewer: {
        async review(request) {
          reviews.push(request);
          return {usage};
        },
      },
    });
    try {
      await h.send('Make the dashboard feel welcoming.', [
        writeDashboard('export const heading = "Welcome";'),
        {text: 'Updated the dashboard.'},
      ]);
      expect(reviews).toEqual([
        expect.objectContaining({
          qaMode: 'interactive',
          budget: expect.objectContaining({maxSteps: 8, maxToolCalls: 16}),
          ...(qaBrowser ? {qaBrowser} : {liveServerUrls: [url]}),
        }),
      ]);
    } finally {
      h.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

test.each([
  {label: 'read-only Q&A', settings: {mode: 'adaptive'}, readOnly: true},
  {label: 'explicit QA off', settings: {mode: 'adaptive', qaSubagent: 'off', exploratory: true}},
  {label: 'explicit exploratory false', settings: {mode: 'adaptive', exploratory: false}},
  {label: 'Light mode', settings: {mode: 'light'}},
  {label: 'no interactive capabilities', settings: {mode: 'adaptive'}, noBrowser: true},
] satisfies {label: string; settings: VerificationSettings; readOnly?: boolean; noBrowser?: boolean}[])(
  '$label makes no automatic QA request',
  async ({settings, readOnly, noBrowser}) => {
    const root = scratch();
    let reviews = 0;
    const h = makeHarness(root, {
      tools: ['write', navigate, snapshot],
      verification: {...settings, maxCorrectionRounds: 0},
      mcp: noBrowser
        ? undefined
        : {
            tools: browserTools,
            async call() {
              throw new Error('Unexpected browser probe');
            },
          },
      reviewer: {
        async review() {
          reviews++;
          return {usage};
        },
      },
    });
    try {
      const done = {text: 'The dashboard welcomes users.'};
      const result = await h.send(
        readOnly ? 'What is the dashboard for?' : 'Make the dashboard feel welcoming.',
        readOnly ? [done] : [writeDashboard('export const heading = "Welcome";'), done],
      );
      expect(reviews).toBe(0);
      expect(result.requests).toHaveLength(readOnly ? 1 : 2);
      expect(h.verification()?.exploratory).toBeUndefined();
    } finally {
      h.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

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
