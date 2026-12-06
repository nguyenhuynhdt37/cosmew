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
  mode: 'adaptive',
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
  client.setVerificationMode(sample.mode);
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
  expect(rpc).toHaveBeenLastCalledWith('setVerificationMode', 'light', 'session');
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(view.frame()).toContain('Session override · Light');
  expect(view.frame()).toContain('Default · Off');
  await view.press('\x1b[B');
  await view.press('d');
  expect(rpc).toHaveBeenLastCalledWith('setVerificationMode', 'adaptive', 'user');
  expect(mutate).toHaveBeenCalledTimes(2);
  expect(view.frame()).toContain('Default · Adaptive');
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
  const view = await openSolid(fixtureWithVerdict(verdict), {width: 120, rows: 40});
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
    expect(client.verification().settingsMode).toBe('light');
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

    // Smooth Up/Down traversal through modes (starts on Adaptive=2) -> 4 findings -> 2 requirements and back
    for (let i = 0; i < 6; i++) await view.press('\x1b[B');
    expect(view.frame()).toContain('❯ ✗ First requirement');
    await view.press('\x1b[B');
    expect(view.frame()).toContain('❯ ✔ Second requirement');
    for (let i = 0; i < 9; i++) await view.press('\x1b[A');
    expect(view.frame()).toContain('Default · Off');
    expect(view.frame()).toContain('❯   Off');
  } finally {
    await view.unmount();
  }
});
