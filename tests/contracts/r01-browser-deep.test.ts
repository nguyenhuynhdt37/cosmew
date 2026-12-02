import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verificationProbeSchema, type CommandRuntime, type VerificationProbe} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {ToolDispatcher, type ToolDispatcherOptions} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {
  runtimeCriterion,
  runtimeObservations,
  runtimeVerdict,
} from '../../packages/core/src/agent/runtime-verification';
import {deriveContinuationLedger} from '../../packages/core/src/context/continuation-ledger';
import {BrowserObservations} from '../../packages/tools/src/exec/verification-browser';
import {makeHarness} from '../fixtures/context-integrity';
import {sandboxConfig} from '../sandbox-config';

const origin = 'https://example.test';
const login = origin + '/login';
const dashboard = origin + '/dashboard';
const tool = (name: string) => 'mcp__browser__' + name;
const page = (url: string, text = 'Account dashboard') => '- Page URL: ' + url + '\n### Snapshot\n- heading: ' + text;
const redact = (text: string) => text.replaceAll('fixture-secret', '[REDACTED]');
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function root() {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'cosmew-r01-browser-')));
  cleanups.push(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

function begin(
  browser: BrowserObservations,
  name: string,
  id: string,
  input = {},
  session = 'owner',
  identity = 'connection',
) {
  return browser.begin(tool(name), id, input, identity, session, redact, true)!;
}

function observe(browser: BrowserObservations, name: string, id: string, content: string, input = {}) {
  const probe = begin(browser, name, id, input)({content, status: 'ok'});
  return verificationProbeSchema.parse(probe) as Extract<VerificationProbe, {kind: 'browser'}>;
}

function grade(probes: VerificationProbe[], expected = 'Account dashboard', target = dashboard, writeAt = Infinity) {
  const ledger = deriveContinuationLedger({messages: [], turns: []});
  for (const [index, probe] of probes.entries()) {
    ledger.runtimeProbes.push({
      callId: index === 0 ? 'navigation' : 'probe-' + index,
      startedSeq: 2 + index * 2,
      seq: 3 + index * 2,
      probe,
    });
  }
  const criterion = runtimeCriterion('Web page `' + target + '` shows `' + expected + '`.')!;
  const generationAt = (_ledger: typeof ledger, seq = Infinity) => (seq >= writeAt && writeAt < Infinity ? 1 : 0);
  return runtimeVerdict(criterion, runtimeObservations(criterion, 1, ledger, generationAt(ledger), generationAt), true);
}

function specs(names: string[], server = 'browser') {
  return names.map(name => ({
    name: 'mcp__' + server + '__' + name,
    description: name,
    inputSchema: {type: 'object', properties: {url: {type: 'string'}}, additionalProperties: false},
    identity: server,
  }));
}

test('browser MCP verifies a multi-step form flow against its confirmed destination', async () => {
  const names = ['browser_navigate', 'browser_fill_form', 'browser_click', 'browser_snapshot'];
  let url = login;
  let filled = false;
  const fields = [{name: 'Email', type: 'textbox', ref: 'email', value: 'example@example.test'}];
  const inputs = [{url: login}, {fields}, {ref: 'submit'}, {}];
  const h = makeHarness(root(), {
    tools: ['write', ...names.map(tool)],
    verification: {mode: 'strict', budget: {maxSteps: 0}},
    mcp: {
      tools: () =>
        specs(names).map(spec => ({
          ...spec,
          inputSchema: {
            ...spec.inputSchema,
            properties: {...spec.inputSchema.properties, fields: {type: 'array'}, ref: {type: 'string'}},
          },
        })),
      async call(name, input) {
        if (name === tool('browser_fill_form')) {
          filled = JSON.stringify(input.fields) === JSON.stringify(fields);
          return 'Form filled.';
        }
        if (name === tool('browser_click') && filled && input.ref === 'submit') url = dashboard;
        return page(url);
      },
    },
  });
  cleanups.push(h.close);
  await h.send(
    [dashboard, '/dashboard', origin]
      .map(target => '- Web page `' + target + '` shows `Account dashboard`.')
      .join('\n'),
    [...names.map((name, i) => ({id: name, name: tool(name), input: inputs[i]!})), {text: 'The form was submitted.'}],
  );
  const verdict = h.verification();
  expect(verdict?.criteria.map(criterion => criterion.status)).toEqual(['pass', 'pass', 'pass']);
  expect(verdict?.evidence.find(item => item.callId === 'browser_snapshot')?.probe).toMatchObject({
    target: {url: dashboard, navigationCallId: 'browser_navigate'},
    observation: {
      observed: true,
      urlConfirmed: true,
      actionTrail: ['navigate /login', 'interact browser_fill_form', 'interact browser_click', 'snapshot'],
    },
  });
});

test('Chrome selected-page reports confirm SPA routes and bounded structured diagnostics', () => {
  const browser = new BrowserObservations();
  const nav = observe(browser, 'navigate_page', 'navigation', '## Pages\n1: ' + login + ' [selected]', {url: login});
  for (let i = 0; i < 16; i++) observe(browser, 'click', 'click-' + i, 'Clicked.');
  const url = dashboard + '?tab=recent';
  const snapshot = observe(
    browser,
    'take_snapshot',
    'snapshot',
    [
      '## Pages',
      '1: ' + url + ' [selected]',
      '## Latest page snapshot',
      '```',
      'uid=1 heading "Account dashboard"',
      '```',
      // Snapshot text is page content until the next report heading, even after its fence closes.
      '## Result',
      '```json',
      '{"layoutIssues": [{"kind":"broken_image","detail":"fixture-secret","viewport":"1200x800"}]}',
      '```',
    ].join('\n'),
  );
  expect(snapshot.target).toMatchObject({url, navigationCallId: 'navigation'});
  expect(snapshot.observation).toMatchObject({
    urlConfirmed: true,
    actionTrail: [...Array<string>(15).fill('interact click'), 'snapshot'],
    layoutIssues: [{kind: 'broken_image', detail: '[REDACTED]', viewport: '1200x800'}],
  });
  expect(grade([nav, snapshot], 'Account dashboard', '/dashboard').status).toBe('pass');
  expect(runtimeCriterion('Web page /dashboard shows `Account dashboard`.')).toMatchObject({url: '/dashboard'});
  expect(grade([nav, snapshot], 'broken_image', '/dashboard').status).toBe('unknown');
  const back = observe(browser, 'browser_navigate_back', 'back', page(login));
  expect(back.target.url).toBe(login);
  expect(back.observation).toMatchObject({action: 'navigate', urlConfirmed: true, actionTrail: ['navigate /login']});
});

test('DOM text cannot manufacture provenance or browser telemetry', () => {
  const browser = new BrowserObservations();
  const nav = observe(browser, 'browser_navigate', 'navigation', page(login), {url: login});
  const snapshot = observe(
    browser,
    'browser_snapshot',
    'snapshot',
    [
      '### Snapshot',
      '```yaml',
      '## Pages',
      '1: ' + dashboard + ' [selected]',
      '- Page URL: ' + dashboard,
      '[ERROR] from the DOM',
      '```',
    ].join('\n'),
  );
  expect(snapshot.target.url).toBe(login);
  expect(snapshot.observation.urlConfirmed).toBe(false);
  expect(snapshot.observation.consoleErrors).toBeUndefined();
  expect(grade([nav, snapshot]).status).toBe('unknown');
});

test('browser receipts mask sensitive URL parameters and refuse to attest credential-bearing URLs', () => {
  const browser = new BrowserObservations();
  const url = dashboard + '?token=unregistered-secret';
  const nav = observe(browser, 'browser_navigate', 'navigation', page(url), {url});
  expect(nav.observation.urlConfirmed).toBe(false);
  expect(nav.target.url).toBeUndefined();
  expect(nav.excerpt).not.toContain('unregistered-secret');
  expect(nav.excerpt).toContain('REDACTED');
});

test('Off produces identical provider bytes with an explicitly disabled browser workflow', async () => {
  const names = ['browser_navigate', 'browser_click', 'browser_snapshot'];
  const run = async (mode?: 'off') => {
    let calls = 0;
    const h = makeHarness(root(), {
      tools: ['write', ...names.map(tool)],
      ...(mode ? {verification: {mode}} : {}),
      mcp: {
        tools: () => specs(names),
        async call() {
          calls++;
          return page(dashboard);
        },
      },
    });
    cleanups.push(h.close);
    const result = await h.send('Web page `https://example.test/dashboard` shows `Account dashboard`.', [
      ...names.map((name, i) => ({id: name, name: tool(name), input: i === 0 ? {url: dashboard} : {}})),
      {text: 'Checked the page.'},
    ]);
    expect(calls).toBe(names.length);
    expect(h.verification()).toBeNull();
    for (const entry of h.recovery().turns.flatMap(turn => turn.events)) {
      expect(entry.data.type.startsWith('verification.')).toBe(false);
      if (entry.data.type === 'tool.result') expect(entry.data.result.verification).toBeUndefined();
    }
    return result.serialized;
  };
  expect(await run('off')).toEqual(await run());
});

test.each(['overlap', 'other session', 'changed connection', 'unknown tool', 'unknown compound tool', 'foreign URL'])(
  '%s invalidates browser provenance for the subsequent snapshot',
  cause => {
    const browser = new BrowserObservations();
    observe(browser, 'browser_navigate', 'navigation', page(login), {url: login});
    if (cause === 'overlap') {
      const click = begin(browser, 'browser_click', 'click');
      const snapshot = begin(browser, 'browser_snapshot', 'overlapping-snapshot');
      snapshot({status: 'ok', content: page(login)});
      click({status: 'ok', content: page(login)});
    } else if (cause === 'other session') {
      begin(browser, 'browser_click', 'foreign', {}, 'other')({status: 'ok', content: page(login)});
    } else if (cause === 'changed connection') {
      begin(browser, 'browser_click', 'foreign', {}, 'owner', 'different')({status: 'ok', content: page(login)});
    } else if (cause === 'unknown tool' || cause === 'unknown compound tool') {
      const name = cause === 'unknown tool' ? 'browser_evaluate' : 'browser__evaluate';
      begin(browser, name, 'unknown')({status: 'ok', content: page(login)});
    } else {
      expect(
        observe(browser, 'browser_click', 'click', page('https://other.test/login')).observation.urlConfirmed,
      ).toBe(false);
    }
    const snapshot = observe(browser, 'browser_snapshot', 'snapshot', page(login));
    expect(snapshot.observation.urlConfirmed).toBe(false);
    expect(snapshot.target.navigationCallId).toBeUndefined();
  },
);

test.each([
  ['browser_console_messages', '[ERROR] React warning: fixture-secret', 'consoleErrors', 'console error'],
  [
    'list_console_messages',
    '## Console messages\nmsgid=2 [error] Failed to load resource: fixture-secret',
    'consoleErrors',
    'console error',
  ],
  ['browser_console_messages', '### Result\nUncaught TypeError: fixture-secret', 'pageErrors', 'page error'],
  [
    'get_console_message',
    '## Console message\nmsgid=2 [error] UnhandledPromiseRejection: fixture-secret',
    'pageErrors',
    'page error',
  ],
  [
    'browser_network_requests',
    '[POST] https://example.test/api => [500] fixture-secret',
    'failedRequests',
    'failed request 500',
  ],
  [
    'get_network_request',
    '## Request https://example.test/api\nStatus: net::ERR_FAILED\nGET https://example.test/api net::ERR_FAILED fixture-secret',
    'failedRequests',
    'failed request',
  ],
  [
    'list_network_requests',
    '{"requests":[{"method":"GET","url":"https://example.test/api","status":503}]}',
    'failedRequests',
    'failed request 503',
  ],
  [
    'list_network_requests',
    '## Network requests\nreqid=2 GET https://example.test/api [failed - 502]',
    'failedRequests',
    'failed request 502',
  ],
  ['get_console_message', '## Console message\nType: error\nMessage: fixture-secret', 'consoleErrors', 'console error'],
] as const)('%s captures %s and defeats a valid heading', (name, output, field, reason) => {
  const browser = new BrowserObservations();
  const nav = observe(browser, 'browser_navigate', 'navigation', page(dashboard), {url: dashboard});
  const telemetry = observe(browser, name, 'telemetry', output);
  const snapshot = observe(browser, 'browser_snapshot', 'snapshot', page(dashboard));
  expect(telemetry.observation[field]?.length).toBeGreaterThan(0);
  expect(JSON.stringify(telemetry)).not.toContain('fixture-secret');
  expect(grade([nav, telemetry, snapshot])).toMatchObject({status: 'fail', reason: expect.stringContaining(reason)});
  expect(grade([nav, snapshot, telemetry])).toMatchObject({status: 'fail', reason: expect.stringContaining(reason)});
});

test('expected error text can pass, while a fresh unrelated navigation cannot taint another origin', () => {
  const browser = new BrowserObservations();
  const error = 'Uncaught TypeError: expected failure';
  const nav = observe(browser, 'browser_navigate', 'navigation', page(dashboard), {url: dashboard});
  const telemetry = observe(browser, 'browser_console_messages', 'telemetry', error);
  const snapshot = observe(browser, 'browser_snapshot', 'snapshot', page(dashboard, error));
  expect(grade([nav, telemetry, snapshot], error).status).toBe('pass');
  const foreign = {
    ...telemetry,
    target: {...telemetry.target, origin: 'https://foreign.test', url: 'https://foreign.test/'},
  };
  expect(grade([nav, foreign, {...snapshot, excerpt: page(dashboard)}]).status).toBe('pass');
  expect(grade([nav, telemetry, snapshot], error, dashboard, 4).status).toBe('unknown');
});

test.each([
  [{blankScreen: true}, 'blank screen detected'],
  [{visionStatus: 'fail' as const, visionSummary: 'The heading is obscured'}, 'The heading is obscured'],
])('visual failure %j takes precedence over the snapshot', (visual, reason) => {
  const browser = new BrowserObservations();
  const nav = observe(browser, 'browser_navigate', 'navigation', page(dashboard), {url: dashboard});
  const snapshot = observe(browser, 'browser_snapshot', 'snapshot', page(dashboard));
  const screenshot = observe(browser, 'browser_take_screenshot', 'screenshot', 'Screenshot saved.');
  screenshot.observation.visual = visual;
  expect(grade([nav, snapshot, screenshot])).toMatchObject({status: 'fail', reason: expect.stringContaining(reason)});
});

test('browser capability discovery orders five groups and excludes denied, plugin and interaction-only observers', () => {
  const names = ['take_screenshot', 'get_console_message', 'click', 'snapshot', 'navigate', 'fill_form'];
  const options: Pick<ToolDispatcherOptions, 'toolPolicy' | 'mcp'> = {
    toolPolicy: name => (name === tool('fill_form') ? 'deny' : undefined),
    mcp: {
      tools: () => [
        ...specs(names),
        ...specs(['navigate', 'click'], 'incomplete'),
        ...specs(['navigate', 'snapshot'], 'plugin').map(spec => ({...spec, configurationOrigin: 'plugin' as const})),
      ],
      async call() {
        return '';
      },
    },
  };
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root()),
    redact,
    grants: new SessionGrants(),
    approve: async () => 'once',
    ...options,
  });
  expect(dispatcher.verificationBrowserTools()).toEqual(
    ['navigate', 'snapshot', 'click', 'get_console_message', 'take_screenshot'].map(tool),
  );
});

test.each([
  ['same owned origin', 'owner', 8123, true],
  ['foreign session', 'foreign', 8123, false],
  ['wrong port', 'owner', 8124, false],
] as const)('browser log correlation uses the %s', async (_label, owner, port, expected) => {
  const workspace = root();
  const taskId = crypto.randomUUID();
  const url = 'http://127.0.0.1:8123/';
  const reads: unknown[][] = [];
  const commands: CommandRuntime = {
    id: 'browser-fixture',
    label: 'Browser fixture',
    availability: () => ({ok: true}),
    async run() {
      throw new Error('Unexpected process launch');
    },
    backgroundTasks: () => [
      {
        id: taskId,
        kind: 'shell',
        description: 'bun server.ts',
        status: 'running',
        startedAt: new Date().toISOString(),
        outputTail: 'Listening on http://127.0.0.1:' + port + '/\n',
      },
    ],
    verificationTask: (id, session) =>
      id === taskId && owner === session
        ? {
            cwd: workspace,
            processId: 123,
            startedAt: 1000,
            readLogs: (...args) => {
              reads.push(args);
              return 'Error: fixture-secret\n    at handler (server.ts:42:8)';
            },
          }
        : undefined,
  };
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(workspace),
    redact,
    commands,
    sessionId: () => 'owner',
    grants: new SessionGrants(),
    approve: async () => 'once',
    sandbox: () => sandboxConfig({enabled: false}),
    mcp: {
      tools: () => specs(['browser_navigate', 'browser_network_requests']),
      async call(name) {
        return name === tool('browser_navigate') ? page(url) : '[GET] ' + url + 'api => [500]';
      },
    },
  });
  const dispatch = {propose: async () => false};
  await dispatcher.invoke(
    {id: 'navigation', name: tool('browser_navigate'), input: {url}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const result = await dispatcher.invoke(
    {id: 'network', name: tool('browser_network_requests'), input: {}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const probe = result.verification?.probe;
  expect(probe?.kind).toBe('browser');
  if (probe?.kind !== 'browser') return;
  expect(probe.observation.serverLogs).toBe(
    expected ? 'Error: [REDACTED]\n    at handler (server.ts:42:8)' : undefined,
  );
  expect(reads).toEqual(expected ? [[undefined, 4096]] : []);
});

test('browser screenshot attachments run Tier 1 blank-screen and before/after pixel diffs through ToolDispatcher', async () => {
  // Valid 1x1 opaque white and 1x1 opaque black RGB PNGs.
  const whitePng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC';
  const blackPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';
  let shot = 0;
  const dispatcher = new ToolDispatcher({
    workspace: new WorkspaceRoot(root()),
    redact,
    sessionId: () => 'owner',
    grants: new SessionGrants(),
    approve: async () => 'once',
    sandbox: () => sandboxConfig({enabled: false}),
    mcp: {
      tools: () => specs(['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_take_screenshot']),
      async call(name) {
        if (name === tool('browser_navigate') || name === tool('browser_click')) return page(dashboard);
        if (name === tool('browser_snapshot'))
          return (
            page(dashboard) +
            '\n### Result\n{"viewport":{"width":390,"height":844},"scrollWidth":520,"clientWidth":390}'
          );
        const data = ++shot <= 2 ? whitePng : blackPng;
        return {
          text: '- Page URL: ' + dashboard,
          attachments: [{mime: 'image/png', data, name: `shot-${shot}.png`}],
        };
      },
    },
  });
  const dispatch = {propose: async () => false};
  const nav = await dispatcher.invoke(
    {id: 'navigation', name: tool('browser_navigate'), input: {url: dashboard}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const snap = await dispatcher.invoke(
    {id: 'snap', name: tool('browser_snapshot'), input: {}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const first = await dispatcher.invoke(
    {id: 'shot-1', name: tool('browser_take_screenshot'), input: {}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const second = await dispatcher.invoke(
    {id: 'shot-2', name: tool('browser_take_screenshot'), input: {}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  await dispatcher.invoke(
    {id: 'click', name: tool('browser_click'), input: {}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const third = await dispatcher.invoke(
    {id: 'shot-3', name: tool('browser_take_screenshot'), input: {}},
    undefined,
    undefined,
    undefined,
    dispatch,
  );
  const probes = [nav, snap, first, second, third].map(item => verificationProbeSchema.parse(item.verification?.probe));
  expect(snap.verification?.probe).toMatchObject({
    kind: 'browser',
    observation: {
      layoutIssues: [{kind: 'horizontal_overflow', detail: expect.stringContaining('520px')}],
    },
  });
  expect(first.verification?.probe).toMatchObject({
    kind: 'browser',
    observation: {
      visual: {format: 'png', decoded: true, blankScreen: true, blankKind: 'white', dominantColor: '#ffffff'},
    },
  });
  // Two captures with no interaction between them do not attest an unchanged action result.
  expect(second.verification?.probe).toMatchObject({kind: 'browser', observation: {visual: {pixelDiffRatio: 0}}});
  const secondProbe = second.verification?.probe;
  expect(secondProbe?.kind === 'browser' && secondProbe.observation.visual).not.toHaveProperty('unchangedAfterAction');
  expect(third.verification?.probe).toMatchObject({
    kind: 'browser',
    observation: {visual: {blankKind: 'black', pixelDiffRatio: 1, unchangedAfterAction: false}},
  });
  expect(grade(probes.slice(0, 3))).toEqual({status: 'fail', reason: 'Browser · blank screen detected'});
});
