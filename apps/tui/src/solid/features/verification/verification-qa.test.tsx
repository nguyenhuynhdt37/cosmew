/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';
import type {
  VerificationExploratory,
  VerificationQaBrowser,
  VerificationQaFinding,
  VerificationSettings,
  VerificationSnapshot,
  VerificationVerdict,
} from '@cosmew/contracts';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteBackendMessage, type RemoteClientMessage} from '@cosmew/sdk';
import {account, dialogFixture} from '../../../core/features/picker/test-fixture';
import {parseVerificationQaModel, routeCommand, VERIFY_USAGE, type CommandHost} from '../../../core/features/commands';
import {verificationChipLabel} from '../../../core/features/status/verification';
import {verificationOptionsLine, verificationReport} from '../../../core/features/verification/logic';
import {renderSolid} from '../../testing/render-solid';
import {VerificationDialog} from '.';
import {requirementDetails, stopLabels} from './presentation';

type Criterion = VerificationVerdict['criteria'][number];
const criterion = (id: string, status: Criterion['status']): Criterion => ({
  id,
  sourceId: 'req-1',
  sourceDigest: 'digest',
  acceptedSeq: 1,
  text: `Criterion ${id} holds`,
  binding: true,
  oracles: [],
  status,
  reason: status === 'pass' ? 'Checked.' : 'Still broken.',
  evidenceIds: [],
});
const verdict = (over: Partial<VerificationVerdict> = {}): VerificationVerdict => ({
  turnId: 'turn-qa',
  mode: 'adaptive',
  status: 'pass',
  stopReason: 'verified',
  generation: 1,
  required: 2,
  passed: 2,
  criteria: [criterion('c1', 'pass'), criterion('c2', 'pass')],
  evidence: [],
  budget: {limits: {}, used: {steps: 1, toolCalls: 1, tokens: 10, durationMs: 5, knownCostUSD: 0}, corrections: 0},
  ...over,
});
const snap = (over: Partial<VerificationSnapshot> = {}): VerificationSnapshot => ({
  mode: 'adaptive',
  settingsMode: 'off',
  verdict: verdict(),
  ...over,
});
const finding = (index: number, over: Partial<VerificationQaFinding> = {}): VerificationQaFinding => ({
  scenario: `Scenario ${index}`,
  symptom: `Symptom ${index}`,
  severity: index % 2 ? 'advisory' : 'blocking',
  ...over,
});
const findings: VerificationQaFinding[] = [
  finding(0, {scenario: 'Checkout with empty cart', symptom: 'HTTP 500 on submit', file: 'src/cart.ts', line: 42}),
  finding(1, {scenario: 'Coupon field', symptom: 'Discount ignored', evidenceId: 'ev-qa-2'}),
  finding(2, {scenario: 'Guest login', symptom: 'Redirect loop', candidateModule: 'src/auth.ts'}),
  finding(3, {scenario: 'Mobile layout', symptom: 'Button hidden', file: 'src/ui.tsx', line: 7, evidenceId: 'ev-qa-4'}),
  finding(4, {scenario: 'Fifth QA scenario', symptom: 'Hidden fifth symptom', file: 'src/fifth.ts'}),
];
const blockedExploratory = (over: Partial<VerificationExploratory> = {}): VerificationExploratory => ({
  status: 'fail',
  scenariosPlanned: 5,
  scenariosRun: 5,
  summary: 'QA found a blocking checkout failure.',
  evidenceIds: ['ev-qa-2'],
  mode: 'interactive',
  blocking: true,
  findings,
  ...over,
});
const blockedVerdict = () =>
  verdict({status: 'fail', stopReason: 'reported', passed: 2, exploratory: blockedExploratory()});
const liveVerdict = (tool = 'browser_click') =>
  verdict({
    status: 'unknown',
    stopReason: 'in_progress',
    passed: 0,
    qaActivity: {phase: 'probing', step: 2, maxSteps: 6, tool, detail: 'Clicking checkout button'},
  });

function commandHost(client: CommandHost['client'], over: Partial<CommandHost> = {}) {
  const notices: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open() {},
    notice: text => notices.push(text),
    reset() {},
    submit: () => true,
    exit() {},
    ...over,
  };
  return {host, notices};
}

async function jsonRemote(client: ReturnType<typeof dialogFixture>['client']) {
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const responses = new Set<(message: RemoteBackendMessage) => void>();
  const ipcHost = new CosmewIpcHost(client, {
    send: message => {
      const wire = JSON.parse(JSON.stringify(message)) as RemoteBackendMessage;
      responses.forEach(listener => listener(wire));
    },
    onMessage(listener) {
      requests.add(listener);
      return () => requests.delete(listener);
    },
  });
  const remote = await RemoteCosmewClient.connect({
    send: message => {
      const wire = JSON.parse(JSON.stringify(message)) as RemoteClientMessage;
      requests.forEach(listener => listener(wire));
    },
    onMessage(listener) {
      responses.add(listener);
      return () => responses.delete(listener);
    },
    onExit: () => () => {},
    close: () => responses.clear(),
  });
  return {remote, ipcHost};
}

const readPreferences = () => ({
  autoCompact: true,
  autoFormat: true,
  verbose: false,
  showTurnDuration: true,
  desktopNotifications: true,
});

const flat = (frame: string) => frame.replace(/\s+/g, ' ');
const HINT = 'Enter apply/expand';
const RECHECK_HINT = 'c re-check · d save default · Esc close';

describe('QA footer chip', () => {
  test('shows live QA progress while the QA Subagent runs', () => {
    expect(verificationChipLabel(snap({verdict: liveVerdict()}))).toBe('verify: adaptive … QA 2/6 browser_click');
    expect(verificationChipLabel(snap({mode: 'strict', verdict: liveVerdict()}))).toBe(
      'verify: strict … QA 2/6 browser_click',
    );
  });

  test('drops tool names that are too long and flattens control characters', () => {
    expect(verificationChipLabel(snap({verdict: liveVerdict('mcp__playwright__browser_take_screenshot')}))).toBe(
      'verify: adaptive … QA 2/6',
    );
    expect(verificationChipLabel(snap({verdict: liveVerdict('pty\nwrite\u0007')}))).toBe(
      'verify: adaptive … QA 2/6 pty write',
    );
    const noTool = verdict({stopReason: 'in_progress', qaActivity: {phase: 'planning', step: 0, maxSteps: 6}});
    expect(verificationChipLabel(snap({verdict: noTool}))).toBe('verify: adaptive … QA 0/6');
  });

  test('shows ⚠ QA blocked for a blocking QA failure and stays hidden when off', () => {
    expect(verificationChipLabel(snap({verdict: blockedVerdict()}))).toBe('verify: adaptive ⚠ QA blocked');
    // Advisory QA failures keep the regular unmet projection.
    const advisory = verdict({
      status: 'fail',
      stopReason: 'reported',
      passed: 1,
      criteria: [criterion('c1', 'pass'), criterion('c2', 'fail')],
      exploratory: blockedExploratory({blocking: false}),
    });
    expect(verificationChipLabel(snap({verdict: advisory}))).toBe('verify: adaptive ⚠ 1 unmet');
    expect(verificationChipLabel(snap({mode: 'off', verdict: blockedVerdict()}))).toBeUndefined();
    expect(verificationChipLabel(snap({mode: 'off', verdict: liveVerdict()}))).toBeUndefined();
    expect(verificationChipLabel(snap({mode: 'off', resumedFromMode: 'adaptive', verdict: blockedVerdict()}))).toBe(
      'verify: off ⚠ QA blocked',
    );
  });

  test('keeps every pre-QA state unchanged', () => {
    expect(verificationChipLabel(snap())).toBe('verify: adaptive ✔ 2/2');
    expect(verificationChipLabel(snap({verdict: null}))).toBe('verify: adaptive');
    expect(verificationChipLabel(snap({freshness: 'changed'}))).toBe('verify: adaptive ↻ re-check');
    expect(verificationChipLabel(snap({verdict: verdict({stopReason: 'in_progress'})}))).toBe('verify: adaptive …');
    expect(
      verificationChipLabel(
        snap({verdict: verdict({stopReason: 'in_progress', correctionRounds: 1, maxCorrectionRounds: 2})}),
      ),
    ).toBe('verify: adaptive … r1/2');
  });
});

describe('/verify QA subcommands', () => {
  test('/verify qa off|readonly|interactive sets the QA Subagent mode', async () => {
    const fixture = dialogFixture();
    fixture.client.setVerificationMode('adaptive');
    const {host, notices} = commandHost(fixture.client);
    await routeCommand(host, '/verify qa interactive');
    expect(fixture.client.verification().options?.qaSubagent).toBe('interactive');
    await routeCommand(host, '/verify qa READONLY');
    expect(fixture.client.verification().options?.qaSubagent).toBe('readonly');
    await routeCommand(host, '/verify qa off');
    expect(fixture.client.verification().options?.qaSubagent).toBe('off');
    expect(notices).toEqual([
      'QA Subagent interactive for this session · it drives MCP, PTY and HTTP probes through the ToolDispatcher and may not edit code.',
      'QA Subagent readonly for this session · it reads the workspace and collects read-only evidence.',
      'QA Subagent off for this session.',
    ]);
  });

  test('/verify qa-blocking and isolate-probes toggle their options', async () => {
    const fixture = dialogFixture();
    const {host, notices} = commandHost(fixture.client);
    await routeCommand(host, '/verify qa-blocking on');
    await routeCommand(host, '/verify isolate-probes on');
    expect(fixture.client.verification().options).toMatchObject({qaBlocking: true, isolateProbesToQa: true});
    await routeCommand(host, '/verify qa-blocking OFF');
    await routeCommand(host, '/verify isolate-probes off');
    expect(fixture.client.verification().options).toMatchObject({qaBlocking: false, isolateProbesToQa: false});
    expect(notices).toEqual([
      'QA blocking on for this session · blocking QA findings fail verification.',
      'Probe isolation on for this session · runtime probes run only inside the QA Subagent.',
      'QA blocking off for this session · QA findings are advisory.',
      'Probe isolation off for this session · the main agent may run runtime probes.',
    ]);
  });

  test('/verify qa-model keeps model and account spelling and resets with default', async () => {
    const fixture = dialogFixture({listAccounts: () => [account, {...account, id: 'acc-1'}]});
    const setOptions = spyOn(fixture.client, 'setVerificationOptions');
    const {host, notices} = commandHost(fixture.client);
    try {
      await routeCommand(host, '/verify qa-model GPT-5.4');
      expect(fixture.client.verification().options?.qaModel).toEqual({modelId: 'GPT-5.4'});
      await routeCommand(host, '/verify qa-model acc-1:Claude-Opus-4-6');
      expect(fixture.client.verification().options?.qaModel).toEqual({
        accountId: 'acc-1',
        modelId: 'Claude-Opus-4-6',
      });
      // A colon-bearing model ID without a configured account prefix stays whole, like the CLI.
      await routeCommand(host, '/verify qa-model llama3:8B');
      expect(fixture.client.verification().options?.qaModel).toEqual({modelId: 'llama3:8B'});
      await routeCommand(host, '/verify qa-model DEFAULT');
      expect(setOptions).toHaveBeenLastCalledWith({qaModel: null});
      expect(fixture.client.verification().options?.qaModel).toBeUndefined();
      expect(notices).toEqual([
        'QA model set to GPT-5.4 for this session.',
        'QA model set to Claude-Opus-4-6 on account acc-1 for this session.',
        'QA model set to llama3:8B for this session.',
        'QA model reset to the coding model for this session.',
      ]);
    } finally {
      setOptions.mockRestore();
    }
  });

  test('parseVerificationQaModel mirrors the CLI model ID rules', () => {
    expect(parseVerificationQaModel('gpt-5.4', [])).toEqual({modelId: 'gpt-5.4'});
    expect(parseVerificationQaModel('acc-1:claude-opus-4-6', ['acc-1'])).toEqual({
      accountId: 'acc-1',
      modelId: 'claude-opus-4-6',
    });
    expect(parseVerificationQaModel('acc-1:claude-opus-4-6', [])).toEqual({modelId: 'acc-1:claude-opus-4-6'});
    expect(parseVerificationQaModel('openrouter/anthropic/claude', [])).toEqual({
      modelId: 'openrouter/anthropic/claude',
    });
    expect(parseVerificationQaModel('Default', [])).toBeNull();
    for (const bad of ['', '-x', 'a b', 'tab\tmodel', 'bell\u0007', 'zero​width', 'x'.repeat(201), 'acc-1:'])
      expect(parseVerificationQaModel(bad, ['acc-1'])).toBeUndefined();
  });

  test('invalid QA arguments show the usage and leave options untouched', async () => {
    const fixture = dialogFixture();
    const setOptions = spyOn(fixture.client, 'setVerificationOptions');
    const {host, notices} = commandHost(fixture.client);
    try {
      for (const raw of [
        '/verify qa',
        '/verify qa full',
        '/verify qa interactive now',
        '/verify qa-blocking',
        '/verify qa-blocking yes',
        '/verify isolate-probes maybe',
        '/verify qa-model',
        '/verify qa-model gpt 5',
        '/verify qa-model -gpt',
      ])
        await routeCommand(host, raw);
      expect(notices).toEqual(Array(9).fill(VERIFY_USAGE));
      expect(setOptions).not.toHaveBeenCalled();
      expect(fixture.client.verification().options).toBeUndefined();
    } finally {
      setOptions.mockRestore();
    }
  });

  test('/verify qa-model default clears qaModel across real JSON Remote IPC and overrides stored settings', async () => {
    const fixture = dialogFixture({
      listAccounts: () => [account, {...account, id: 'acc-1'}],
      userPreferencesStore: {
        readPreferences,
        writePreferences() {},
        readVerification: () => ({mode: 'adaptive', qaModel: {modelId: 'persisted-qa'}}),
      },
    });
    const {remote, ipcHost} = await jsonRemote(fixture.client);
    try {
      const {host} = commandHost(remote);
      expect(remote.verification().options?.qaModel).toEqual({modelId: 'persisted-qa'});
      await routeCommand(host, '/verify qa-model acc-1:Claude-Opus-4-6');
      expect(remote.verification().options?.qaModel).toEqual({
        accountId: 'acc-1',
        modelId: 'Claude-Opus-4-6',
      });
      await routeCommand(host, '/verify qa-model default');
      expect(remote.verification().options?.qaModel).toBeUndefined();
      expect(fixture.client.verification().options?.qaModel).toBeUndefined();
    } finally {
      await ipcHost.dispose();
    }
  });

  test('the usage line lists every QA subcommand', () => {
    for (const part of [
      '/verify qa <off|readonly|interactive>',
      '/verify qa-blocking <on|off>',
      '/verify qa-model <modelId|accountId:modelId|default>',
      '/verify isolate-probes <on|off>',
      '/verify report [md|json]',
      '/verify browser [server|engine|executable|headless|profile|cdp|url|viewports|https-errors|device|apply|default]',
    ])
      expect(VERIFY_USAGE).toContain(part);
  });
});

describe('/verify browser', () => {
  test('shows the auto engine, default viewports, and connected adapters in one notice', async () => {
    const {client} = dialogFixture({
      listVerificationBrowserServers: () => [{name: 'Playwright', kind: 'playwright', connected: true, toolCount: 12}],
    });
    const {host, notices} = commandHost(client);
    await routeCommand(host, '/verify browser');
    expect(notices).toHaveLength(1);
    for (const text of ['auto engine', 'desktop 1280x800', 'mobile 390x844', 'Playwright (playwright) · connected'])
      expect(notices[0]).toContain(text);
    expect(client.verification().options?.qaBrowser).toBeUndefined();
  });

  test('lists settings and connected or configured adapters and applies over JSON IPC', async () => {
    const expected = {server: 'Playwright', engine: 'chrome', baseUrl: 'http://127.0.0.1:3000'} as const;
    const applications: Array<[VerificationQaBrowser, string | undefined]> = [];
    const fixture = dialogFixture({
      listVerificationBrowserServers: () => [
        {name: 'Playwright', kind: 'playwright', connected: true, toolCount: 12},
        {name: 'DevTools', kind: 'chrome-devtools', connected: false, toolCount: 0},
      ],
      async applyVerificationBrowserConfig(config, server) {
        applications.push([config, server]);
        return {applied: true, server: server ?? config.server, message: 'Browser settings saved and reconnected.'};
      },
      userPreferencesStore: {
        readPreferences,
        writePreferences() {},
        readVerification: () => ({mode: 'adaptive', qaBrowser: expected}),
      },
    });
    const {remote, ipcHost} = await jsonRemote(fixture.client);
    const setOptions = spyOn(fixture.client, 'setVerificationOptions');
    try {
      const {host, notices} = commandHost(remote);
      await routeCommand(host, '/verify browser');
      expect(notices).toHaveLength(1);
      expect(notices.join(' ')).toContain('browser=Playwright/chrome');
      expect(notices.join(' ')).toContain('Playwright (playwright) · connected · 12 tools');
      expect(notices.join(' ')).toContain('DevTools (chrome-devtools) · disconnected · 0 tools');
      expect(notices.join(' ')).toContain('/verify browser apply');
      await routeCommand(host, '/verify browser apply');
      await routeCommand(host, '/verify browser apply DevTools');
      expect(applications).toEqual([
        [expected, undefined],
        [expected, 'DevTools'],
      ]);
      expect(notices.at(-1)).toContain('Browser settings saved and reconnected.');
      expect(notices.at(-1)).toContain('DevTools');
      await routeCommand(host, '/verify browser default');
      expect(setOptions).toHaveBeenLastCalledWith({qaBrowser: null});
      expect(remote.verification().options?.qaBrowser).toBeUndefined();
      expect(fixture.client.verification().options?.qaBrowser).toBeUndefined();
      await routeCommand(host, '/verify browser apply');
      expect(notices.at(-1)).toContain('Configure a QA browser first.');
      expect(applications).toHaveLength(2);
    } finally {
      setOptions.mockRestore();
      await ipcHost.dispose();
    }
  });

  test('updates each browser field, preserves spelling and other settings, and clears individual defaults', async () => {
    const {client} = dialogFixture();
    const {host} = commandHost(client);
    const browser = () => client.verification().options?.qaBrowser;
    const run = (args: string) => routeCommand(host, `/verify browser ${args}`);
    await routeCommand(host, '/verify qa readonly');
    for (const engine of [
      'auto',
      'chromium',
      'chrome',
      'chrome-beta',
      'chrome-canary',
      'firefox',
      'webkit',
      'msedge',
      'brave',
      'arc',
    ] as const) {
      await run(`engine ${engine.toUpperCase()}`);
      expect(browser()?.engine).toBe(engine);
    }
    const pairs = [
      ['server auto', {server: 'auto'}],
      ['server Playwright', {server: 'Playwright'}],
      ['executable /Applications/QA  Browser/bin', {executablePath: '/Applications/QA  Browser/bin'}],
      ['headless on', {headless: true}],
      ['headless off', {headless: false}],
      ['profile isolated', {profileMode: 'isolated'}],
      ['profile persistent', {profileMode: 'persistent'}],
      ['cdp http://127.0.0.1:9222', {cdpEndpoint: 'http://127.0.0.1:9222'}],
      ['cdp ws://127.0.0.1:9222/devtools/browser/ID', {cdpEndpoint: 'ws://127.0.0.1:9222/devtools/browser/ID'}],
      ['url http://127.0.0.1:3000', {baseUrl: 'http://127.0.0.1:3000'}],
      ['https-errors on', {ignoreHttpsErrors: true}],
      ['https-errors off', {ignoreHttpsErrors: false}],
      ['device Pixel 9', {device: 'Pixel 9'}],
    ] satisfies Array<[string, Partial<VerificationQaBrowser>]>;
    let expected: VerificationQaBrowser = {engine: 'arc'};
    for (const [args, patch] of pairs) {
      await run(args);
      expected = {...expected, ...patch};
      expect(browser()).toEqual(expected);
    }
    const desktop = {name: 'desktop', width: 1280, height: 800};
    const mobile = {name: 'mobile', width: 390, height: 844};
    for (const [value, viewports] of [
      ['desktop', [desktop]],
      ['mobile', [mobile]],
      ['tablet', [{name: 'tablet', width: 768, height: 1024}]],
      ['both', [desktop, mobile]],
      [
        '240x240,3840X2160,800x600,390x844',
        [
          {width: 240, height: 240},
          {width: 3840, height: 2160},
          {width: 800, height: 600},
          {width: 390, height: 844},
        ],
      ],
    ] as const) {
      await run(`viewports ${value}`);
      expect(browser()?.viewports).toEqual([...viewports]);
    }
    for (const [command, field] of [
      ['executable', 'executablePath'],
      ['profile', 'profileMode'],
      ['cdp', 'cdpEndpoint'],
      ['url', 'baseUrl'],
      ['viewports', 'viewports'],
      ['device', 'device'],
    ] as const) {
      const previous = {...browser()};
      delete previous[field];
      await run(`${command} default`);
      expect(browser()).toEqual(previous);
    }
    await run('default');
    expect(client.verification().options).toEqual({qaSubagent: 'readonly'});
  });

  test('rejects bad arguments before setting options or applying MCP changes', async () => {
    const {client} = dialogFixture();
    const {host, notices} = commandHost(client);
    await routeCommand(host, '/verify browser engine chrome');
    const before = client.verification().options;
    const setOptions = spyOn(client, 'setVerificationOptions');
    const apply = spyOn(client, 'applyVerificationBrowserConfig');
    try {
      for (const args of [
        'unknown',
        'default extra',
        'apply a b',
        'apply ../pw',
        'server',
        'server a__b',
        'engine safari',
        'engine chrome extra',
        'executable relative/path',
        'executable /opt/qa\u0007browser',
        'headless yes',
        'profile temporary',
        'cdp ws://example.test:9222',
        'cdp ws://127.0.0.1',
        'cdp http://user@127.0.0.1:9222',
        'url http://example.test:3000',
        'url ws://127.0.0.1:3000',
        'url http://127.1:3000',
        'viewports 239x800',
        'viewports 800x2161',
        'viewports 800x800,',
        'viewports 800x800,800x800,800x800,800x800,800x800',
        'https-errors yes',
        'device Pixel; shell',
      ]) {
        await routeCommand(host, `/verify browser ${args}`);
        expect(notices.at(-1)).toMatch(/^(Usage:|Invalid QA browser)/);
        expect(client.verification().options).toEqual(before);
      }
      expect(setOptions).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
    } finally {
      setOptions.mockRestore();
      apply.mockRestore();
    }
  });
});

describe('/verify report with QA', () => {
  const qaOptions = {
    qaSubagent: 'interactive',
    qaBlocking: true,
    qaModel: {accountId: 'acc-1', modelId: 'Claude-Opus-4-6'},
    isolateProbesToQa: false,
  } as const;

  test('Markdown and JSON include QA options and every QA finding', async () => {
    const fixture = dialogFixture();
    const spy = spyOn(fixture.client, 'verification').mockReturnValue(
      snap({options: qaOptions, verdict: blockedVerdict()}),
    );
    const copied: string[] = [];
    try {
      const {host, notices} = commandHost(fixture.client, {
        copyText: async text => {
          copied.push(text);
          return true;
        },
      });
      await routeCommand(host, '/verify report md');
      await routeCommand(host, '/verify report json');
      const md = copied[0]!;
      expect(md).toContain('- Options: qa=interactive · blocking=on · isolate=off · qaModel=acc-1:Claude-Opus-4-6');
      expect(md).toContain('- Status: ⚠ QA blocked');
      expect(md).toContain('## Exploratory verification');
      expect(md).toContain('- fail (5/5 scenarios, QA interactive, blocking): QA found a blocking checkout failure.');
      expect(md).toContain('### QA findings');
      expect(md).toContain('- [blocking] Checkout with empty cart: HTTP 500 on submit (src/cart.ts:42)');
      expect(md).toContain('- [advisory] Coupon field: Discount ignored (evidence ev-qa-2)');
      expect(md).toContain('- [blocking] Guest login: Redirect loop (src/auth.ts)');
      expect(md).toContain('- [advisory] Mobile layout: Button hidden (src/ui.tsx:7 · evidence ev-qa-4)');
      expect(md).toContain('- [blocking] Fifth QA scenario: Hidden fifth symptom (src/fifth.ts)');

      const json = JSON.parse(copied[1]!);
      expect(json.options).toEqual(qaOptions);
      expect(json.qa).toEqual({...qaOptions, mode: 'interactive', blocking: true, findings});
      expect(json.check).toMatchObject({state: 'unmet', shortLabel: '⚠ QA blocked'});
      expect(json.verdict.exploratory.findings).toHaveLength(5);
      expect(notices).toEqual([
        'Verification report (Markdown) copied to clipboard · adaptive · ⚠ QA blocked · 2 criteria.',
        'Verification report (JSON) copied to clipboard · adaptive · ⚠ QA blocked · 2 criteria.',
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  test('reports browser options in Markdown and JSON even before a verdict', () => {
    const qaBrowser = {
      server: 'Playwright',
      engine: 'chrome',
      headless: false,
      baseUrl: 'http://localhost:3000/demo',
      cdpEndpoint: 'ws://localhost:9222/devtools/browser/id',
      viewports: [{width: 1280, height: 800}],
    } as const satisfies VerificationQaBrowser;
    const snapshot = snap({verdict: null, options: {qaBrowser}});
    const md = verificationReport(snapshot, 'md');
    expect(md).toContain('- Options: browser=Playwright/chrome(headed) · url=http://localhost:3000/demo');
    expect(md).toContain('cdp');
    expect(md).toContain('viewports=1280x800');
    expect(JSON.parse(verificationReport(snapshot, 'json'))).toMatchObject({
      options: {qaBrowser},
      qa: {browser: qaBrowser},
    });
    expect(verificationOptionsLine({qaBrowser: {device: 'Pixel\u0007 9\u200e'}})).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });

  test('a live QA run appears in the report; pre-QA reports keep their shape', () => {
    const live = verificationReport(snap({verdict: liveVerdict()}), 'md');
    expect(live).toContain('- QA Subagent: probing step 2/6 · browser_click — Clicking checkout button');
    expect(JSON.parse(verificationReport(snap({verdict: liveVerdict()}), 'json')).qa).toEqual({
      activity: {phase: 'probing', step: 2, maxSteps: 6, tool: 'browser_click', detail: 'Clicking checkout button'},
    });

    const legacy = snap({
      verdict: verdict({
        exploratory: {status: 'pass', scenariosPlanned: 1, scenariosRun: 1, summary: 'Looks fine.', evidenceIds: []},
      }),
    });
    const md = verificationReport(legacy, 'md');
    expect(md).toContain('- pass (1/1 scenarios): Looks fine.');
    expect(md).not.toContain('QA');
    expect(JSON.parse(verificationReport(legacy, 'json'))).not.toHaveProperty('qa');
    expect(verificationOptionsLine({maxCorrectionRounds: 1, exploratory: true})).toBe(
      'Options: max rounds 1 · exploratory on',
    );
  });
});

describe('VerificationDialog QA', () => {
  test.each(['adaptive', 'strict'] as const)('q stores explicit QA overrides in %s mode', async mode => {
    const {client} = dialogFixture();
    client.setVerificationMode(mode);
    const view = await renderSolid(() => <VerificationDialog />, {client, width: 80, rows: 24});
    try {
      expect(client.verification().options?.qaSubagent).toBeUndefined();
      for (const qaSubagent of ['readonly', 'interactive', 'off'] as const) {
        await view.press('q');
        expect(client.verification()).toMatchObject({mode, options: {qaSubagent}});
      }
    } finally {
      await view.unmount();
    }
  });

  test('q and b cycle session options, and d saves the highlighted mode with active QA/browser settings', async () => {
    let saved: VerificationSettings = {mode: 'off'};
    const {client} = dialogFixture({
      userPreferencesStore: {
        readPreferences,
        writePreferences() {},
        readVerification: () => saved,
        writeVerification: settings => {
          saved = settings;
        },
      },
    });
    const view = await renderSolid(() => <VerificationDialog />, {client, width: 80, rows: 24});
    const options = () => client.verification().options;
    try {
      expect(options()).toBeUndefined();
      expect(view.frame()).not.toContain('q QA');
      await view.press('b');
      expect(options()?.qaBrowser).toEqual({engine: 'chromium'});
      expect(flat(view.frame())).toContain('q QA · b browser');
      for (const engine of ['chrome', 'firefox', 'webkit', 'msedge', 'brave', 'arc'] as const) {
        await view.press('b');
        expect(options()?.qaBrowser?.engine).toBe(engine);
      }
      await view.press('b');
      expect(options()?.qaBrowser).toBeUndefined();
      for (const mode of ['readonly', 'interactive', 'off'] as const) {
        await view.press('q');
        expect(options()?.qaSubagent).toBe(mode);
      }
      await client.setVerificationOptions({
        qaBrowser: {engine: 'arc', headless: false},
        qaBlocking: false,
        qaModel: {modelId: 'qa-model'},
        isolateProbesToQa: true,
      });
      await view.press('b');
      expect(options()?.qaBrowser).toEqual({engine: 'auto', headless: false});
      await view.press('b');
      await view.press('q');
      await view.press('q');
      await view.press('\x1b[B');
      expect(client.verification().mode).toBe('off');
      await view.press('d');
      expect(saved).toEqual({
        mode: 'light',
        qaSubagent: 'interactive',
        qaBrowser: {engine: 'chromium', headless: false},
        qaBlocking: false,
        qaModel: {modelId: 'qa-model'},
        isolateProbesToQa: true,
      });
      expect(client.verification()).toMatchObject({mode: 'light', settingsMode: 'light'});
    } finally {
      await view.unmount();
    }
  });

  test('shows the QA and browser bindings in a wide panel before configuring QA', async () => {
    const {client} = dialogFixture();
    const view = await renderSolid(() => <VerificationDialog />, {client, width: 100, rows: 24});
    expect(flat(view.frame())).toContain('q QA · b browser');
  });

  test('shows QA options, at most four labelled findings and keeps the hint line', async () => {
    const fixture = dialogFixture();
    const spy = spyOn(fixture.client, 'verification').mockReturnValue(
      snap({
        options: {qaSubagent: 'interactive', qaBlocking: true, isolateProbesToQa: true, qaModel: {modelId: 'GPT-5.4'}},
        verdict: blockedVerdict(),
      }),
    );
    const view = await renderSolid(() => <VerificationDialog />, {client: fixture.client, width: 120, rows: 40});
    try {
      const frame = flat(view.frame());
      expect(frame).toContain('Options · qa=interactive · blocking=on · isolate=on · qaModel=GPT-5.4');
      expect(frame).toContain('Status · ⚠ QA blocked');
      expect(frame).toContain('Exploratory verification · fail · QA found a blocking checkout failure.');
      expect(frame).toContain('QA Subagent');
      expect(frame).toContain('[blocking] Checkout with empty cart');
      expect(frame).toContain('HTTP 500 on submit · src/cart.ts:42');
      expect(frame).toContain('[advisory] Coupon field');
      expect(frame).toContain('Discount ignored · evidence ev-qa-2');
      expect(frame).toContain('[blocking] Guest login');
      expect(frame).toContain('[advisory] Mobile layout');
      expect(frame).toContain('src/ui.tsx:7 · evidence ev-qa-4');
      expect(frame).not.toContain('Fifth QA scenario');
      expect(frame).not.toContain('Hidden fifth symptom');
      expect(frame).not.toContain('QA Subagent ·');
      expect(frame).toContain(HINT);
      // A blocking QA failure needs action, so the panel offers a re-check from the mode list.
      expect(frame).toContain(RECHECK_HINT);
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });

  test('shows the live QA progress line above the list while QA runs', async () => {
    const fixture = dialogFixture();
    const spy = spyOn(fixture.client, 'verification').mockReturnValue(
      snap({options: {qaSubagent: 'readonly'}, verdict: liveVerdict()}),
    );
    const view = await renderSolid(() => <VerificationDialog />, {client: fixture.client, width: 120, rows: 40});
    try {
      const frame = flat(view.frame());
      expect(frame).toContain('Options · qa=readonly');
      expect(frame).toContain('QA Subagent · probing step 2/6 · browser_click — Clicking checkout button');
      // The live QA line already carries the progress the status line would repeat.
      expect(frame).not.toContain('Status ·');
      expect(frame.indexOf('QA Subagent · probing')).toBeLessThan(frame.indexOf('Criterion c1 holds'));
      expect(frame).toContain(HINT);
      // Nothing to re-check while the QA run is still live.
      expect(frame).not.toContain('re-check');
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });

  test.each([
    [40, 18],
    [80, 24],
    [120, 40],
  ])('expands and collapses a selectable QA finding at %ix%i', async (width, rows) => {
    const {client} = dialogFixture();
    const symptom =
      'Submitting the payment twice leaves the order in a pending state. ' +
      'The rollback should release reserved stock and restore the available quantity. ' +
      'The final inventory count stays wrong.';
    const exploratory = blockedExploratory({
      findings: [finding(0, {...findings[0], symptom, evidenceId: 'ev-rollback'}), findings[2]!],
    });
    const spy = spyOn(client, 'verification').mockReturnValue(snap({verdict: {...blockedVerdict(), exploratory}}));
    const close = spyOn({run() {}}, 'run');
    const rechecks: (string | undefined)[] = [];
    const view = await renderSolid(() => <VerificationDialog onClose={close} onRecheck={id => rechecks.push(id)} />, {
      client,
      width,
      rows,
    });
    const frame = () => {
      const lines = view.frame().split('\n');
      expect(lines.length).toBeLessThanOrEqual(rows);
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(width);
      return flat(view.frame());
    };
    try {
      // Adaptive starts above Strict, then the findings precede the requirements.
      await view.press('\x1b[B');
      await view.press('\x1b[B');
      expect(frame()).toContain('[blocking] Checkout');
      await view.press('c');
      expect(rechecks).toEqual([undefined]);
      await view.press('\r');
      const detail = frame();
      expect(detail).toContain('Scenario · Checkout with empty cart');
      expect(detail).toContain('Severity · blocking');
      expect(detail).toContain('Location · src/cart.ts:42');
      expect(detail).toContain('evidence ev-rollback');
      expect(detail).toContain(`Symptom · ${symptom}`);
      for (let i = 0; i < 10; i++) await view.press('\x1b[B');
      expect(frame()).toContain('The final inventory count stays wrong.');
      await view.press('\x1b');
      expect(frame()).toContain(HINT);
      expect(frame()).not.toContain('Severity · blocking');
      expect(close).not.toHaveBeenCalled();
      await view.press('\x1b[B');
      await view.press('\r');
      expect(frame()).toContain('Location · src/auth.ts');
      await view.press('\x1b');
      spy.mockReturnValue(snap({verdict: verdict({exploratory: {...exploratory, status: 'pass', blocking: false}})}));
      await client.setVerificationOptions({qaBlocking: false});
      await view.flush();
      expect(frame()).toContain('❯ [blocking] Guest login');
      expect(frame()).not.toContain(RECHECK_HINT);
      await view.press('c');
      expect(rechecks).toEqual([undefined]);
      await view.press('\x1b');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });

  test('keeps the list inside a short dialog when the live line is shown', async () => {
    const fixture = dialogFixture();
    const spy = spyOn(fixture.client, 'verification').mockReturnValue(
      snap({options: {qaSubagent: 'interactive'}, verdict: {...liveVerdict(), exploratory: blockedExploratory()}}),
    );
    const view = await renderSolid(() => <VerificationDialog />, {client: fixture.client, width: 80, rows: 20});
    try {
      const frame = flat(view.frame());
      expect(frame).toContain('QA Subagent · probing step 2/6');
      expect(frame).toContain(HINT);
      expect(view.frame().split('\n').length).toBeLessThanOrEqual(20);
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });

  test('hides QA rows and the live line for a pre-QA verdict', async () => {
    const fixture = dialogFixture();
    const spy = spyOn(fixture.client, 'verification').mockReturnValue(snap());
    const view = await renderSolid(() => <VerificationDialog />, {client: fixture.client, width: 120, rows: 40});
    try {
      const frame = flat(view.frame());
      expect(frame).not.toContain('QA Subagent');
      expect(frame).not.toContain('Options');
      expect(frame).not.toContain('Status ·');
      expect(frame).toContain(HINT);
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });
});

describe('verification presentation', () => {
  test('labels flaky stops and summarizes desktop and mobile UI probes', () => {
    expect(stopLabels.flaky).toBe('Required check fluctuated between pass and fail');
    const ui = (kind: 'desktop' | 'mobile', id: string, target: Record<string, string>) =>
      ({
        id,
        callId: `call-${id}`,
        kind: 'check',
        generation: 1,
        stale: false,
        status: 'fail',
        reason: 'The app crashed after the click.',
        probe: {
          kind,
          digest: 'c'.repeat(64),
          excerpt: '',
          target: {server: 'ui', tool: `${kind}_click`, ...target},
          observation: {
            action: 'interact',
            observed: true,
            targetConfirmed: true,
            runtimeErrors: ['TypeError: cart is\nundefined'],
            crashLogs: ['SIGSEGV in CartView'],
          },
        },
      }) as VerificationVerdict['evidence'][number];
    const evidence = new Map([
      ['d', ui('desktop', 'd', {app: 'Shop', window: 'Checkout'})],
      ['m', ui('mobile', 'm', {bundleId: 'com.shop', deviceId: 'Pixel 9', os: 'Android 16'})],
    ]);
    const lines = requirementDetails({...criterion('c1', 'fail'), evidenceIds: ['d', 'm']}, evidence);
    expect(lines).toContain(
      'Fresh · Desktop probe failed · Shop / Checkout · interact observed · TypeError: cart is undefined (+1 more) · The app crashed after the click.',
    );
    expect(lines).toContain(
      'Fresh · Mobile probe failed · com.shop / Pixel 9 / Android 16 · interact observed · TypeError: cart is undefined (+1 more) · The app crashed after the click.',
    );
  });
});
