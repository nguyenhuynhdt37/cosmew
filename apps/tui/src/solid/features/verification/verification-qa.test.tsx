/** @jsxImportSource @opentui/solid */
import {describe, expect, spyOn, test} from 'bun:test';
import type {
  VerificationExploratory,
  VerificationQaBrowser,
  VerificationQaFinding,
  VerificationSnapshot,
  VerificationVerdict,
} from '@cosmew/contracts';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {routeCommand, VERIFY_USAGE, type CommandHost} from '../../../core/features/commands';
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
  mode: 'strict',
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
function inspectorText(frame: string): string {
  const lines = frame.split('\n');
  const top = lines.findIndex(line => line.includes('┌') && line.includes('┐'));
  const bottom = lines.findIndex((line, i) => i > top && line.includes('└') && line.includes('┘'));
  if (top < 0 || bottom < 0) return '';
  const boxCols = Bun.stringWidth(lines[top]!.slice(lines[top]!.indexOf('┌'), lines[top]!.lastIndexOf('┐') + 1));
  return lines
    .slice(top + 1, bottom)
    .map(line => {
      const right = line.lastIndexOf('│');
      if (right < 0) return '';
      let left = line.lastIndexOf('│', right - 1);
      while (left >= 0 && Bun.stringWidth(line.slice(left, right + 1)) < boxCols) {
        left = line.lastIndexOf('│', left - 1);
      }
      return left >= 0 ? line.slice(left + 1, right).trim() : '';
    })
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ');
}
const HINT = 'Enter apply/expand';
const RECHECK_HINT = 'c re-check · d save default · Esc close';

describe('QA footer chip', () => {
  test('shows incomplete interactive QA even when all binding checks passed', () => {
    const exploratory = blockedExploratory({status: 'unknown', scenariosRun: 2, findings: []});
    expect(verificationChipLabel(snap({verdict: verdict({exploratory})}))).toBe('verify: strict ⚠ QA incomplete');
  });

  test('shows live QA progress while the QA Subagent runs', () => {
    expect(verificationChipLabel(snap({verdict: liveVerdict()}))).toBe('verify: strict … QA 2/6 browser_click');
    const live = liveVerdict();
    const unlimited = {...live, qaActivity: {...live.qaActivity!, maxSteps: 0}};
    expect(verificationChipLabel(snap({verdict: unlimited}))).toBe('verify: strict … QA 2 browser_click');
  });

  test('drops tool names that are too long and flattens control characters', () => {
    expect(verificationChipLabel(snap({verdict: liveVerdict('mcp__playwright__browser_take_screenshot')}))).toBe(
      'verify: strict … QA 2/6',
    );
    expect(verificationChipLabel(snap({verdict: liveVerdict('pty\nwrite\u0007')}))).toBe(
      'verify: strict … QA 2/6 pty write',
    );
    const noTool = verdict({stopReason: 'in_progress', qaActivity: {phase: 'planning', step: 0, maxSteps: 6}});
    expect(verificationChipLabel(snap({verdict: noTool}))).toBe('verify: strict … QA 0/6');
  });

  test('shows ⚠ QA blocked for a blocking QA failure and stays hidden when off', () => {
    expect(verificationChipLabel(snap({verdict: blockedVerdict()}))).toBe('verify: strict ⚠ QA blocked');
    // Advisory QA failures keep the regular unmet projection.
    const advisory = verdict({
      status: 'fail',
      stopReason: 'reported',
      passed: 1,
      criteria: [criterion('c1', 'pass'), criterion('c2', 'fail')],
      exploratory: blockedExploratory({blocking: false}),
    });
    expect(verificationChipLabel(snap({verdict: advisory}))).toBe('verify: strict ⚠ 1 unmet');
    expect(verificationChipLabel(snap({mode: 'off', verdict: blockedVerdict()}))).toBeUndefined();
    expect(verificationChipLabel(snap({mode: 'off', verdict: liveVerdict()}))).toBeUndefined();
    expect(verificationChipLabel(snap({mode: 'off', resumedFromMode: 'adaptive', verdict: blockedVerdict()}))).toBe(
      'verify: off ⚠ QA blocked',
    );
  });

  test('keeps every pre-QA state unchanged', () => {
    expect(verificationChipLabel(snap())).toBe('verify: strict ✔ 2/2');
    expect(verificationChipLabel(snap({verdict: null}))).toBe('verify: strict');
    expect(verificationChipLabel(snap({freshness: 'changed'}))).toBe('verify: strict ↻ re-check');
    expect(verificationChipLabel(snap({verdict: verdict({stopReason: 'in_progress'})}))).toBe('verify: strict …');
    expect(
      verificationChipLabel(
        snap({verdict: verdict({stopReason: 'in_progress', correctionRounds: 1, maxCorrectionRounds: 2})}),
      ),
    ).toBe('verify: strict … r1/2');
  });
});

test('retired QA and removed verification modes do not change verification options', async () => {
  const {client} = dialogFixture();
  const {host, notices} = commandHost(client);
  for (const command of [
    '/verify qa interactive',
    '/verify qa-model example',
    '/verify qa-blocking on',
    '/verify isolate-probes on',
    '/verify browser apply',
    '/verify exploratory on',
    '/verify review on',
  ]) {
    await routeCommand(host, command);
    expect(notices.at(-1)).toContain('Automated QA has been removed.');
  }
  for (const command of ['/verify light', '/verify adaptive']) {
    await routeCommand(host, command);
    expect(notices.at(-1)).toBe(
      "Verification modes 'light' and 'adaptive' have been removed. Use /verify off or /verify strict.",
    );
  }
  expect(client.verification().mode).toBe('off');
  expect(client.verification().options).toBeUndefined();
  expect(VERIFY_USAGE).not.toContain('/verify qa');
  expect(VERIFY_USAGE).not.toContain('light');
  expect(VERIFY_USAGE).not.toContain('adaptive');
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
  test('no longer offers keys to activate QA or configure its browser', async () => {
    const {client} = dialogFixture();
    const view = await renderSolid(() => <VerificationDialog />, {client, width: 100, rows: 24});
    try {
      await view.press('q');
      await view.press('b');
      expect(client.verification().options).toBeUndefined();
      expect(flat(view.frame())).not.toContain('q QA');
      expect(flat(view.frame())).not.toContain('b browser');
    } finally {
      await view.unmount();
    }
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
      const detail = inspectorText(view.frame());
      expect(detail).toContain('Options · qa=interactive · blocking=on · isolate=on · qaModel=GPT-5.4');
      expect(detail).toContain('Status · ⚠ QA blocked');
      expect(detail).toContain('Exploratory verification · fail · QA found a blocking checkout failure.');
      expect(frame).toContain('QA Subagent');
      expect(frame).toContain('[blocking] Checkout with empty cart');
      expect(frame).toContain('[advisory] Coupon field');
      expect(frame).toContain('[blocking] Guest login');
      expect(frame).toContain('[advisory] Mobile layout');
      expect(frame).not.toContain('Fifth QA scenario');
      expect(frame).not.toContain('Hidden fifth symptom');
      expect(frame).not.toContain('QA Subagent ·');
      expect(frame).toContain(HINT);
      // A blocking QA failure needs action, so the panel offers a re-check from the mode list.
      expect(frame).toContain(RECHECK_HINT);

      // Highlighting each QA finding populates the live inspector with full symptom & location details.
      await view.press('\x1b[B');
      expect(inspectorText(view.frame())).toContain('Symptom · HTTP 500 on submit');
      expect(inspectorText(view.frame())).toContain('Location · src/cart.ts:42');
      await view.press('\x1b[B');
      expect(inspectorText(view.frame())).toContain('Symptom · Discount ignored');
      expect(inspectorText(view.frame())).toContain('Location · evidence ev-qa-2');
      await view.press('\x1b[B');
      await view.press('\x1b[B');
      expect(inspectorText(view.frame())).toContain('Location · src/ui.tsx:7 · evidence ev-qa-4');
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
      const detail = inspectorText(view.frame());
      expect(detail).toContain('Options · qa=readonly');
      expect(detail).toContain('QA Subagent · probing step 2/6 · browser_click — Clicking checkout button');
      // The live QA line already carries the progress the status line would repeat.
      expect(frame).not.toContain('Status ·');
      expect(frame.indexOf('QA Subagent · probing')).toBeLessThan(frame.indexOf('Criterion c1 holds'));
      expect(frame).toContain(HINT);
      // Nothing to re-check while the QA run is still live.
      expect(frame).not.toContain('re-check');
      expect(frame).not.toContain('Re-check');
    } finally {
      spy.mockRestore();
      await view.unmount();
    }
  });

  test.each([
    [40, 18],
    [80, 24],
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
      // Strict is the second mode row, then the findings precede the requirements.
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

  test('shows live QA finding details in the 2-column inspector at 120x40', async () => {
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
      width: 120,
      rows: 40,
    });
    const checkBounds = () => {
      const lines = view.frame().split('\n');
      expect(lines.length).toBeLessThanOrEqual(40);
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
      return flat(view.frame());
    };
    try {
      // Highlighting the first finding populates the right-hand Live Evidence Inspector immediately without Enter.
      await view.press('\x1b[B');
      expect(checkBounds()).toContain('[blocking] Checkout');
      const liveDetail = inspectorText(view.frame());
      expect(liveDetail).toContain('Scenario · Checkout with empty cart');
      expect(liveDetail).toContain('Severity · blocking');
      expect(liveDetail).toContain('Location · src/cart.ts:42');
      expect(liveDetail).toContain('evidence ev-rollback');
      expect(liveDetail).toContain(`Symptom · ${symptom}`);

      await view.press('c');
      expect(rechecks).toEqual([undefined]);

      // Enter enables inspector detail scroll mode and Esc exits scroll mode before closing.
      await view.press('\r');
      expect(checkBounds()).toContain('Esc collapse');
      await view.press('\x1b');
      expect(checkBounds()).toContain(HINT);
      expect(close).not.toHaveBeenCalled();

      // Moving to the second finding updates the inspector to its location.
      await view.press('\x1b[B');
      expect(inspectorText(view.frame())).toContain('Location · src/auth.ts');

      spy.mockReturnValue(snap({verdict: verdict({exploratory: {...exploratory, status: 'pass', blocking: false}})}));
      await client.setVerificationOptions({qaBlocking: false});
      await view.flush();
      expect(checkBounds()).toContain('❯ [blocking] Guest login');
      expect(checkBounds()).not.toContain(RECHECK_HINT);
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
