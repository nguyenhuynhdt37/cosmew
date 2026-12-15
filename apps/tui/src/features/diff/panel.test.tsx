/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {cleanup} from '../../testing/feature-harnesses/diff-harness';
import type {WorkspaceDiffReport} from '@cosmew/contracts';
import {renderFeature, settle} from '../../testing/feature-harnesses/diff-harness';
import {DiffSidePanel} from './panel/main';
import {diffPanelLayout} from './logic';
import {workspaceUnifiedDiff, workspaceViewRows} from './logic';
afterEach(cleanup);
const report: WorkspaceDiffReport = {
  workspace: '/w',
  gitAvailable: true,
  state: 'ready',
  totalAdditions: 1,
  totalDeletions: 1,
  files: [
    {
      path: 'a.txt',
      status: 'modified',
      additions: 1,
      deletions: 1,
      lines: [
        {type: 'del', oldLine: 7, newLine: null, content: 'hello'},
        {type: 'add', oldLine: null, newLine: 12, content: 'HELLO'},
        {type: 'context', oldLine: 8, newLine: 13, content: 'world'},
      ],
    },
    {
      path: 'b.txt',
      status: 'added',
      additions: 1,
      deletions: 0,
      lines: [{type: 'add', oldLine: null, newLine: 1, content: 'next file'}],
    },
  ],
};
test('responsive pane reserves 52 body columns only from 110 columns upward', () => {
  expect(diffPanelLayout(109, true)).toEqual({visible: false, mainWidth: 109, panelWidth: 0});
  expect(diffPanelLayout(110, true)).toEqual({visible: true, mainWidth: 56, panelWidth: 54});
  expect(diffPanelLayout(120, true).mainWidth).toBe(66);
  expect(diffPanelLayout(120, false)).toEqual({visible: false, mainWidth: 120, panelWidth: 0});
});
test('reconstructed diff retains SDK old/new numbers across hunks', () => {
  const file = report.files[0]!;
  const rows = workspaceViewRows({
    ...file,
    lines: [...file.lines, {type: 'add', oldLine: null, newLine: 50, content: 'later'}],
  });
  expect(rows.find(row => row.kind === 'removed')?.oldLine).toBe(7);
  expect(rows.find(row => row.kind === 'added')?.newLine).toBe(12);
  expect(rows.at(-1)?.newLine).toBe(50);
});
test('pane renders reference structure, SDK rows, modified keys and truthful unsupported bases', async () => {
  let notice = '';
  const view = await renderFeature(() => (
    <DiffSidePanel
      report={report}
      height={24}
      onNotice={text => {
        notice = text;
      }}
    />
  ));
  await settle();
  const frame = view.frame()!;
  expect(frame).toContain('source: Current');
  expect(frame).toContain('modified');
  expect(frame).toContain('7 -hello');
  expect(frame).toContain('12 +HELLO');
  expect(frame).not.toContain('\x1b[');
  expect(frame.split('\n')).toHaveLength(24);
  await view.press('\x1b[1;5B');
  await settle();
  expect(view.frame()).toContain('next file');
  await view.press('\x18');
  await view.press('b');
  await settle();
  expect(notice).toBe('');
  expect(view.frame()).toContain('Comparison bases unavailable');
  expect(view.frame()).toContain('source: Current');
});
test('shrinking reports clamps stale file selection and small panes retain their bounds', async () => {
  const [current, setCurrent] = createSignal(report);
  const view = await renderFeature(() => <DiffSidePanel report={current()} height={12} />);
  await settle();
  await view.press('\x1b[1;5B');
  await settle();
  setCurrent({...report, files: [], message: 'Git access denied'});
  await settle();
  expect(view.frame()).toContain('Git access denied');
  expect(view.frame()!.split('\n').length).toBeLessThanOrEqual(12);
});
test('focused paging reaches the last row and clamps repeated page-down; inactive pane ignores keys', async () => {
  const longReport = {
    ...report,
    files: [
      {
        ...report.files[0]!,
        lines: Array.from({length: 50}, (_, at) => ({
          type: 'add' as const,
          oldLine: null,
          newLine: at + 1,
          content: `row-${at + 1}`,
        })),
      },
    ],
  };
  const [active, setActive] = createSignal(true);
  const [current, setCurrent] = createSignal<WorkspaceDiffReport>(longReport);
  const view = await renderFeature(() => <DiffSidePanel report={current()} height={18} focused isActive={active()} />);
  await settle();
  expect(view.frame()).toContain('row-1');
  expect(view.frame()).not.toContain('row-50');
  await view.press('\r'); // Paging operates on the body after Enter.
  await settle();
  await view.press('G');
  await settle();
  expect(view.frame()).toContain('row-50');
  await view.press('\x1b[6~');
  await settle();
  expect(view.frame()).toContain('row-50');
  await view.press('g');
  await settle();
  expect(view.frame()).toContain('row-1');
  setCurrent(report);
  setActive(false);
  await settle();
  await view.press('\x1b[1;5B');
  await settle();
  expect(view.frame()).not.toContain('next file');
});
test('Enter opens the file, Esc returns to the list before closing, and source arrows report unsupported', async () => {
  let closed = 0;
  let notice = '';
  const view = await renderFeature(() => (
    <DiffSidePanel
      report={report}
      focused
      height={24}
      onClose={() => {
        closed++;
      }}
      onNotice={text => {
        notice = text;
      }}
    />
  ));
  await settle();
  await view.press('\r');
  await settle();
  expect(view.frame()).not.toContain('b.txt');
  await view.press('\x1b');
  await settle();
  expect(closed).toBe(0);
  expect(view.frame()).toContain('b.txt');
  await view.press('\x1b[C');
  await settle();
  expect(notice).toBe('');
  expect(view.frame()).toContain('Comparison bases unavailable');
  expect(view.frame()).toContain('source: Current');
  await view.press('\x1b');
  await settle();
  expect(closed).toBe(1);
});
test('Ctrl+X B cycles real comparison bases and skips unavailable bases with their reason', async () => {
  let selected = 'session',
    notice = '';
  const supported = {
    ...report,
    base: 'session' as const,
    capabilities: {
      session: {available: true},
      uncommitted: {available: true},
      branch: {available: false, reason: 'Detached HEAD'},
    },
  };
  const change = (base: string) => {
    selected = base;
  };
  const view = await renderFeature(() => (
    <DiffSidePanel
      report={supported}
      onChangeBase={change}
      onNotice={text => {
        notice = text;
      }}
    />
  ));
  await settle();
  await view.press('\x18');
  await view.press('b');
  await settle();
  expect(selected).toBe('uncommitted');
  await view.rerender(() => (
    <DiffSidePanel
      report={{...supported, base: 'uncommitted'}}
      onChangeBase={change}
      onNotice={text => {
        notice = text;
      }}
    />
  ));
  await settle();
  expect(view.frame()).toContain('source: Uncommitted');
  await view.press('\x18');
  await view.press('b');
  await settle();
  expect(selected).toBe('session');
  expect(notice).toBe('');
  expect(view.frame()).toContain('Detached HEAD');
  expect(view.frame()).toContain('Branch unavailable');
  await view.rerender(() => (
    <DiffSidePanel
      report={{...supported, base: 'branch', capabilities: {...supported.capabilities, branch: {available: true}}}}
      onChangeBase={change}
    />
  ));
  await settle();
  expect(view.frame()).toContain('source: Branch');
});

test('mode-only file changes show metadata in the side panel', async () => {
  const view = await renderFeature(() => (
    <DiffSidePanel
      report={{
        ...report,
        files: [
          {
            ...report.files[0]!,
            additions: 0,
            deletions: 0,
            lines: [
              {type: 'hunk', oldLine: null, newLine: null, content: 'old mode 100644'},
              {type: 'hunk', oldLine: null, newLine: null, content: 'new mode 100755'},
            ],
          },
        ],
      }}
    />
  ));
  await settle();
  expect(view.frame()).toContain('old mode 100644');
  expect(view.frame()).toContain('new mode 100755');
});

for (const scenario of [
  {name: 'changes', value: {...report, base: 'uncommitted' as const}, text: '12 +HELLO'},
  {name: 'empty', value: {...report, files: [], totalAdditions: 0, totalDeletions: 0}, text: 'No changes'},
  {
    name: 'denied',
    value: {
      ...report,
      state: 'denied' as const,
      gitAvailable: false,
      files: [],
      totalAdditions: 0,
      totalDeletions: 0,
      message: 'Folder consent required.',
    },
    text: 'Folder consent required.',
  },
  {
    name: 'branch error',
    value: {
      ...report,
      base: 'branch' as const,
      state: 'error' as const,
      files: [],
      message: 'No local default branch or merge base. No network fetch is performed.',
    },
    text: 'No local default branch or merge base.',
  },
]) {
  test(`120-column frame: ${scenario.name} has a visible body`, async () => {
    const {Box} = await import('../../ui/primitives/primitives');
    const layout = diffPanelLayout(120, true);
    const view = await renderFeature(() => (
      <Box width={120} height={30}>
        <Box width={layout.mainWidth} />
        <DiffSidePanel report={scenario.value} width={layout.panelWidth} height={30} />
      </Box>
    ));
    await settle();
    const frame = view.frame()!;
    expect(frame).toContain(scenario.text);
    expect(frame.split('\n')).toHaveLength(30);
    for (const row of frame.split('\n')) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(120);
    if (scenario.name === 'changes') expect(frame).toContain('source: Uncommitted');
  });
}

test('identical capability failures appear once in the panel and never in transcript notices', async () => {
  const reason = 'Git inspection exceeded its aggregate deadline.';
  let notices = 0;
  const view = await renderFeature(() => (
    <DiffSidePanel
      report={{
        ...report,
        base: 'uncommitted',
        capabilities: {
          session: {available: false, reason},
          uncommitted: {available: false, reason},
          branch: {available: false, reason},
        },
      }}
      onChangeBase={() => {}}
      onNotice={() => {
        notices++;
      }}
      height={30}
    />
  ));
  await settle();
  await view.press('\x18');
  await view.press('b');
  await settle();
  expect(view.frame()!.split(reason)).toHaveLength(2);
  expect(notices).toBe(0);
  expect(view.frame()).toContain('source: Uncommitted');
});

for (const width of [40, 80, 120]) {
  test(`U3 diff dialog aligns status letters, +/- counts and bold hunk headers at ${width} columns`, async () => {
    const {Diff} = await import('./views/diff-view');
    const {ThemeEngine} = await import('../../theme/engine');
    const {TextAttributes} = await import('@opentui/core');
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
    await theme.setTheme('dark');
    const aligned: WorkspaceDiffReport = {
      workspace: '/w',
      gitAvailable: true,
      state: 'ready',
      totalAdditions: 123,
      totalDeletions: 20,
      files: [
        {
          path: 'src/a.ts',
          status: 'modified',
          additions: 1,
          deletions: 1,
          lines: [
            {type: 'hunk', oldLine: null, newLine: null, content: '@@ -1,2 +1,2 @@ function a()'},
            {type: 'del', oldLine: 1, newLine: null, content: 'old'},
            {type: 'add', oldLine: null, newLine: 1, content: 'new'},
          ],
        },
        {
          path: 'src/b.ts',
          status: 'added',
          additions: 120,
          deletions: 4,
          lines: [{type: 'add', oldLine: null, newLine: 1, content: 'added'}],
        },
        {
          path: 'src/c.ts',
          status: 'deleted',
          additions: 2,
          deletions: 15,
          lines: [{type: 'del', oldLine: 1, newLine: null, content: 'removed'}],
        },
      ],
    };
    const {renderSolid} = await import('../../testing/render-solid');
    const view = await renderSolid(() => <Diff report={aligned} width={width} maxLines={6} />, {
      width,
      rows: 20,
      themeEngine: theme,
    });
    try {
      const lines = view.frame().split('\n');
      const rowA = lines.find(line => line.includes('src/a.ts'))!;
      const rowB = lines.find(line => line.includes('src/b.ts'))!;
      const rowC = lines.find(line => line.includes('src/c.ts'))!;
      expect(rowA.indexOf('M')).toBe(2);
      expect(rowB.indexOf('A')).toBe(2);
      expect(rowC.indexOf('D')).toBe(2);
      expect(rowA.lastIndexOf('-1') + 2).toBe(rowB.lastIndexOf('-4') + 2);
      expect(rowA.lastIndexOf('-1') + 2).toBe(rowC.lastIndexOf('-15') + 3);
      const minusColA = rowA.lastIndexOf('-1') - 1;
      const minusColB = rowB.lastIndexOf('-4') - 1;
      const minusColC = rowC.lastIndexOf('-15');
      expect(minusColA).toBe(minusColB);
      expect(minusColB).toBe(minusColC);
      const hunkSpan = view
        .captureSpans()
        .lines.flatMap(line => line.spans)
        .find(span => span.text.includes('@@ -1,2 +1,2 @@'));
      expect(Boolean(hunkSpan && hunkSpan.attributes & TextAttributes.BOLD)).toBe(true);
    } finally {
      await view.unmount();
    }
  });
}

test('wheel scroll on DiffSidePanel file list or diff body never calls onFocus; click calls onFocus', async () => {
  const manyFiles: WorkspaceDiffReport = {
    ...report,
    files: Array.from({length: 12}, (_, index) => ({
      path: `file-${index}.ts`,
      status: 'modified' as const,
      additions: 30,
      deletions: 0,
      lines: Array.from({length: 30}, (__, lineAt) => ({
        type: 'add' as const,
        oldLine: null,
        newLine: lineAt + 1,
        content: `file-${index}-row-${lineAt + 1}`,
      })),
    })),
  };
  let focuses = 0;
  const view = await renderFeature(
    () => (
      <DiffSidePanel
        report={manyFiles}
        width={54}
        height={24}
        focused={false}
        onFocus={() => {
          focuses++;
        }}
      />
    ),
    {width: 54, rows: 24},
  );
  await settle();

  // Wheel scroll inside file list (0-based row 4) updates selection without stealing focus.
  await view.mockMouse.scroll(10, 4, 'down');
  await view.flush();
  expect(view.frame()).toContain('file-3-row-1');
  expect(focuses).toBe(0);

  // Wheel scroll inside diff body (0-based row 19) scrolls rows without stealing focus.
  await view.mockMouse.scroll(10, 19, 'down');
  await view.flush();
  expect(view.frame()).not.toContain('file-3-row-1\n');
  expect(view.frame()).toContain('file-3-row-4');
  expect(focuses).toBe(0);

  // Clicking on the diff body moves focus to the side panel.
  await view.mockMouse.click(10, 19);
  await view.flush();
  expect(focuses).toBe(1);
});

test('DiffSidePanel renders truthful footers across all 3 states and keeps narrow widths bounded', async () => {
  const [focused, setFocused] = createSignal(false);
  const view = await renderFeature(() => <DiffSidePanel report={report} width={54} height={24} focused={focused()} />, {
    width: 54,
    rows: 24,
  });
  await settle();
  expect(view.frame()).toContain('tab focus · ctrl+x b source');
  expect(view.frame()).toContain('ctrl+↑/ctrl+↓ files');

  setFocused(true);
  await settle();
  expect(view.frame()).toContain('↑/↓ files · enter open · c copy');
  expect(view.frame()).toContain('ctrl+x b source · tab prompt');

  await view.press('\r');
  await settle();
  expect(view.frame()).toContain('↑/↓/pgdn scroll · c copy · esc files');

  await view.rerender(() => <DiffSidePanel report={report} width={32} height={24} focused />);
  await settle();
  for (const row of view.frame()!.split('\n')) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(32);
});

test('DiffSidePanel copies unified diff on c key and reports file notice when focused', async () => {
  let copied = '';
  let notice = '';
  const [focused, setFocused] = createSignal(false);
  const view = await renderFeature(() => (
    <DiffSidePanel
      report={report}
      width={54}
      height={24}
      focused={focused()}
      onCopy={text => {
        copied = text;
        return true;
      }}
      onNotice={text => {
        notice = text;
      }}
    />
  ));
  await settle();
  await view.press('c');
  await settle();
  expect(copied).toBe('');
  expect(notice).toBe('');

  setFocused(true);
  await settle();
  await view.press('c');
  await settle();
  expect(copied).toBe(workspaceUnifiedDiff(report.files[0]!));
  expect(notice).toBe('Copied diff for a.txt');

  await view.press('j');
  await settle();
  await view.press('c');
  await settle();
  expect(copied).toBe(workspaceUnifiedDiff(report.files[1]!));
  expect(notice).toBe('Copied diff for b.txt');
});

test('wrapped multi-line baseNotice reserves exact physical rows without overflowing or hiding tail lines', async () => {
  const longReason =
    'Repository comparison is currently unavailable because the git merge-base calculation exceeded the configured local workspace timeout.';
  const longFileReport: WorkspaceDiffReport = {
    ...report,
    base: 'uncommitted',
    capabilities: {
      session: {available: false, reason: 'Session diff disabled'},
      uncommitted: {available: false, reason: 'Uncommitted disabled'},
      branch: {available: false, reason: longReason},
    },
    files: [
      {
        ...report.files[0]!,
        lines: Array.from({length: 40}, (_, index) => ({
          type: 'add' as const,
          oldLine: null,
          newLine: index + 1,
          content: `tail-check-row-${index + 1}`,
        })),
      },
    ],
  };
  const view = await renderFeature(() => (
    <DiffSidePanel report={longFileReport} width={54} height={22} focused onChangeBase={() => {}} />
  ));
  await settle();

  await view.press('\x18');
  await view.press('b');
  await settle();
  const lines = view.frame()!.split('\n');
  expect(lines).toHaveLength(22);
  for (const row of lines) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(54);
  expect(view.frame()).toContain('exceeded the configured local workspace');
  expect(view.frame()).toContain('ctrl+x b source · tab prompt');

  await view.press('\r');
  await settle();
  await view.press('G');
  await settle();
  expect(view.frame()).toContain('tail-check-row-40');
});

function locatePanelText(frame: string, needle: string): {row: number; column: number} {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
}

test('DiffSidePanel supports mouse clicks for source, close, file-header expand toggle, and footer copy/actions at 44 cols', async () => {
  const [focused, setFocused] = createSignal(false);
  const [active, setActive] = createSignal(true);
  const [base, setBase] = createSignal<'session' | 'uncommitted' | 'branch'>('uncommitted');
  const copied: string[] = [];
  const notices: string[] = [];
  let closed = 0;
  let focusCalls = 0;
  let blurCalls = 0;
  const supportedReport: WorkspaceDiffReport = {
    ...report,
    base: 'uncommitted',
    capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
  };
  const view = await renderFeature(
    () => (
      <DiffSidePanel
        report={{...supportedReport, base: base()}}
        width={44}
        height={24}
        isActive={active()}
        focused={focused()}
        onFocus={() => {
          focusCalls++;
          setFocused(true);
        }}
        onBlur={() => {
          blurCalls++;
          setFocused(false);
        }}
        onClose={() => {
          closed++;
        }}
        onChangeBase={next => {
          setBase(next);
        }}
        onCopy={text => {
          copied.push(text);
          return true;
        }}
        onNotice={text => {
          notices.push(text);
        }}
      />
    ),
    {width: 44, rows: 24},
  );
  await settle();

  const initialFrame = view.frame()!;
  expect(initialFrame.split('\n')).toHaveLength(24);
  for (const row of initialFrame.split('\n')) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(44);
  expect(initialFrame).toContain('ctrl+↑/ctrl+↓ files · copy');

  // Unfocused click on `copy` copies current file without stealing focus.
  const copyUnfocused = locatePanelText(initialFrame, 'copy');
  await view.mockMouse.click(copyUnfocused.column + 1, copyUnfocused.row, 2);
  await view.mockMouse.click(copyUnfocused.column + 1, copyUnfocused.row, 0, {modifiers: {shift: true}});
  await view.flush();
  expect(copied).toEqual([]);
  await view.mockMouse.click(copyUnfocused.column + 1, copyUnfocused.row, 0);
  await settle();
  expect(copied.at(-1)).toBe(workspaceUnifiedDiff(report.files[0]!));
  expect(notices.at(-1)).toBe('Copied diff for a.txt');
  expect(focusCalls).toBe(0);

  // Click `source: Uncommitted ▾` cycles base to Branch without stealing focus.
  const sourcePos = locatePanelText(view.frame()!, 'source: Uncommitted ▾');
  await view.mockMouse.click(sourcePos.column + 2, sourcePos.row, 0);
  await view.flush();
  expect(base()).toBe('branch');
  expect(view.frame()).toContain('source: Branch ▾');
  expect(focusCalls).toBe(0);

  // Click file header toggles expanded mode (hides file list and focuses panel) and clicking again restores list.
  const headerPos = locatePanelText(view.frame()!, '1/2 a.txt');
  await view.mockMouse.click(headerPos.column + 2, headerPos.row, 0);
  await view.flush();
  const expandedFrame = view.frame()!;
  expect(expandedFrame.split('\n')).toHaveLength(24);
  for (const row of expandedFrame.split('\n')) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(44);
  expect(expandedFrame).not.toContain('❯ M a.txt');
  expect(expandedFrame).toContain('esc files');
  expect(focused()).toBe(true);

  // Click `c copy` on focused expanded footer copies again.
  const copyFocused = locatePanelText(expandedFrame, 'c copy');
  await view.mockMouse.click(copyFocused.column + 1, copyFocused.row, 0);
  await settle();
  expect(copied).toHaveLength(2);

  // Click file header again collapses back to file list.
  const headerExpandedPos = locatePanelText(view.frame()!, '1/2 a.txt');
  await view.mockMouse.click(headerExpandedPos.column + 2, headerExpandedPos.row, 0);
  await view.flush();
  expect(view.frame()).toContain('❯ M a.txt');
  expect(view.frame()).toContain('enter open');

  // Click `tab prompt` blurs focus back to composer.
  const promptPos = locatePanelText(view.frame()!, 'tab prompt');
  await view.mockMouse.click(promptPos.column + 1, promptPos.row, 0);
  await view.flush();
  expect(blurCalls).toBe(1);
  expect(focused()).toBe(false);

  // Inactive panel ignores close/source clicks.
  setActive(false);
  await view.flush();
  const closePos = locatePanelText(view.frame()!, '✕');
  await view.mockMouse.click(closePos.column, closePos.row, 0);
  await view.flush();
  expect(closed).toBe(0);

  // Active panel closes on `✕` click without calling onFocus.
  setActive(true);
  await view.flush();
  const focusBeforeClose = focusCalls;
  await view.mockMouse.click(closePos.column, closePos.row, 0);
  await view.flush();
  expect(closed).toBe(1);
  expect(focusCalls).toBe(focusBeforeClose);
});
