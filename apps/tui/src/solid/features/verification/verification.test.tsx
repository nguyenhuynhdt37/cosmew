/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {VerificationVerdict} from '@cosmew/contracts';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {buildKeymap, keymapStore} from '../../../core/hooks/keymap';
import {openSolid} from '../../testing/solid-session';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui';
import {VerificationDialog} from '.';

const check = 'bun test tests/x.test.ts';
const verdict: VerificationVerdict = {
  turnId: 'turn-x',
  mode: 'strict',
  status: 'pass',
  stopReason: 'verified',
  generation: 3,
  required: 1,
  passed: 1,
  budget: {limits: {}, used: {steps: 1, toolCalls: 2, tokens: 340, durationMs: 0, knownCostUSD: 0}, corrections: 1},
  criteria: [
    {
      id: 'x',
      sourceId: 'request-x',
      sourceDigest: 'a'.repeat(64),
      acceptedSeq: 1,
      text: 'Fix src/x.ts and run the focused tests',
      binding: true,
      commands: [check],
      evidenceIds: ['first', 'latest', 'http'],
      status: 'pass',
      reason: 'The latest test run passed.',
      oracles: [
        {path: 'tests/x.test.ts', status: 'pinned'},
        {path: 'tests/old.test.ts', status: 'modified'},
        {path: 'tests/example.test.ts', status: 'authorized_edit'},
      ],
    },
  ],
  evidence: [
    {
      id: 'first',
      callId: 'check-1',
      kind: 'check',
      generation: 2,
      stale: true,
      status: 'pass',
      reason: 'The command passed before the latest edit.',
      command: check,
    },
    {
      id: 'latest',
      callId: 'check-2',
      kind: 'check',
      generation: 3,
      stale: false,
      status: 'pass',
      reason: 'The command passed.',
      probe: {
        kind: 'command',
        digest: 'a'.repeat(64),
        excerpt: '',
        target: {command: check, cwd: '/fixture'},
        observation: {exitCode: 0, tests: {runner: 'bun', passed: 3, failed: 0, skipped: 1}, truncated: false},
      },
    },
    {
      id: 'http',
      callId: 'check-3',
      kind: 'check',
      generation: 3,
      stale: false,
      status: 'pass',
      reason: 'The HTTP probe passed.',
      probe: {
        kind: 'http',
        digest: 'b'.repeat(64),
        excerpt: '',
        target: {
          taskId: '11111111-1111-4111-8111-111111111111',
          workspaceScoped: true,
          origin: 'http://localhost:3000',
          url: 'http://localhost:3000/health',
          method: 'GET',
        },
        observation: {status: 200},
        assertions: [{assertion: {kind: 'status', equals: 200}, passed: true}],
      },
    },
  ],
};

function fixtureWithVerdict(sample: VerificationVerdict) {
  const {client} = dialogFixture();
  client.setVerificationMode(sample.mode === 'strict' ? 'strict' : 'off');
  const read = client.verification.bind(client);
  spyOn(client, 'verification').mockImplementation(() => ({...read(), verdict: sample}));
  return client;
}

test('mode keys send explicit scopes through the typed remote call and show the saved mode', async () => {
  const {client} = dialogFixture();
  const mutate = spyOn(client, 'setVerificationMode');
  const write = client.setVerificationMode.bind(client);
  // Exercise the same async call boundary as RemoteCosmewClient without an IPC process.
  const call = Object.assign(client, {
    call: async (_method: string, ...args: Parameters<typeof client.setVerificationMode>) => write(...args),
  });
  const rpc = spyOn(call, 'call');
  const view = await renderSolid(() => <VerificationDialog />, {client, width: 80, rows: 24});
  await view.press('\x1b[B');
  expect(rpc).not.toHaveBeenCalled();
  await view.press('\r');
  expect(rpc).toHaveBeenLastCalledWith('setVerificationMode', 'strict', 'session');
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(view.frame()).toContain('Session override · Strict');
  expect(view.frame()).toContain('Default · Off');
  await view.press('\x1b[A');
  await view.press('d');
  expect(rpc).toHaveBeenLastCalledWith('setVerificationMode', 'off', 'user');
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(view.frame()).toContain('Default · Off');
  expect(view.frame()).not.toContain('Session override');
});

test('/verify <mode> applies to the session and opens the panel with that mode selected', async () => {
  const {client} = dialogFixture();
  const view = await openSolid(client, {width: 80, rows: 24});
  try {
    await view.executeSlashCommand('/verify strict');
    await view.waitFor('Session override · Strict');
    expect(view.frame()).toMatch(/❯.*Strict/);
    expect(client.verification()).toMatchObject({mode: 'strict', settingsMode: 'off'});
  } finally {
    await view.close();
  }
});

test('requirement details expand inline and Escape collapses before closing the panel', async () => {
  const view = await openSolid(fixtureWithVerdict(verdict), {width: 88, rows: 36});
  try {
    await view.executeSlashCommand('/verify');
    await view.waitFor('✔ Passed');
    expect(view.frame()).not.toContain('The latest test run passed.');
    await view.handleKey('Down');
    await view.handleKey('Down');
    await view.handleKey('Enter');
    const detail = view.frame();
    for (const text of [
      check,
      'Outdated',
      'Fresh',
      '3 passed · 0 failed · 1 skipped',
      'HTTP 200',
      'GET http://localhost:3000/health',
      'test file changed — result not trusted',
      'test edited as you asked',
      'The latest test run passed.',
    ])
      expect(detail).toContain(text);
    await view.handleKey('Escape');
    expect(view.frame()).toContain('Fix src/x.ts and run the focused tests');
    expect(view.frame()).not.toContain('The latest test run passed.');
    await view.handleKey('Escape');
    expect(view.frame()).not.toContain('Fix src/x.ts and run the focused tests');
  } finally {
    await view.close();
  }
});

for (const [status, label, stopReason, reason] of [
  ['pass', '✔ Passed', 'verified', 'All required checks passed'],
  ['fail', '✗ Failed', 'budget', 'Verification budget reached'],
  ['unknown', '◌ Not verified', 'reported', 'Finished with evidence gaps'],
  ['blocked', '⚠ Blocked', 'unavailable', 'Verification tools unavailable'],
] as const) {
  test(`renders a ${status} verdict with counts, stop reason and extra cost`, async () => {
    const client = fixtureWithVerdict({...verdict, status, stopReason, passed: Number(status === 'pass')});
    const view = await renderSolid(() => <VerificationDialog />, {client, width: 80, rows: 24});
    expect(view.frame()).toContain(label);
    expect(view.frame()).toContain(`${Number(status === 'pass')}/1 requirements`);
    expect(view.frame()).toContain(reason);
    expect(view.frame()).toContain('1 request · 2 tool calls · 340 tokens');
  });
}

test('shows material coverage, risk and review notes in the verdict summary', async () => {
  const client = fixtureWithVerdict({
    ...verdict,
    workspaceCoverage: 'partial',
    risk: 'high',
    riskReasons: ['Runtime evidence is required.'],
    reviewer: {
      status: 'pass',
      evidenceIds: ['first'],
      summary: 'The check passed.',
      disagreement: true,
      note: 'The check predates the latest edit.',
    },
  });
  const view = await renderSolid(() => <VerificationDialog />, {client, width: 80, rows: 24});
  expect(view.frame()).toContain('Coverage · Only pinned test files were tracked for shell writes.');
  expect(view.frame()).toContain('Risk · high · Runtime evidence is required.');
  expect(view.frame()).toContain('Review · Disagrees with host · The check predates the latest edit.');
});

test('key hints and dispatch follow user remaps', async () => {
  const {client} = dialogFixture();
  keymapStore.set(
    buildKeymap(
      JSON.stringify({bindings: [{context: 'Verification', bindings: {s: 'verification:saveDefault', d: null}}]}),
    ),
  );
  try {
    const view = await renderSolid(() => <VerificationDialog />, {client, width: 80, rows: 24});
    expect(view.frame()).toContain('s save default');
    await view.press('\x1b[B');
    await view.press('d');
    expect(client.verification().settingsMode).toBe('off');
    await view.press('s');
    expect(client.verification().settingsMode).toBe('strict');
  } finally {
    keymapStore.reset();
  }
});

test('40×15 shows concise empty guidance without hardcoded examples and keeps actions visible', async () => {
  const {client} = dialogFixture();
  const view = await openSolid(client, {width: 40, rows: 15});
  try {
    await view.executeSlashCommand('/verify');
    const frame = await view.waitFor('No verdict yet');
    expect(frame.replace(/\s+/g, ' ')).toContain('Select a mode above to enable checks.');
    expect(frame).not.toContain('src/x.ts');
    expect(frame).toContain('↑↓ move');
    expect(frame).toContain('Enter apply/expand');
    expect(frame).toContain('d save default');
    expect(frame).toContain('Esc close');
    expect(frame.split('\n').length).toBeLessThanOrEqual(15);
  } finally {
    await view.close();
  }
});

test('40×15 scrolls to late criteria and through their full expanded evidence', async () => {
  const client = fixtureWithVerdict({
    ...verdict,
    criteria: Array.from({length: 7}, (_, i) => ({...verdict.criteria[0]!, id: `x-${i}`, text: `Criterion ${i + 1}`})),
  });
  const view = await openSolid(client, {width: 40, rows: 15});
  try {
    await view.executeSlashCommand('/verify');
    const frame = await view.waitFor('✔ Passed');
    expect(frame).toContain('1/1 requirements');
    expect(frame).toContain('Esc close');
    for (let i = 0; i < 8; i++) await view.handleKey('Down');
    expect(view.frame()).toMatch(/❯.*Criterion 7/);
    await view.handleKey('Enter');
    expect(view.frame()).toContain('Esc collapse');
    for (let i = 0; i < 20; i++) await view.handleKey('Down');
    expect(view.frame()).toContain('The latest test run passed.');
    await view.handleKey('Escape');
    expect(view.frame()).toMatch(/❯.*Criterion 7/);
    expect(view.frame()).toContain('Esc close');
  } finally {
    await view.close();
  }
});

for (const sample of ['empty', 'pass'] as const) {
  test(`verification golden at 80×24 with ${sample} verdict`, async () => {
    const client = sample === 'pass' ? fixtureWithVerdict(verdict) : dialogFixture().client;
    const view = await renderSolid(
      () => (
        <LiveDialog rows={24}>
          <VerificationDialog />
        </LiveDialog>
      ),
      {client, width: 80, rows: 24},
    );
    const actual = view.frame() + '\n';
    const path = join(import.meta.dir, '../../testing/golden-solid', `verification-${sample}-80x24.txt`);
    if (process.env.UPDATE_GOLDEN === '1') writeFileSync(path, actual);
    expect(actual).toBe(readFileSync(path, 'utf8'));
  });
}

test('async onRecheck shows Re-checking… status, blocks double-trigger, and overflow lists show +N more', async () => {
  let resolveRecheck!: () => void;
  let calls = 0;
  const richVerdict: VerificationVerdict = {
    ...verdict,
    status: 'fail',
    stopReason: 'reported',
    passed: 0,
    required: 2,
    criteria: [
      {...verdict.criteria[0]!, id: 'c1', text: 'First requirement', status: 'fail'},
      {...verdict.criteria[0]!, id: 'c2', text: 'Second requirement', status: 'pass'},
    ],
    diagnostic: {
      symptoms: ['s1', 's2', 's3', 's4', 's5', 's6'],
      reproSteps: [],
      evidenceSnippets: [],
      candidateModules: ['m1.ts', 'm2.ts', 'm3.ts', 'm4.ts', 'm5.ts'],
    },
    exploratory: {
      status: 'fail',
      scenariosPlanned: 5,
      scenariosRun: 5,
      summary: 'Multiple QA failures',
      evidenceIds: [],
      findings: Array.from({length: 6}, (_, i) => ({
        scenario: `Scenario ${i + 1}`,
        symptom: `Bug ${i + 1}`,
        severity: 'blocking' as const,
      })),
    },
  };
  const client = fixtureWithVerdict(richVerdict);
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40}>
        <VerificationDialog
          width={100}
          onRecheck={() => {
            calls++;
            return new Promise<void>(resolve => {
              resolveRecheck = resolve;
            });
          }}
        />
      </LiveDialog>
    ),
    {client, width: 100, rows: 40},
  );
  try {
    const initial = view.frame();
    expect(initial).toContain('… +2 more');
    expect(initial).toContain('… +1 more');
    await view.press('c');
    expect(calls).toBe(1);
    expect(view.frame()).toContain('Re-checking…');
    // Double press while re-check is running must be ignored
    await view.press('c');
    expect(calls).toBe(1);
    resolveRecheck();
    await view.flush();
    expect(view.frame()).not.toContain('Re-checking…');

    // Smooth Up/Down traversal through modes (starts on Strict=1) -> 4 findings -> 2 requirements and back
    for (let i = 0; i < 5; i++) await view.press('\x1b[B');
    expect(view.frame()).toContain('❯ ✗ First requirement');
    await view.press('\x1b[B');
    expect(view.frame()).toContain('❯ ✔ Second requirement');
    for (let i = 0; i < 7; i++) await view.press('\x1b[A');
    expect(view.frame()).toContain('Default · Off');
    expect(view.frame()).toContain('❯   Off');
  } finally {
    await view.unmount();
  }
});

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

async function clickText(view: Awaited<ReturnType<typeof renderSolid>>, text: string, onLine = text) {
  const lines = view.frame().split('\n');
  const row = lines.findIndex(line => line.includes(onLine) && line.includes(text));
  expect(row).toBeGreaterThanOrEqual(0);
  const column = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf(text))) + 1;
  await view.mockMouse.click(column, row);
  await view.flush();
}

test('2-column Live Evidence Inspector shows mode summary and live requirement details on highlight at 120x40 and fits 92x18', async () => {
  const client = fixtureWithVerdict(verdict);
  const view = await renderSolid(() => <VerificationDialog width={120} />, {client, width: 120, rows: 40});
  try {
    // Initially focused on Strict mode: right inspector shows mode description, budget, verdict stop reason, and actions.
    const modePane = inspectorText(view.frame());
    expect(modePane).toContain('Strict · May block');
    expect(modePane).toContain('Look for up-to-date evidence');
    expect(modePane).toContain('All required checks passed');
    expect(modePane).toContain('Extra · 1 request · 2 tool calls · 340 tokens');
    expect(modePane).toContain('Apply Strict (active) (Enter)');
    expect(modePane).toContain('Save Strict as default (d)');
    expect(modePane).not.toContain('The latest test run passed.');

    // Highlight the requirement without pressing Enter: Live Evidence Inspector updates automatically.
    await view.press('\x1b[B');
    const reqPane = inspectorText(view.frame());
    for (const text of [
      'Fix src/x.ts and run the focused tests',
      check,
      'Outdated',
      'Fresh',
      '3 passed · 0 failed · 1 skipped',
      'GET http://localhost:3000/health',
      'HTTP 200',
      'test file changed — result not trusted',
      'test edited as you asked',
      'The latest test run passed.',
      'Re-check criterion (c)',
    ]) {
      expect(reqPane).toContain(text);
    }
    const lines = view.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(40);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(120);
  } finally {
    await view.unmount();
  }

  // Minimum split threshold (92x18) stays strictly within viewport bounds.
  const tightView = await renderSolid(
    () => (
      <LiveDialog rows={18}>
        <VerificationDialog width={92} />
      </LiveDialog>
    ),
    {client, width: 92, rows: 18},
  );
  try {
    const lines = tightView.frame().split('\n');
    expect(lines.length).toBeLessThanOrEqual(18);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(92);
    expect(inspectorText(tightView.frame())).toContain('Strict · May block');
  } finally {
    await tightView.unmount();
  }
});

test('wide verification toolbar pills (Mode, Save default, Re-check) and ClickableFooterBar respond to mouse clicks', async () => {
  const unmet: VerificationVerdict = {
    ...verdict,
    status: 'fail',
    stopReason: 'reported',
    passed: 0,
    criteria: [{...verdict.criteria[0]!, status: 'fail'}],
  };
  const client = fixtureWithVerdict(unmet);
  const mutate = spyOn(client, 'setVerificationMode');
  const rechecked: (string | undefined)[] = [];
  let closed = 0;
  const view = await renderSolid(
    () => <VerificationDialog width={120} onRecheck={id => rechecked.push(id)} onClose={() => closed++} />,
    {client, width: 120, rows: 40},
  );
  try {
    const toolbarLine = '★ Save default';
    expect(view.frame()).toContain('★ Save default (d)');
    expect(view.frame()).toContain('↻ Re-check (c)');

    // Click Off mode pill on the top toolbar -> applies to session
    await clickText(view, 'Off', toolbarLine);
    expect(mutate).toHaveBeenLastCalledWith('off', 'session');
    expect(client.verification().mode).toBe('off');

    // Click Strict mode pill on the top toolbar -> applies back to session
    await clickText(view, 'Strict', toolbarLine);
    expect(mutate).toHaveBeenLastCalledWith('strict', 'session');
    expect(client.verification().mode).toBe('strict');

    // Click Re-check pill on the top toolbar while on mode row -> re-checks all (undefined)
    await clickText(view, '↻ Re-check', toolbarLine);
    expect(rechecked).toEqual([undefined]);

    // Highlight requirement -> click Save default pill -> persists current snapshot().mode ('strict') as user default
    await view.press('\x1b[B');
    await clickText(view, '★ Save default', toolbarLine);
    expect(mutate).toHaveBeenLastCalledWith('strict', 'user');
    expect(client.verification().settingsMode).toBe('strict');

    // Click Re-check criterion action in the right Inspector -> re-checks highlighted criterion 'x'
    await clickText(view, 'Re-check criterion');
    expect(rechecked).toEqual([undefined, 'x']);

    // Clicking a mode row in the left OptionList only highlights it (does not auto-apply) and updates Inspector
    const callCountBeforeClick = mutate.mock.calls.length;
    await clickText(view, 'Off · No extra requests');
    expect(mutate).toHaveBeenCalledTimes(callCountBeforeClick);
    expect(inspectorText(view.frame())).toContain('Apply Off (Enter)');

    // Clicking Apply Off in the Mode Inspector applies Off for this session
    await clickText(view, 'Apply Off (Enter)');
    expect(mutate).toHaveBeenLastCalledWith('off', 'session');
    expect(client.verification().mode).toBe('off');

    // Click Esc close in ClickableFooterBar -> closes dialog
    await clickText(view, 'Esc close');
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('VerificationDialog fills full-screen 120x40 viewport with ✕ Esc, footerDivider, Rich Inspector StudioMetaGrid, exploratory 2-line contract, and 40x15 safety', async () => {
  const fullVerdict: VerificationVerdict = {
    ...verdict,
    status: 'fail',
    stopReason: 'reported',
    passed: 1,
    required: 2,
    exploratory: {
      status: 'fail',
      scenariosPlanned: 2,
      scenariosRun: 2,
      summary: 'Checkout button failed on retry.',
      evidenceIds: ['ev-qa-1'],
      findings: [
        {
          scenario: 'Retry payment submission',
          symptom: 'Duplicate charge triggered on second click',
          severity: 'blocking',
          file: 'src/checkout.ts',
          line: 88,
          evidenceId: 'ev-qa-1',
        },
      ],
    },
  };
  const client = fixtureWithVerdict(fullVerdict);
  let closed = 0;
  const view = await renderSolid(
    () => (
      <LiveDialog rows={40} fullScreen>
        <VerificationDialog width={120} onClose={() => closed++} />
      </LiveDialog>
    ),
    {client, width: 120, rows: 40},
  );
  try {
    const frame = view.frame();
    const lines = frame.split('\n');
    expect(lines).toHaveLength(40);
    expect(lines[1]).toContain('Verification');
    expect(lines[1]).toContain('✕ Esc');
    expect(lines[38]).toContain('─'.repeat(118));
    expect(lines[39]).toContain('Esc close');
    expect(lines[36]).toContain('│');
    expect(lines[37]).toMatch(/[│└]/);

    // Mode Rich Inspector StudioSection + StudioMetaGrid + 2-line exploratory contract
    expect(frame).toContain('Mode details');
    expect(frame).toMatch(/Mode\s+Strict/);
    expect(frame).toMatch(/Cost\s+May block/);
    expect(frame).toMatch(/Scope\s+Active for session/);
    expect(frame).toMatch(/Verdict\s+✗ Failed \(1\/2\)/);
    expect(frame).toContain('Exploratory verification · fail ·');
    expect(frame).toContain('Checkout button failed on retry.');

    // Highlight QA finding -> Finding details StudioMetaGrid + Scenario/Symptom lines
    await view.press('\x1b[B');
    const findingFrame = view.frame();
    expect(findingFrame).toContain('Finding details');
    expect(findingFrame).toMatch(/Finding\s+#1 of 1/);
    expect(findingFrame).toMatch(/Impact\s+Blocking \(needs fix\)/);
    expect(findingFrame).toMatch(/Evidence ID\s+ev-qa-1/);
    expect(findingFrame).toMatch(/Source file\s+src\/checkout\.ts:88/);
    expect(findingFrame).toContain('Scenario · Retry payment submission');
    expect(findingFrame).toContain('Symptom · Duplicate charge triggered on second click');

    // Highlight Requirement -> Requirement details StudioMetaGrid
    await view.press('\x1b[B');
    const reqFrame = view.frame();
    expect(reqFrame).toContain('Requirement details');
    expect(reqFrame).toMatch(/Result\s+✔ Passed/);
    expect(reqFrame).toMatch(/Binding\s+Required/);
    expect(reqFrame).toMatch(/Evidence\s+3 checks/);

    // Click top-right ✕ Esc closes dialog
    await clickText(view, '✕ Esc');
    expect(closed).toBe(1);
  } finally {
    await view.unmount();
  }

  // Narrow 40x15 full-screen stays bounded and omits close chrome / footerDivider
  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15} fullScreen>
        <VerificationDialog width={40} />
      </LiveDialog>
    ),
    {client, width: 40, rows: 15},
  );
  try {
    const frame = narrow.frame();
    const lines = frame.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
    expect(frame).not.toContain('✕ Esc');
    expect(lines[13]?.trim()).not.toBe('─'.repeat(38));
    expect(lines.at(-1)).toContain('Esc close');
  } finally {
    await narrow.unmount();
  }
});
