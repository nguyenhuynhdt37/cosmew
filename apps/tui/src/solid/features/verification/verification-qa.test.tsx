/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';
import type {
  VerificationExploratory,
  VerificationQaFinding,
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
        readPreferences: () => ({
          autoCompact: true,
          autoFormat: true,
          verbose: false,
          showTurnDuration: true,
          desktopNotifications: true,
        }),
        writePreferences() {},
        readVerification: () => ({mode: 'adaptive', qaModel: {modelId: 'persisted-qa'}}),
      },
    });
    const requests = new Set<(message: RemoteClientMessage) => void>();
    const responses = new Set<(message: RemoteBackendMessage) => void>();
    const ipcHost = new CosmewIpcHost(fixture.client, {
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
    ])
      expect(VERIFY_USAGE).toContain(part);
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
