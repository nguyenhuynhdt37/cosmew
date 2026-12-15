/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {stringCells} from '../../ui/primitives/text-line';
import {dialogFixture} from '../../testing/dialog-fixture';
import {PlanApprovalDialog} from './main';
import {renderSolid} from '../../testing/render-solid';
const views: Awaited<ReturnType<typeof renderSolid>>[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});
async function renderDialog(tree: () => JSX.Element, options: {fixture?: ReturnType<typeof dialogFixture>} = {}) {
  const view = await renderSolid(tree, {client: options.fixture?.client, width: 80, rows: 40});
  views.push(view);
  return {...view, lastFrame: view.frame};
}
function setup(extra: Parameters<typeof dialogFixture>[0] = {}) {
  const fixture = dialogFixture({
    ...extra,
    startSession: () => ({id: 's', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
  });
  fixture.client.createSession();
  fixture.client.setPermissionMode('plan');
  fixture.client.setUserInputAvailable(true);
  const abort = new AbortController();
  const pending = fixture.client.proposePlan('# Add subtract\n' + 'Plan detail\n'.repeat(30), abort.signal);
  return {fixture, abort, pending};
}
test('plan choices remain reachable in 80x12; only explicit approval changes mode', async () => {
  const {fixture, abort, pending} = setup();
  const view = await renderDialog(
    () => (
      <LiveDialog rows={12}>
        <PlanApprovalDialog width={80} visibleRows={2} onCancel={() => abort.abort()} />
      </LiveDialog>
    ),
    {fixture},
  );
  await view.flush();
  expect(view.lastFrame()!.split('\n').length).toBeLessThanOrEqual(12);
  expect(view.lastFrame()).toContain('Yes, manually approve edits');
  expect(view.lastFrame()).toContain('Tell Cosmew what to change');
  expect(fixture.client.permissionMode()).toBe('plan');
  expect(view.lastFrame()).toContain('❯ 1. Yes');
  await view.press('\x07');
  await view.flush();
  expect(view.lastFrame()).toContain('External editor is unavailable');
  await view.press('\x1b[B');
  await view.flush();
  await view.press('\r');
  await view.flush();
  expect(await pending).toEqual({kind: 'approved', mode: 'manual'});
  expect(fixture.client.permissionMode()).toBe('default');
});
test('feedback keeps plan mode and Escape cancels without approval', async () => {
  const {fixture, abort, pending} = setup();
  const view = await renderDialog(() => <PlanApprovalDialog onCancel={() => abort.abort()} />, {fixture});
  await view.flush();
  await view.press('\x1b[B');
  await view.flush();
  await view.press('\x1b[B');
  await view.flush();
  await view.press('Add tests');
  await view.flush();
  expect(fixture.client.pendingPlanApproval()).not.toBeNull();
  expect(fixture.client.permissionMode()).toBe('plan');
  await view.press('\r');
  await view.flush();
  expect(await pending).toEqual({kind: 'feedback', feedback: 'Add tests'});
  expect(fixture.client.permissionMode()).toBe('plan');
  await view.unmount();
  const second = setup();
  const cancelled = second.pending.catch(error => error.code);
  const other = await renderDialog(() => <PlanApprovalDialog onCancel={() => second.abort.abort()} />, {
    fixture: second.fixture,
  });
  await view.flush();
  await other.press('\x1b');
  await view.flush();
  expect(await cancelled).toBe('CANCELLED');
  expect(second.fixture.client.permissionMode()).toBe('plan');
});

test('accept edits is explicit and unavailable proposals cannot be approved late', async () => {
  const {fixture, abort, pending} = setup();
  const view = await renderDialog(() => <PlanApprovalDialog onCancel={() => abort.abort()} />, {fixture});
  await view.flush();
  await view.press('1');
  await view.flush();
  expect(await pending).toEqual({kind: 'approved', mode: 'acceptEdits'});
  expect(fixture.client.permissionMode()).toBe('acceptEdits');
  expect(fixture.client.pendingPlanApproval()).toBeNull();
});

test('late Enter after backend cancellation cannot approve the stale plan or widen permissions', async () => {
  const {fixture, abort, pending} = setup();
  const outcome = pending.catch(error => error.code);
  const view = await renderDialog(() => <PlanApprovalDialog onCancel={() => abort.abort()} />, {fixture});
  await view.flush();
  abort.abort();
  expect(await outcome).toBe('CANCELLED');
  await view.press('1');
  await view.flush();
  expect(fixture.client.pendingPlanApproval()).toBeNull();
  expect(fixture.client.permissionMode()).toBe('plan');
  expect(view.lastFrame()).not.toContain('bypass');
});

test('Shift+Tab approves feedback atomically and Ctrl+G publishes an edited revision without grants', async () => {
  const {fixture, abort, pending} = setup();
  const seen: string[] = [];
  const view = await renderDialog(
    () => (
      <PlanApprovalDialog
        onCancel={() => abort.abort()}
        onEdit={async text => {
          seen.push(text);
          return '# Reviewed revision';
        }}
      />
    ),
    {fixture},
  );
  await view.flush();
  await view.press('\x07');
  await view.flush();
  expect(seen).toHaveLength(1);
  expect(fixture.client.pendingPlanApproval()?.plan).toBe('# Reviewed revision');
  expect(fixture.client.permissionMode()).toBe('plan');
  await view.press('\x1b[B');
  await view.flush();
  await view.press('\x1b[B');
  await view.flush();
  await view.press('Add tests');
  await view.flush();
  await view.press('\x1b[Z');
  await view.flush();
  expect(await pending).toEqual({
    kind: 'approved',
    mode: 'acceptEdits',
    feedback: 'Add tests',
    plan: '# Reviewed revision',
  });
  expect(fixture.client.permissionMode()).toBe('acceptEdits');
});

test('a cancelled pending review refuses the text from an editor still running', async () => {
  const {fixture, abort, pending} = setup();
  const cancelled = pending.catch(error => error.code);
  let finish!: (text: string) => void;
  const view = await renderDialog(
    () => (
      <PlanApprovalDialog
        onCancel={() => abort.abort()}
        onEdit={() =>
          new Promise(resolve => {
            finish = resolve;
          })
        }
      />
    ),
    {fixture},
  );
  await view.flush();
  await view.press('\x07');
  await view.flush();
  abort.abort();
  expect(await cancelled).toBe('CANCELLED');
  finish('# Too late');
  await view.flush();
  expect(fixture.client.pendingPlanApproval()).toBeNull();
  expect(fixture.client.permissionMode()).toBe('plan');
});

test('the footer names the host editor and authoritative artifact path at 80x36', async () => {
  const {fixture, abort, pending} = setup({
    savePlanProposal: (_id, proposal) => ({...proposal, path: '/private/plans/proposal.md'}),
  });
  const cancelled = pending.catch(error => error.code);
  const view = await renderDialog(
    () => (
      <LiveDialog rows={36}>
        <PlanApprovalDialog width={80} editorLabel="Neovim" onCancel={() => abort.abort()} />
      </LiveDialog>
    ),
    {fixture},
  );
  await view.flush();
  expect(view.lastFrame()).toContain('ctrl+g to edit in Neovim · /private/plans/proposal.md');
  expect(view.lastFrame()!.split('\n').length).toBeLessThanOrEqual(36);
  abort.abort();
  expect(await cancelled).toBe('CANCELLED');
});

test('plan diff fences use the shared signed gutter and hanging indent', async () => {
  const {Markdown} = await import('../../ui/content/markdown/main');
  const view = await renderDialog(() => (
    <Markdown text={'```diff\n@@ -0,0 +138,1 @@\n+' + 'x'.repeat(300) + '\n```'} width={40} />
  ));
  await view.flush();
  const rows = view.lastFrame()!.split('\n');
  expect(rows[0]).toContain('@@');
  expect(rows[1]).toStartWith(' 138 +');
  expect(rows.slice(2).every(row => !row.includes('+') && row.startsWith('      '))).toBe(true);
});

for (const width of [40, 80, 120])
  test(`plan approval frame matches Ink at ${width} columns`, async () => {
    const {settle} = await import('../../testing/wait');
    const {fixture, abort, pending} = setup();
    const cancelled = pending.catch(error => error.code);

    const solid = await renderSolid(
      () => <PlanApprovalDialog width={width} visibleRows={2} onCancel={() => abort.abort()} />,
      {client: fixture.client, width, rows: 40},
    );
    try {
      await settle();
      expect(solid.frame()).toMatchSnapshot();
    } finally {
      await solid.unmount();

      abort.abort();
      await cancelled;
    }
  });

test('native plan wheel scrolls and a click only highlights until Enter', async () => {
  const {fixture, abort, pending} = setup();
  const view = await renderSolid(
    () => <PlanApprovalDialog width={80} visibleRows={2} onCancel={() => abort.abort()} />,
    {client: fixture.client, width: 80, rows: 40},
  );
  const row = (text: string) => {
    const at = view
      .frame()
      .split('\n')
      .findIndex(line => line.includes(text));
    expect(at).toBeGreaterThanOrEqual(0);
    return at;
  };
  try {
    await view.mockMouse.scroll(4, row('Plan detail'), 'down');
    await view.flush();
    expect(view.frame()).not.toContain('Add subtract');
    await view.mockMouse.click(5, row('manually approve'));
    await view.flush();
    expect(view.frame()).toContain('❯ 2. Yes, manually approve edits');
    expect(fixture.client.pendingPlanApproval()).not.toBeNull();
    expect(fixture.client.permissionMode()).toBe('plan');
    await view.press('\r');
    expect(await pending).toEqual({kind: 'approved', mode: 'manual'});
  } finally {
    abort.abort();
    await view.unmount();
  }
});

test('plan uses measured light and dark selection and rule colours in native cells', async () => {
  const {readFileSync} = await import('node:fs');
  const {ThemeEngine} = await import('../../theme/engine');
  type ReferenceRun = [number, number, string, string, boolean, boolean, boolean, string];
  const reference = JSON.parse(
    readFileSync(
      new URL(
        '../../../../../docs/delivery/tui-v4/reference/live-120x36/L12-plan-approval.colors.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as [number, ReferenceRun[]][];
  const runs = reference.flatMap(([, entries]) => entries);
  const rgb = (hex: string) => [0, 2, 4].map(at => Number.parseInt(hex.slice(at, at + 2), 16)).join(';');
  const darkSelection = runs.find(run => run[7].includes('❯'))?.[2];
  const darkRule = runs.find(run => run[7].startsWith('▔'))?.[2];
  expect(darkSelection).toBeDefined();
  expect(darkRule).toBeDefined();
  for (const [mode, selection, rule] of [
    ['light', '5;114;126', '52;101;164'],
    ['dark', rgb(darkSelection!), rgb(darkRule!)],
  ] as const) {
    const {fixture, abort, pending} = setup();
    const cancelled = pending.catch(error => error.code);
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}});
    await theme.setTheme(mode);
    const view = await renderSolid(() => <PlanApprovalDialog onCancel={() => abort.abort()} />, {
      client: fixture.client,
      themeEngine: theme,
      width: 80,
      rows: 40,
    });
    try {
      const spans = view.captureSpans().lines.flatMap(line => line.spans);
      const actual = (text: string) =>
        spans
          .find(span => span.text.startsWith(text))
          ?.fg.toInts()
          .slice(0, 3)
          .join(';');
      expect(actual('❯')).toBe(selection);
      expect(actual('▔')).toBe(rule);
    } finally {
      await view.unmount();
      abort.abort();
      await cancelled;
    }
  }
});

test('plan approval displays proposal title/revision, keeps feedback preview across cursor moves, avoids false artifact unavailable notice with onEdit, and Shift+Tab on option 2 moves to option 1', async () => {
  const {fixture, abort, pending} = setup({
    savePlanProposal: (_id, proposal) => ({...proposal, title: 'Parser validation', revision: 2, path: undefined}),
  });
  const cancelled = pending.catch(error => error.code);
  const view = await renderDialog(
    () => <PlanApprovalDialog width={80} onEdit={async text => text} onCancel={() => abort.abort()} />,
    {fixture},
  );
  await view.flush();
  const initial = view.lastFrame()!;
  expect(initial).toContain('Parser validation · Revision 2');
  expect(initial).toContain('Yes, and accept edits automatically (shift+tab)');
  expect(initial).not.toContain('Plan artifact unavailable in this host');

  // Shift+Tab from option 2 moves cursor to option 1 without submitting
  await view.press('\x1b[B');
  expect(view.lastFrame()).toContain('❯ 2. Yes, manually approve edits');
  await view.press('\x1b[Z');
  expect(view.lastFrame()).toContain('❯ 1. Yes, and accept edits automatically');
  expect(fixture.client.pendingPlanApproval()).not.toBeNull();
  expect(fixture.client.permissionMode()).toBe('plan');

  // Typing feedback on option 3 and moving back up keeps feedback preview visible
  await view.press('\x1b[B');
  await view.press('\x1b[B');
  await view.press('Check edge cases');
  await view.press('\x1b[A');
  expect(view.lastFrame()).toContain('❯ 2. Yes, manually approve edits');
  expect(view.lastFrame()).toContain('Feedback: Check edge cases');

  abort.abort();
  expect(await cancelled).toBe('CANCELLED');
});

function locateText(frame: string, needle: string): {col: number; row: number} {
  const lines = frame.split('\n');
  const row = lines.findIndex(line => line.includes(needle));
  expect(row, `expected frame to contain ${JSON.stringify(needle)}`).toBeGreaterThanOrEqual(0);
  const idx = lines[row]!.indexOf(needle);
  return {col: stringCells(lines[row]!.slice(0, idx)) + 1, row};
}

test('plan approval option click only highlights; footer clicks trigger Enter, Ctrl+G editor, and Esc cancel', async () => {
  const {fixture, abort, pending} = setup();
  const edited: string[] = [];
  const view = await renderDialog(
    () => (
      <PlanApprovalDialog
        width={80}
        visibleRows={2}
        onCancel={() => abort.abort()}
        onEdit={async text => {
          edited.push(text);
          return '# Edited via footer click';
        }}
      />
    ),
    {fixture},
  );
  await view.flush();

  // Clicking ctrl+g on footer opens external editor without approving or changing mode.
  const editPos = locateText(view.frame(), 'ctrl+g to edit in $EDITOR');
  await view.mockMouse.click(editPos.col, editPos.row);
  await view.flush();
  expect(edited).toHaveLength(1);
  expect(fixture.client.pendingPlanApproval()?.plan).toBe('# Edited via footer click');
  expect(fixture.client.permissionMode()).toBe('plan');

  // Clicking option 2 only highlights; plan remains pending until clicking Enter to select on footer.
  const manualPos = locateText(view.frame(), '2. Yes, manually approve edits');
  await view.mockMouse.click(manualPos.col, manualPos.row);
  await view.flush();
  expect(view.frame()).toContain('❯ 2. Yes, manually approve edits');
  expect(fixture.client.pendingPlanApproval()).not.toBeNull();
  expect(fixture.client.permissionMode()).toBe('plan');

  const confirmPos = locateText(view.frame(), 'Enter to select');
  await view.mockMouse.click(confirmPos.col, confirmPos.row);
  await view.flush();
  expect(await pending).toEqual({kind: 'approved', mode: 'manual', plan: '# Edited via footer click'});
  expect(fixture.client.permissionMode()).toBe('default');

  // Esc cancel clears feedback first, then Esc to cancel aborts plan approval.
  const second = setup();
  const cancelled = second.pending.catch(error => error.code);
  const view2 = await renderDialog(() => <PlanApprovalDialog width={80} onCancel={() => second.abort.abort()} />, {
    fixture: second.fixture,
  });
  await view2.flush();
  const feedbackPos = locateText(view2.frame(), '3. Tell Cosmew what to change');
  await view2.mockMouse.click(feedbackPos.col, feedbackPos.row);
  await view2.flush();
  await view2.press('Split step 2');
  expect(view2.frame()).toContain('Enter request changes · Esc cancel');

  const clearPos = locateText(view2.frame(), 'Esc cancel');
  await view2.mockMouse.click(clearPos.col, clearPos.row);
  await view2.flush();
  expect(second.fixture.client.pendingPlanApproval()).not.toBeNull();
  expect(view2.frame()).toContain('Enter to select · Esc to cancel');

  const cancelPos = locateText(view2.frame(), 'Esc to cancel');
  await view2.mockMouse.click(cancelPos.col, cancelPos.row);
  await view2.flush();
  expect(await cancelled).toBe('CANCELLED');
  expect(second.fixture.client.permissionMode()).toBe('plan');
});
