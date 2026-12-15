/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {InputScope} from '../../contexts/input-scope';
import {cleanup} from '../../testing/feature-harnesses/diff-harness';
import {Text} from '../../ui/primitives/primitives';
import type {ToolResult, WorkspaceDiffReport} from '@cosmew/contracts';
import {renderFeature, settle, createClientFixture} from '../../testing/feature-harnesses/diff-harness';
import {Diff} from './views/diff-view';
import {DiffDialog} from './main';
import {ToolDiff} from './views/tool-diff';
import {changeReceipt, workspaceUnifiedDiff} from './logic';
import {useDiff} from './use-diff';
afterEach(cleanup);
const result: ToolResult = {
  callId: 'x',
  name: 'edit',
  status: 'ok',
  content: JSON.stringify({
    changes: [{path: 'a.ts', action: 'update', diff: '@@ -7,1 +7,1 @@\n-old\n+new'}],
    diagnostics: ['a.ts:7 TS2322: incompatible type'],
  }),
};
const report: WorkspaceDiffReport = {
  workspace: '/w',
  gitAvailable: true,
  files: [
    {
      path: 'a.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      layer: 'unstaged',
      lines: [
        {type: 'del', oldLine: 7, newLine: null, content: 'old'},
        {type: 'add', oldLine: null, newLine: 7, content: 'new'},
      ],
    },
    {
      path: 'b.ts',
      status: 'added',
      layer: 'staged',
      additions: 1,
      deletions: 0,
      lines: [{type: 'add', oldLine: null, newLine: 1, content: 'other'}],
    },
  ],
  totalAdditions: 2,
  totalDeletions: 1,
};
test('receipts require success or PARTIAL_APPLY; never claim denied proposals applied', () => {
  expect(changeReceipt({...result, status: 'denied'}).changes).toEqual([]);
  expect(changeReceipt({...result, status: 'error', code: 'ERROR'}).changes).toEqual([]);
  expect(changeReceipt({...result, status: 'error', code: 'PARTIAL_APPLY'})).toMatchObject({
    partial: true,
    changes: [{path: 'a.ts', action: 'update', diff: '@@ -7,1 +7,1 @@\n-old\n+new'}],
  });
  expect(changeReceipt({...result, content: '{invalid'}).changes).toEqual([]);
  expect(workspaceUnifiedDiff(report.files[0]!)).toBe('-old\n+new');
});
test('applied diff includes line numbers, diagnostics, no ANSI on no-color terminal', async () => {
  const view = await renderFeature(() => <ToolDiff result={result} width={60} />);
  await settle();
  expect(view.frame()).toContain(' 7 -old');
  expect(view.frame()).toContain(' 7 +new');
  expect(view.frame()).toContain('TS2322');
  expect(view.frame()).not.toContain('\u001b[');
});
test('denial and partial failure retain truthful outcomes', async () => {
  const view = await renderFeature(() => (
    <ToolDiff result={{...result, status: 'denied', content: 'Permission refused'}} />
  ));
  await settle();
  expect(view.frame()).toContain('Permission refused');
  expect(view.frame()).not.toContain('applied diff');
  await view.rerender(() => (
    <ToolDiff
      result={{
        ...result,
        status: 'error',
        code: 'PARTIAL_APPLY',
        content: JSON.stringify({changes: [], remaining: ['b.ts'], failureCode: 'WRITE_FAILED'}),
      }}
    />
  ));
  await settle();
  expect(view.frame()).toContain('Partially applied');
  expect(view.frame()).toContain('Not applied: b.ts');
});
test('workspace view filters layers, changes file, refreshes and copies through callbacks', async () => {
  let refreshed = 0;
  let copied = '';
  const view = await renderFeature(() => (
    <Diff
      report={report}
      isActive
      width={70}
      onRefresh={() => refreshed++}
      onCopy={text => {
        copied = text;
      }}
    />
  ));
  await settle();
  expect(view.frame()).toContain('a.ts');
  await view.press('\u001b[C');
  await settle();
  expect(view.frame()).toContain('b.ts');
  await view.press('c');
  await settle();
  expect(copied).toContain('b.ts\n+other');
  await view.press('u');
  await settle();
  expect(view.frame()).toContain('1 files +1 -1');
  expect(view.frame()).toContain('a.ts');
  await view.press('r');
  await settle();
  expect(refreshed).toBe(1);
});
test('unavailable backend is explicit and hook refresh errors stay visible', async () => {
  let state: ReturnType<typeof useDiff> | undefined;
  function Harness() {
    state = useDiff();
    return (
      <Text>
        {state.report().message} {state.error()}
      </Text>
    );
  }
  const fixture = createClientFixture();
  fixture.client.setToolsEnabled(true);
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  expect(view.frame()).toContain('Workspace diff unavailable');
  await state!.refresh();
  await settle();
  expect(view.frame()).toContain(state!.error()!);
  expect(state!.error()).toBeTruthy();
});

test('diff gutters track independent old/new line numbers and source resembling headers', async () => {
  const {parseUnifiedDiff} = await import('../../ui/content/diff');
  const rows = parseUnifiedDiff('--- a\n+++ b\n@@ -8,2 +12,2 @@\n---source\n+++source\n keep');
  expect(rows.filter(row => row.kind === 'removed')).toEqual([{kind: 'removed', text: '---source', oldLine: 8}]);
  expect(rows.filter(row => row.kind === 'added')).toEqual([{kind: 'added', text: '+++source', newLine: 12}]);
  expect(rows.at(-1)).toEqual({kind: 'context', text: ' keep', oldLine: 9, newLine: 13});
});

test('DiffView: signed rows with a gutter sized to the widest number, wrapping and truncation', async () => {
  const {DiffView, diffSummary, diffStats} = await import('../../ui/content/diff');
  const diff = '@@ -9,3 +9,3 @@\n keep\n-hello\n+HELLO world that is long enough to wrap\n tail';
  const view = await renderFeature(() => <DiffView diff={diff} width={20} />);
  await settle();
  expect(
    view
      .frame()!
      .split('\n')
      .map(line => line.trimEnd()),
  ).toEqual(['  9  keep', ' 10 -hello', ' 10 +HELLO world', '     that is long', '     enough to wrap', ' 11  tail']);
  await view.rerender(() => <DiffView diff={diff} width={40} maxLines={2} />);
  await settle();
  expect(view.frame()).toContain('… +2 lines');
  await view.rerender(() => <DiffView diff={'@@ -0,0 +1,2 @@\n+one\n+two'} width={20} variant="new" />);
  await settle();
  expect(
    view
      .frame()!
      .split('\n')
      .map(line => line.trimEnd()),
  ).toEqual([' 1 one', ' 2 two']);
  expect(diffSummary(diffStats('@@ -1 +1,2 @@\n-a\n+b\n+c'))).toBe('Added 2 lines, removed 1 line');
  expect(diffSummary({added: 0, removed: 3})).toBe('Removed 3 lines');
  expect(diffSummary({added: 1, removed: 0})).toBe('Added 1 line');
});

test('late refresh of an old base cannot replace the selected comparison', async () => {
  let state!: ReturnType<typeof useDiff>;
  const complete = new Map<string, (value: WorkspaceDiffReport) => void>();
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({...report, base: options?.base ?? 'session'}),
    refreshWorkspaceDiff: options =>
      new Promise(resolve => {
        complete.set(options?.base ?? 'session', resolve);
      }),
  });
  fixture.client.setToolsEnabled(true);
  function Harness() {
    state = useDiff();
    return <Text>{state.report().base}</Text>;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  const old = state.refresh('uncommitted');
  const next = state.refresh('branch');
  complete.get('branch')!({...report, base: 'branch'});
  await next;
  await settle();
  expect(view.frame()).toContain('branch');
  complete.get('uncommitted')!({...report, base: 'uncommitted'});
  await old;
  await settle();
  expect(view.frame()).toContain('branch');
  expect(view.frame()).not.toContain('uncommitted');
});

test('mount before consent, enable tools, and open the panel reads the current SDK report', async () => {
  let state!: ReturnType<typeof useDiff>;
  const fixture = createClientFixture({getWorkspaceDiff: () => ({...report, state: 'ready', base: 'session'})});
  const [open, setOpen] = createSignal(false);
  function Harness() {
    state = useDiff();
    return <>{open() ? <Diff report={state.report()} width={120} /> : <Text>{state.report().message}</Text>}</>;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  expect(view.frame()).toContain('Folder consent required.');
  // Opening before the startup effect runs captures the SDK consent report.
  const opening = state.refresh();
  fixture.client.setToolsEnabled(true);
  await opening;
  setOpen(true);
  await settle();
  expect(view.frame()).toContain('a.ts');
  expect(view.frame()).not.toContain('Folder consent required.');
});

test('default source shows uncommitted changes when the session baseline is empty', async () => {
  let state!: ReturnType<typeof useDiff>;
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({
      ...report,
      base: options?.base,
      files: options?.base === 'session' ? [] : report.files,
    }),
  });
  fixture.client.setToolsEnabled(true);
  function Harness() {
    state = useDiff();
    return <Diff report={state.report()} width={120} />;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  await state.refresh();
  await settle();
  expect(state.report().base).toBe('uncommitted');
  expect(view.frame()).toContain('a.ts');
});

test('consent revocation hides files and re-enabling refreshes without reopening', async () => {
  let state!: ReturnType<typeof useDiff>;
  let current = {...report, base: 'uncommitted' as const};
  const fixture = createClientFixture({getWorkspaceDiff: () => current});
  function Harness() {
    state = useDiff(true);
    return <Diff report={state.report()} width={120} />;
  }
  fixture.client.setToolsEnabled(true);
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  expect(view.frame()).toContain('a.ts');
  fixture.client.setToolsEnabled(false);
  await settle();
  expect(view.frame()).toContain('Folder consent required.');
  expect(view.frame()).not.toContain('a.ts');
  current = {...current, files: [], totalAdditions: 0, totalDeletions: 0};
  fixture.client.setToolsEnabled(true);
  await settle();
  expect(view.frame()).toContain('No changes');
  expect(view.frame()).not.toContain('Folder consent required.');
});

test('opening refreshes even when mounted while tools were disabled', async () => {
  let cached: WorkspaceDiffReport = {...report, files: [], message: 'Not inspected.'};
  const fixture = createClientFixture({
    getWorkspaceDiff: () => cached,
    refreshWorkspaceDiff: async options => (cached = {...report, base: options?.base}),
  });
  const [open, setOpen] = createSignal(false);
  function Harness() {
    const state = useDiff(open);
    return <>{open() ? <Diff report={state.report()} width={120} /> : <Text>{state.report().message}</Text>}</>;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  expect(view.frame()).toContain('Folder consent required.');
  fixture.client.setToolsEnabled(true);
  setOpen(true);
  await settle();
  expect(view.frame()).toContain('a.ts');
  // A subsequent open must inspect again, including external working-tree edits.
  setOpen(false);
  await settle();
  cached = {...report, files: [], message: 'No changes', totalAdditions: 0, totalDeletions: 0};
  fixture.ports.refreshWorkspaceDiff = async options => ({...cached, base: options?.base});
  setOpen(true);
  await settle();
  expect(view.frame()).toContain('No changes');
  expect(view.frame()).not.toContain('a.ts');
});

test('session changes reset the source, re-read the baseline, and discard the previous session refresh', async () => {
  let state!: ReturnType<typeof useDiff>;
  let baseline = report;
  let finish!: (value: WorkspaceDiffReport) => void;
  const selection = {accountId: '11111111-1111-4111-8111-111111111111', modelId: 'fixture'};
  const fixture = createClientFixture({
    resolveSelection: () => selection,
    startSession: () => ({id: 'new-session', selection, messages: []}),
    getWorkspaceDiff: options => ({...baseline, base: options?.base}),
    refreshWorkspaceDiff: options =>
      options?.base === 'branch'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({...baseline, base: options?.base}),
  });
  fixture.client.setToolsEnabled(true);
  function Harness() {
    state = useDiff();
    return <Diff report={state.report()} width={120} />;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  const old = state.refresh('branch');
  baseline = {...report, files: [], totalAdditions: 0, totalDeletions: 0};
  fixture.client.createSession();
  await settle();
  expect(state.report().base).toBe('uncommitted');
  expect(view.frame()).toContain('No changes');
  finish({...report, base: 'branch'});
  await old;
  await settle();
  expect(view.frame()).not.toContain('a.ts');
  expect(state.report().base).toBe('uncommitted');
});

test('a failed open refresh shows a reason in the panel body', async () => {
  const fixture = createClientFixture({
    getWorkspaceDiff: () => ({...report, files: []}),
    refreshWorkspaceDiff: async () => {
      throw new Error('unavailable');
    },
  });
  fixture.client.setToolsEnabled(true);
  function Harness() {
    const state = useDiff(true);
    return <Diff report={state.report()} width={120} />;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  expect(view.frame()).toContain('unavailable');
});

test('hidden diff invalidates a session change without starting a competing review refresh', async () => {
  let refreshes = 0;
  const fixture = createClientFixture({
    resumeSession: () => ({id: 'old-session', selection: {accountId: 'account', modelId: 'model'}, messages: []}),
    getWorkspaceDiff: () => report,
    refreshWorkspaceDiff: async () => {
      refreshes++;
      return report;
    },
  });
  fixture.client.setToolsEnabled(true);
  fixture.client.resumeSession('old-session');
  function Harness() {
    const state = useDiff(false);
    return <Text>{state.report().files.length}</Text>;
  }
  await renderFeature(() => <Harness />, {fixture});
  await settle();
  fixture.client.clearSessionView();
  await settle();
  expect(refreshes).toBe(0);
});

test('source refresh retains inspected capabilities and source until the next source is ready', async () => {
  let state!: ReturnType<typeof useDiff>;
  let finish!: (value: WorkspaceDiffReport) => void;
  const inspected: WorkspaceDiffReport = {
    ...report,
    base: 'uncommitted',
    capabilities: {
      session: {available: false, reason: 'No session'},
      uncommitted: {available: true},
      branch: {available: true},
    },
  };
  const fixture = createClientFixture({
    getWorkspaceDiff: options =>
      options?.base === 'branch' ? {...report, base: 'branch', files: [], message: 'Diff not loaded.'} : inspected,
    refreshWorkspaceDiff: () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  });
  fixture.client.setToolsEnabled(true);
  function Harness() {
    state = useDiff();
    return <Diff report={state.report()} width={120} />;
  }
  await renderFeature(() => <Harness />, {fixture});
  await settle();
  const pending = state.refresh('branch');
  fixture.client.updateAppearance({animations: {enabled: false}});
  await settle();
  expect(state.report().base).toBe('uncommitted');
  expect(state.report().capabilities).toEqual(inspected.capabilities);
  finish({...inspected, base: 'branch'});
  await pending;
  await settle();
  expect(state.report().base).toBe('branch');
});

test('an uncached source shows loading during inspection and retains the uncommitted default', async () => {
  let state!: ReturnType<typeof useDiff>;
  let finish!: (value: WorkspaceDiffReport) => void;
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({...report, files: [], base: options?.base, message: 'Diff not loaded.'}),
    refreshWorkspaceDiff: () =>
      new Promise(resolve => {
        finish = resolve;
      }),
  });
  fixture.client.setToolsEnabled(true);
  function Harness() {
    state = useDiff();
    return <Diff report={state.report()} width={120} />;
  }
  const view = await renderFeature(() => <Harness />, {fixture});
  await settle();
  const pending = state.refresh();
  await settle();
  expect(view.frame()).toContain('Loading diff…');
  expect(state.report().base).toBe('uncommitted');
  finish({...report, base: 'uncommitted'});
  await pending;
});

for (const size of [
  {width: 40, rows: 15},
  {width: 80, rows: 24},
] as const) {
  test(`DiffDialog fits within ${size.width}x${size.rows} in both file-list and expanded modes`, async () => {
    const manyFiles: WorkspaceDiffReport = {
      ...report,
      base: 'uncommitted',
      capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
      totalAdditions: 20,
      totalDeletions: 1,
      files: Array.from({length: 20}, (_, index) => ({
        path: `src/file-${index}.ts`,
        status: index === 0 ? ('modified' as const) : ('added' as const),
        layer: 'unstaged' as const,
        additions: 1,
        deletions: index === 0 ? 1 : 0,
        lines: [
          ...(index === 0 ? [{type: 'del' as const, oldLine: 1, newLine: null, content: 'before'}] : []),
          ...Array.from({length: 12}, (__, lineAt) => ({
            type: 'add' as const,
            oldLine: null,
            newLine: lineAt + 1,
            content: `line-${index}-${lineAt + 1}`,
          })),
        ],
      })),
    };
    const fixture = createClientFixture({
      getWorkspaceDiff: options => ({...manyFiles, base: options?.base ?? 'uncommitted'}),
      refreshWorkspaceDiff: async options => ({...manyFiles, base: options?.base ?? 'uncommitted'}),
    });
    fixture.client.setToolsEnabled(true);
    const view = await renderFeature(() => <DiffDialog width={size.width} onClose={() => {}} />, {
      fixture,
      width: size.width,
      rows: size.rows,
    });
    await settle();
    await view.flush();
    const listFrame = view.frame()!;
    const listLines = listFrame.split('\n');
    expect(listLines.length).toBeLessThanOrEqual(size.rows);
    for (const line of listLines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(size.width);
    expect(listFrame).toContain('Diff');
    expect(listFrame).toContain('source: Uncommitted');
    expect(listFrame).toContain('src/file-0.ts');
    expect(listFrame).toContain('c copy');
    expect(listFrame).toContain('esc');

    await view.press('\r');
    await settle();
    await view.flush();
    const expandedFrame = view.frame()!;
    const expandedLines = expandedFrame.split('\n');
    expect(expandedLines.length).toBeLessThanOrEqual(size.rows);
    for (const line of expandedLines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(size.width);
    expect(expandedFrame).toContain('esc files');
    expect(expandedFrame).toContain('line-0-1');
  });
}

test('DiffDialog supports base cycling, refresh, clipboard copy, and 2-level Escape', async () => {
  const requested: string[] = [];
  const notices: string[] = [];
  let copied = '';
  let closed = 0;
  const supportedReport: WorkspaceDiffReport = {
    ...report,
    base: 'session',
    capabilities: {
      session: {available: true},
      uncommitted: {available: true},
      branch: {available: true},
    },
  };
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({...supportedReport, base: options?.base ?? 'uncommitted'}),
    refreshWorkspaceDiff: async options => {
      const base = options?.base ?? 'uncommitted';
      requested.push(base);
      return {...supportedReport, base};
    },
  });
  fixture.client.setToolsEnabled(true);
  const view = await renderFeature(
    () => (
      <DiffDialog
        width={80}
        initialBase="uncommitted"
        onClose={() => {
          closed++;
        }}
        onNotice={text => {
          notices.push(text);
        }}
        onCopy={text => {
          copied = text;
          return true;
        }}
      />
    ),
    {fixture, width: 80, rows: 24},
  );
  await settle();
  await view.flush();
  expect(requested[0]).toBe('uncommitted');
  expect(view.frame()).toContain('source: Uncommitted');

  await view.press('r');
  await settle();
  expect(requested.length).toBeGreaterThanOrEqual(2);

  await view.press('\x18');
  await view.press('b');
  await settle();
  await view.flush();
  expect(requested.at(-1)).toBe('branch');
  expect(view.frame()).toContain('source: Branch');

  await view.press('c');
  await settle();
  expect(copied).toContain('a.ts\n-old\n+new');
  expect(notices).toContain('Copied diff to clipboard.');

  await view.press('\r');
  await settle();
  expect(view.frame()).not.toContain('❯ M a.ts');
  expect(view.frame()).toContain('esc files');

  await view.press('\x1b');
  await settle();
  expect(closed).toBe(0);
  expect(view.frame()).toContain('❯ M a.ts');
  expect(view.frame()).toContain('esc close');

  await view.press('\x1b');
  await settle();
  expect(closed).toBe(1);
});

test('DiffDialog keeps 40x15 bounded when base-switch notice wraps onto multiple lines', async () => {
  const unavailableReport: WorkspaceDiffReport = {
    ...report,
    base: 'uncommitted',
    capabilities: {
      session: {available: false, reason: 'Session baseline unavailable in this fixture'},
      uncommitted: {available: false, reason: 'Uncommitted diff failed'},
      branch: {available: false, reason: 'No local default branch configured for repository comparison'},
    },
  };
  const fixture = createClientFixture({
    getWorkspaceDiff: () => unavailableReport,
    refreshWorkspaceDiff: async () => unavailableReport,
  });
  fixture.client.setToolsEnabled(true);
  const view = await renderFeature(() => <DiffDialog width={40} onClose={() => {}} />, {
    fixture,
    width: 40,
    rows: 15,
  });
  await settle();
  await view.flush();
  await view.press('\x18');
  await view.press('b');
  await settle();
  await view.flush();
  const lines = view.frame()!.split('\n');
  expect(lines.length).toBeLessThanOrEqual(15);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  expect(view.frame()).toContain('ctrl+x b');
  expect(view.frame()).toContain('esc');
});

function locateText(frame: string, needle: string): {row: number; column: number} {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
}

test('DiffDialog at 110+ columns renders side-by-side 2-column layout and clickable toolbar/layer/source/footer controls', async () => {
  const requested: string[] = [];
  const notices: string[] = [];
  const copied: string[] = [];
  let closed = 0;
  const wideReport: WorkspaceDiffReport = {
    workspace: '/w',
    gitAvailable: true,
    base: 'uncommitted',
    capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
    totalAdditions: 3,
    totalDeletions: 1,
    files: [
      {
        path: 'src/alpha.ts',
        status: 'modified',
        layer: 'unstaged',
        additions: 1,
        deletions: 1,
        lines: [
          {type: 'del', oldLine: 7, newLine: null, content: 'alphaOld'},
          {type: 'add', oldLine: null, newLine: 7, content: 'alphaNew'},
        ],
      },
      {
        path: 'src/beta.ts',
        status: 'added',
        layer: 'staged',
        additions: 2,
        deletions: 0,
        lines: [
          {type: 'add', oldLine: null, newLine: 1, content: 'betaLine1'},
          {type: 'add', oldLine: null, newLine: 2, content: 'betaLine2'},
        ],
      },
    ],
  };
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({...wideReport, base: options?.base ?? 'uncommitted'}),
    refreshWorkspaceDiff: async options => {
      const base = options?.base ?? 'uncommitted';
      requested.push(base);
      return {...wideReport, base};
    },
  });
  fixture.client.setToolsEnabled(true);
  const view = await renderFeature(
    () => (
      <DiffDialog
        width={116}
        initialBase="uncommitted"
        onClose={() => {
          closed++;
        }}
        onNotice={text => {
          notices.push(text);
        }}
        onCopy={text => {
          copied.push(text);
          return true;
        }}
      />
    ),
    {fixture, width: 116, rows: 28},
  );
  await settle();
  await view.flush();

  const initialFrame = view.frame()!;
  const initialLines = initialFrame.split('\n');
  expect(initialLines.length).toBeLessThanOrEqual(28);
  for (const line of initialLines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(116);

  // Side-by-side layout: left file list row shares the same row as the right divider + diff header/content.
  const firstFileRow = initialLines.find(line => line.includes('❯ M src/alpha.ts'))!;
  expect(firstFileRow).toContain('│');
  expect(firstFileRow).toContain('1/2 src/alpha.ts');
  expect(initialLines.some(line => line.includes('src/beta.ts') && line.includes('│'))).toBe(true);
  expect(initialFrame).toContain('layer:');
  expect(initialFrame).toContain('[all]');
  expect(initialFrame).toContain('[Copy]');
  expect(initialFrame).toContain('[Refresh]');
  expect(initialFrame).toContain('[Full]');
  expect(initialFrame).toContain('source: Uncommitted ▾');

  // Click second file in left column -> right column updates to beta.ts.
  const betaFilePos = locateText(initialFrame, 'src/beta.ts');
  await view.mockMouse.click(betaFilePos.column + 1, betaFilePos.row);
  await view.flush();
  expect(view.frame()).toContain('2/2 src/beta.ts');
  expect(view.frame()).toContain('betaLine1');

  // Right-click and shift-click on [Copy] must be ignored.
  const copyPos = locateText(view.frame()!, '[Copy]');
  await view.mockMouse.click(copyPos.column + 1, copyPos.row, 2);
  await view.mockMouse.click(copyPos.column + 1, copyPos.row, 0, {modifiers: {shift: true}});
  await view.flush();
  expect(copied).toEqual([]);

  // Primary click on [Copy] copies the currently selected file (beta.ts).
  await view.mockMouse.click(copyPos.column + 1, copyPos.row, 0);
  await settle();
  expect(copied.at(-1)).toContain('src/beta.ts\n+betaLine1\n+betaLine2');
  expect(notices.at(-1)).toBe('Copied diff to clipboard.');

  // Click [Refresh] triggers a workspace diff refresh.
  const refreshCountBefore = requested.length;
  const refreshPos = locateText(view.frame()!, '[Refresh]');
  await view.mockMouse.click(refreshPos.column + 1, refreshPos.row, 0);
  await settle();
  expect(requested.length).toBeGreaterThan(refreshCountBefore);

  // Click [Full] switches out of side-by-side into full-width expanded diff and shows [Files].
  const fullPos = locateText(view.frame()!, '[Full]');
  await view.mockMouse.click(fullPos.column + 1, fullPos.row, 0);
  await view.flush();
  const fullFrame = view.frame()!;
  expect(fullFrame).toContain('[Files]');
  expect(fullFrame).toContain('esc files');
  expect(fullFrame).not.toContain('❯ A src/beta.ts');
  expect(fullFrame).toContain('betaLine1');

  // Click [Files] restores side-by-side 2-column layout.
  const filesPos = locateText(fullFrame, '[Files]');
  await view.mockMouse.click(filesPos.column + 1, filesPos.row, 0);
  await view.flush();
  const restoredFrame = view.frame()!;
  expect(restoredFrame).toContain('[Full]');
  const restoredRow = restoredFrame.split('\n').find(line => line.includes('src/alpha.ts') && line.includes('│'));
  expect(restoredRow).toBeTruthy();

  // Click layer pill `staged` filters to staged files only.
  const stagedPos = locateText(restoredFrame, 'staged');
  await view.mockMouse.click(stagedPos.column + 1, stagedPos.row, 0);
  await view.flush();
  expect(view.frame()).toContain('[staged]');
  expect(view.frame()).toContain('1/1 src/beta.ts');
  expect(view.frame()).not.toContain('src/alpha.ts');

  // Click layer pill `untracked` shows empty state and disables [Copy].
  const untrackedPos = locateText(view.frame()!, 'untracked');
  await view.mockMouse.click(untrackedPos.column + 1, untrackedPos.row, 0);
  await view.flush();
  expect(view.frame()).toContain('[untracked]');
  expect(view.frame()).toContain('No changes in this view');
  const copiesBeforeEmpty = copied.length;
  const disabledCopyPos = locateText(view.frame()!, '[Copy]');
  await view.mockMouse.click(disabledCopyPos.column + 1, disabledCopyPos.row, 0);
  await settle();
  expect(copied.length).toBe(copiesBeforeEmpty);

  // Click `all` restores both files.
  const allPos = locateText(view.frame()!, 'all');
  await view.mockMouse.click(allPos.column + 1, allPos.row, 0);
  await view.flush();
  expect(view.frame()).toContain('[all]');
  expect(view.frame()).toContain('1/2 src/alpha.ts');

  // Click `source: Uncommitted ▾` cycles to Branch.
  const sourcePos = locateText(view.frame()!, 'source: Uncommitted ▾');
  await view.mockMouse.click(sourcePos.column + 2, sourcePos.row, 0);
  await settle();
  await view.flush();
  expect(requested.at(-1)).toBe('branch');
  expect(view.frame()).toContain('source: Branch ▾');

  // Click `✕` closes the dialog.
  const closePos = locateText(view.frame()!, '✕');
  await view.mockMouse.click(closePos.column, closePos.row, 0);
  await view.flush();
  expect(closed).toBe(1);
});

test('DiffDialog stays stacked single-column below 96 columns (80 and 40 cols) with responsive toolbar', async () => {
  const requested: string[] = [];
  let copied = '';
  let closed = 0;
  const narrowReport: WorkspaceDiffReport = {
    ...report,
    base: 'uncommitted',
    capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
  };
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({...narrowReport, base: options?.base ?? 'uncommitted'}),
    refreshWorkspaceDiff: async options => {
      const base = options?.base ?? 'uncommitted';
      requested.push(base);
      return {...narrowReport, base};
    },
  });
  fixture.client.setToolsEnabled(true);

  const view80 = await renderFeature(
    () => (
      <DiffDialog
        width={80}
        onClose={() => {
          closed++;
        }}
        onCopy={text => {
          copied = text;
          return true;
        }}
      />
    ),
    {fixture, width: 80, rows: 24},
  );
  await settle();
  await view80.flush();
  const frame80 = view80.frame()!;
  const lines80 = frame80.split('\n');
  expect(lines80.length).toBeLessThanOrEqual(24);
  for (const line of lines80) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
  expect(frame80).toContain('layer: all');
  expect(frame80).toContain('[Copy]');
  expect(frame80).toContain('[Refresh]');
  expect(frame80).toContain('[Full]');
  // Single-column stacked layout: file row and diff header are on separate rows without a side-by-side divider.
  const fileRow80 = lines80.find(line => line.includes('❯ M a.ts'))!;
  expect(fileRow80).not.toContain('│');
  expect(fileRow80).not.toContain('1/2 a.ts');

  const layerPos80 = locateText(frame80, 'layer: all');
  await view80.mockMouse.click(layerPos80.column + 1, layerPos80.row, 0);
  await view80.flush();
  expect(view80.frame()).toContain('layer: staged');
  expect(view80.frame()).toContain('1/1 b.ts');

  const copyPos80 = locateText(view80.frame()!, '[Copy]');
  await view80.mockMouse.click(copyPos80.column + 1, copyPos80.row, 0);
  await settle();
  expect(copied).toContain('b.ts\n+other');

  await view80.unmount();

  const view40 = await renderFeature(
    () => (
      <DiffDialog
        width={40}
        onClose={() => {
          closed++;
        }}
        onCopy={text => {
          copied = text;
          return true;
        }}
      />
    ),
    {fixture, width: 40, rows: 15},
  );
  await settle();
  await view40.flush();
  const frame40 = view40.frame()!;
  const lines40 = frame40.split('\n');
  expect(lines40.length).toBeLessThanOrEqual(15);
  for (const line of lines40) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  expect(frame40).toContain('layer: all');
  expect(frame40).not.toContain('[Copy]');
  expect(frame40).not.toContain('[Refresh]');
  expect(lines40.find(line => line.includes('❯ M a.ts'))).not.toContain('│');

  // Clickable footer works even at 40x15.
  copied = '';
  const footerCopy40 = locateText(frame40, 'c copy');
  await view40.mockMouse.click(footerCopy40.column + 1, footerCopy40.row, 0);
  await settle();
  expect(copied).toContain('a.ts\n-old\n+new');

  const footerEsc40 = locateText(view40.frame()!, 'esc');
  await view40.mockMouse.click(footerEsc40.column, footerEsc40.row, 0);
  await view40.flush();
  expect(closed).toBe(1);
});

test('DiffDialog side-by-side keeps many files + generated group bounded and blocks clicks when InputScope is inactive', async () => {
  let copies = 0;
  let refreshes = 0;
  let closed = 0;
  const [scoped, setScoped] = createSignal(false);
  const largeReport: WorkspaceDiffReport = {
    workspace: '/w',
    gitAvailable: true,
    base: 'uncommitted',
    capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
    totalAdditions: 400,
    totalDeletions: 0,
    files: [
      ...Array.from({length: 25}, (_, index) => ({
        path: `src/mod-${String(index).padStart(2, '0')}.ts`,
        status: 'modified' as const,
        layer: 'unstaged' as const,
        additions: 30,
        deletions: 0,
        lines: Array.from({length: 30}, (__, lineAt) => ({
          type: 'add' as const,
          oldLine: null,
          newLine: lineAt + 1,
          content: `mod-${index}-line-${lineAt + 1}`,
        })),
      })),
      {
        path: 'tests/generated/snap.ts',
        status: 'added',
        layer: 'staged',
        additions: 1,
        deletions: 0,
        lines: [{type: 'add', oldLine: null, newLine: 1, content: 'gen'}],
      },
    ],
  };
  const fixture = createClientFixture({
    getWorkspaceDiff: options => ({...largeReport, base: options?.base ?? 'uncommitted'}),
    refreshWorkspaceDiff: async options => {
      refreshes++;
      return {...largeReport, base: options?.base ?? 'uncommitted'};
    },
  });
  fixture.client.setToolsEnabled(true);
  const view = await renderFeature(
    () => (
      <InputScope active={scoped()}>
        <DiffDialog
          width={116}
          onClose={() => {
            closed++;
          }}
          onCopy={() => {
            copies++;
            return true;
          }}
        />
      </InputScope>
    ),
    {fixture, width: 116, rows: 24},
  );
  await settle();
  await view.flush();

  const frame = view.frame()!;
  const lines = frame.split('\n');
  expect(lines.length).toBeLessThanOrEqual(24);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(116);
  expect(frame).not.toContain('\x1b[');
  expect(frame).not.toContain('┌');
  expect(frame).toContain('more below');
  expect(frame).toContain('tests/generated (hide)');
  expect(frame).toContain('mod-0-line-16');

  // Inactive InputScope blocks clicks on toolbar pills, source, and close button.
  const refreshesBefore = refreshes;
  for (const needle of ['[Copy]', '[Refresh]', '[Full]', 'source: Uncommitted ▾', '✕']) {
    const pos = locateText(frame, needle);
    await view.mockMouse.click(pos.column, pos.row, 0);
  }
  await settle();
  expect(copies).toBe(0);
  expect(refreshes).toBe(refreshesBefore);
  expect(closed).toBe(0);

  // Re-enabling InputScope restores click handling.
  setScoped(true);
  await view.flush();
  const copyPos = locateText(view.frame()!, '[Copy]');
  await view.mockMouse.click(copyPos.column + 1, copyPos.row, 0);
  await settle();
  expect(copies).toBe(1);
});
