import {expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {
  BackgroundTask,
  ModelEvent,
  ToolDescriptor,
  VerificationProbe,
  VerificationQaBrowser,
  VerificationReviewRequest,
  VerificationReviewerPort,
  VerificationSettings,
  VerificationQaFinding,
} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot, detectProductSurface} from '@cosmew/workspace';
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
const secret = 'fixture-qa-secret';
const redactVerification = (text: string) => text.replaceAll(secret, '[REDACTED]');
const hostStatus = (events: ModelEvent[]) =>
  events
    .flatMap(event => (event.type === 'textDelta' && event.source === 'host-verification' ? [event.text] : []))
    .join('');

test.each([
  'server starts',
  'server stays down',
  'no writes',
  'no shell tool',
  'budget exhausted',
  'no correction rounds',
  'failed mechanical check',
  'configured URL',
  'declared URL',
  'command denied',
  'write denied',
] as const)('interactive web QA server bootstrap: %s', async scenario => {
  const root = scratch();
  const reviews: VerificationReviewRequest[] = [];
  let running = false;
  const url = 'http://localhost:3000/';
  const sessionId = crypto.randomUUID();
  const bootstrap = scenario === 'server starts' || scenario === 'server stays down';
  const shell = {id: 'launch-server', name: 'exec_command', input: {cmd: 'bun run dev', workdir: 'cosmew'}};
  const done = {text: 'Updated the dashboard.'};
  const h = makeHarness(root, {
    tools: ['write', navigate, ...(scenario === 'no shell tool' ? [] : ['exec_command'])],
    verificationSurface: workspace => () => detectProductSurface(workspace),
    redactVerification,
    verification: {
      mode: 'adaptive',
      maxCorrectionRounds: scenario === 'no correction rounds' ? 0 : 2,
      ...(scenario === 'budget exhausted' ? {budget: {maxToolCalls: 0}} : {}),
      ...(scenario === 'configured URL' ? {qaBrowser: {baseUrl: url}} : {}),
    },
    approve: async request =>
      (scenario === 'command denied' && request.capability === 'process.execute') ||
      (scenario === 'write denied' && request.target.endsWith('denied.ts'))
        ? 'deny'
        : 'once',
    mcp: {
      tools: browserTools,
      async call() {
        throw new Error('Browser calls belong to QA.');
      },
    },
    correctionReplies: round => {
      expect(round).toBe(1);
      if (scenario === 'declared URL') {
        expect(reviews[0]?.allowedBrowserOrigins).toEqual(['http://localhost:3000']);
        return [{text: 'The browser check could not be completed.'}];
      }
      expect(reviews).toHaveLength(0);
      if (scenario === 'failed mechanical check')
        return [{id: 'recheck', name: 'exec_command', input: {cmd: 'bun test'}}, done];
      expect(bootstrap).toBe(true);
      return scenario === 'server starts' ? [shell, {text: 'The dev server is ready.'}] : [{text: 'No dev server.'}];
    },
    commandRuntime: workspace => ({
      id: 'qa-bootstrap-fixture',
      label: 'QA bootstrap fixture',
      availability: () => ({ok: true}),
      capabilities: () => ({
        modes: ['danger-full-access'],
        network: true,
        tty: false,
        unsandboxed: true,
        shells: ['bash'],
        tools: ['bun'],
      }),
      async run(request) {
        if (request.command === 'bun run dev') {
          running = true;
          return {
            kind: 'running',
            exitCode: null,
            signal: null,
            output: `Listening on ${url}`,
            sessionId,
            omittedBytes: 0,
            durationMs: 1,
          };
        }
        return {kind: 'exited', exitCode: 1, signal: null, output: 'Failed tests.', omittedBytes: 0, durationMs: 1};
      },
      backgroundTasks: () =>
        running
          ? [
              {
                id: sessionId,
                kind: 'shell',
                description: 'serve',
                status: 'running',
                startedAt: new Date(0).toISOString(),
                outputTail: `Listening on ${url}`,
              },
            ]
          : [],
      verificationTask: id => (running && id === sessionId ? {cwd: workspace, processId: 1, startedAt: 1} : undefined),
    }),
    reviewer: {
      async review(request) {
        reviews.push(request);
        return {
          usage,
          exploratory: {
            status: 'unknown',
            scenariosPlanned: 0,
            scenariosRun: 0,
            summary: 'No browser observations.',
            evidenceIds: [],
          },
        };
      },
    },
  });
  try {
    mkdirSync(join(h.workspace, 'cosmew'));
    writeFileSync(
      join(h.workspace, 'cosmew/package.json'),
      JSON.stringify({dependencies: {next: '*'}, scripts: {dev: 'next dev', start: `next start --token ${secret}`}}),
    );
    const write = writeDashboard('export const heading = "Welcome";');
    const prompt =
      scenario === 'declared URL'
        ? 'Web page `http://localhost:3000/` shows `Welcome`.'
        : scenario === 'failed mechanical check'
          ? 'Run `bun test`.'
          : 'Make the dashboard feel welcoming.';
    const extra =
      scenario === 'command denied' || scenario === 'failed mechanical check'
        ? [{id: 'check', name: 'exec_command', input: {cmd: 'bun test'}}]
        : scenario === 'write denied'
          ? [{id: 'denied', name: 'write', input: {path: 'denied.ts', content: ''}}]
          : [];
    const result = await h.send(prompt, scenario === 'no writes' ? [done] : [write, ...extra, done]);
    const updates = result.events.filter(event => event.type === 'verification.updated' && event.continuing);
    expect(updates).toHaveLength(
      Number(bootstrap || scenario === 'failed mechanical check' || scenario === 'declared URL'),
    );
    if (bootstrap) {
      expect(JSON.stringify(result.requests[2]?.messages)).toContain(
        'no loopback dev/preview server is currently running',
      );
      expect(JSON.stringify(result.requests[2]?.messages)).toContain('cosmew/package.json scripts.dev: next dev');
      expect(JSON.stringify(result.requests[2]?.messages)).toContain('scripts.start: next start --token [REDACTED]');
      expect(h.verification()?.correctionRounds).toBe(1);
      if (scenario === 'server starts')
        expect(result.tools.at(-1)).toMatchObject({name: 'exec_command', status: 'ok', sessionId});
    } else {
      expect(JSON.stringify(result.requests)).not.toContain('no loopback dev/preview server is currently running');
    }
    expect(JSON.stringify(result.requests)).not.toContain(secret);
    if (scenario === 'no writes') expect(result.requests).toHaveLength(1);
    if (scenario === 'command denied' || scenario === 'write denied')
      expect(result.tools.some(tool => tool.status === 'denied')).toBe(true);
    if (scenario === 'failed mechanical check') {
      expect(updates[0]).toMatchObject({verdict: {status: 'fail', criteria: [{status: 'fail'}]}});
    }
    if (scenario === 'no writes' || scenario === 'failed mechanical check') expect(reviews).toHaveLength(0);
    else {
      expect(reviews).toHaveLength(1);
      expect(reviews[0]?.liveServerUrls).toEqual(scenario === 'server starts' ? [url] : undefined);
    }
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('a web UI edit adds the server reminder when no surface profile is available', async () => {
  const root = scratch();
  const h = makeHarness(root, {
    tools: ['write'],
    verification: {mode: 'adaptive', qaSubagent: 'interactive'},
    reviewer: {
      async review() {
        return {usage};
      },
    },
  });
  try {
    const result = await h.send('Edit Page.tsx', [
      {id: 'write-ui', name: 'write', input: {path: 'Page.tsx', content: 'export const Page = () => <main />;'}},
      {text: 'Updated the page.'},
    ]);
    const reminder = 'Keep a loopback dev/preview server running as a background task';
    expect(JSON.stringify(result.requests[0]?.messages)).not.toContain(reminder);
    expect(JSON.stringify(result.requests[1]?.messages)).toContain(reminder);
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test('an attested static rollback defect reopens the turn and the corrected code passes QA', async () => {
  const root = scratch();
  const path = 'src/checkout.ts';
  const write = (id: string, action: string) => ({
    id,
    name: 'write',
    input: {path, content: `export async function recover(tx: Transaction) {\n  await tx.${action}();\n}\n`},
  });
  let reviews = 0;
  const reviewer = createExploratoryVerifier({
    async *stream(request) {
      const read = request.messages.find(message => message.role === 'tool');
      if (!read) {
        reviews++;
        expect(request.instructions).toContain('incorrect transaction or rollback behavior');
        expect(request.instructions).toContain('set status to "fail"');
        yield {type: 'toolCallComplete', call: {id: 'inspect-checkout', name: 'read', input: {path}}};
      } else {
        const broken = read.content.includes('await tx.commit()');
        if (!broken) expect(read.content).toContain('await tx.rollback()');
        yield {
          type: 'textDelta',
          text: JSON.stringify({
            status: broken ? 'fail' : 'pass',
            summary: broken ? 'The error path commits the transaction.' : 'The error path rolls back the transaction.',
            evidenceIds: [],
            scenariosPlanned: 1,
            scenariosRun: 1,
            findings: broken
              ? [
                  {
                    scenario: 'Write fails',
                    severity: 'blocking',
                    file: path,
                    line: 2,
                    symptom: 'Partial checkout changes are committed.',
                  },
                ]
              : [],
          }),
        };
      }
      yield {type: 'completed', finishReason: read ? 'stop' : 'tool_calls', usage};
    },
    tools: {
      descriptors: () => dispatcher.descriptors().filter(tool => tool.name === 'read'),
      async invoke(call, signal) {
        const result = await dispatcher.invoke(call, signal, undefined, undefined, {
          propose: async () => false,
          qaReadPaths: true,
        });
        return {status: result.status, content: result.content, verifiedFiles: result.verification?.readPaths};
      },
    },
  });
  const h = makeHarness(root, {
    tools: ['write'],
    verification: {mode: 'strict', qaSubagent: 'interactive', maxCorrectionRounds: 1},
    correctionReplies: [write('repair', 'rollback'), {text: 'Fixed the rollback.'}],
    reviewer,
  });
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(h.workspace),
    grants: new SessionGrants(),
    approve: async () => 'once',
    redact: text => text,
  });
  try {
    mkdirSync(join(h.workspace, 'src'));
    const result = await h.send('Edit src/checkout.ts', [write('initial', 'commit'), {text: 'Updated checkout.'}]);
    expect(reviews).toBe(2);
    expect(result.events.find(event => event.type === 'verification.updated' && event.continuing)).toMatchObject({
      verdict: {status: 'fail', exploratory: {findings: [{severity: 'blocking', file: path, line: 2}]}},
    });
    expect(JSON.stringify(result.requests[2]?.messages)).toContain('Partial checkout changes are committed.');
    expect(h.verification()).toMatchObject({
      status: 'pass',
      correctionRounds: 1,
      exploratory: {status: 'pass', scenariosRun: 1, findings: []},
    });
    expect(hostStatus(result.events).trim()).not.toContain('\n');
  } finally {
    h.close();
    rmSync(root, {recursive: true, force: true});
  }
});

test.each(['blocking', 'advisory', 'incomplete', 'pass'] as const)(
  'transcript renders structured host QA status for %s',
  async outcome => {
    const root = scratch();
    const path = 'dashboard.ts';
    const findings: VerificationQaFinding[] = Array.from({length: 6}, (_, index) => ({
      severity: index === 0 && outcome === 'blocking' ? 'blocking' : 'advisory',
      scenario: index === 0 ? 'Order\ncheckout' : `Scenario ${index}`,
      symptom: index === 0 ? `Pending\u202e order\u2028 leaked. ${secret}` : 'Polish the button.',
      file: path,
      line: 1,
      ...(index === 0 ? {evidenceId: probe.digest} : {}),
    }));
    const h = makeHarness(root, {
      tools: ['write'],
      redactVerification,
      verification: {mode: 'strict', qaSubagent: 'interactive', maxCorrectionRounds: 0},
      reviewer: {
        async review() {
          return {
            usage,
            verifiedReadFiles: [path],
            exploratory: {
              status: outcome === 'blocking' ? 'fail' : outcome === 'incomplete' ? 'unknown' : 'pass',
              scenariosPlanned: 1,
              scenariosRun: outcome === 'incomplete' ? 0 : 1,
              summary: outcome === 'incomplete' ? 'No server was available.' : 'QA checked the change.',
              evidenceIds: [probe.digest],
              findings: outcome === 'blocking' || outcome === 'advisory' ? findings : [],
            },
          };
        },
      },
    });
    try {
      const result = await h.send('Edit dashboard.ts', [
        writeDashboard('export const heading = "Welcome";'),
        {text: 'Done.'},
      ]);
      const lines = hostStatus(result.events).trim().split('\n');
      if (outcome === 'blocking' || outcome === 'advisory') {
        expect(lines).toHaveLength(7);
        expect(lines[0]).toStartWith(outcome === 'blocking' ? 'QA Subagent blocked — ' : '✔ Verified: ');
        expect(lines[1]).toBe(
          outcome === 'blocking' ? 'QA findings (1 blocking, 5 advisory):' : 'QA findings (0 blocking, 6 advisory):',
        );
        expect(lines[2]).toBe(
          `- [${outcome}] Order checkout (dashboard.ts:1 | evidence ${probe.digest}): Pending order leaked. [REDACTED]`,
        );
        expect(lines[6]).toBe('- [advisory] Scenario 4 (dashboard.ts:1): Polish the button.');
      } else if (outcome === 'incomplete') {
        expect(lines).toEqual([
          '1/1 binding criteria passed.',
          'QA Subagent (not run / incomplete): No server was available.',
        ]);
      } else {
        expect(lines).toEqual(['✔ Verified: 1/1 criteria Exploratory verification — QA checked the change.']);
      }
    } finally {
      h.close();
      rmSync(root, {recursive: true, force: true});
    }
  },
);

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
