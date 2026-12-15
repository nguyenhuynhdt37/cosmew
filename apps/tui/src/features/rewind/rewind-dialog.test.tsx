/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {CheckpointView} from '@cosmew/contracts';
import {dialogFixture, selection} from '../../testing/dialog-fixture';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {RewindDialog} from './main';
import {rewindRows} from '../../shell/commands/result-lines';

const UP = '\x1b[A';
const LEFT = '\x1b[D';
const ENTER = '\r';
const BACKSPACE = '\x7f';

function sampleCheckpoint(overrides: Partial<CheckpointView> = {}): CheckpointView {
  return {
    id: 'cp-rich',
    sessionId: 's',
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    conversationIndex: 0,
    prompt: 'Refactor parser limits',
    promptId: 'p1',
    text: 'Refactor parser limits',
    fileChanges: [
      {path: 'src/parser.ts', additions: 12, deletions: 4},
      {path: 'src/parser.test.ts', additions: 8, deletions: 2},
    ],
    files: 2,
    restorable: true,
    ...overrides,
  };
}

test('rewindRows includes compact time and file count when metadata is present while preserving bare single-file detail', () => {
  const cp = sampleCheckpoint();
  const rows = rewindRows([cp]);
  expect(rows[0]?.meta).toContain('5m ago');
  expect(rows[0]?.meta).toContain('2 files');
  expect(rows[0]?.filesSummary).toContain('2 files: src/parser.ts +12/-4, src/parser.test.ts +8/-2');
  expect(rows[0]?.fileLines).toEqual(['  src/parser.ts +12/-4', '  src/parser.test.ts +8/-2']);
});

test('RewindDialog shows checkpoint time + file count, adapts Restore options by terminal height, supports 1..5 shortcuts and Never mind onCancel', async () => {
  const cp = sampleCheckpoint();
  const calls: string[] = [];
  let cancelled = 0;
  const fixture = dialogFixture({
    startSession: () => ({id: 's', selection, messages: []}),
    checkpoints: () => [cp],
    rewindCheckpoint: async (_session, id, scope) => {
      calls.push(`${id}:${scope}`);
      return {checkpointId: id, scope, restored: true};
    },
  });
  fixture.client.createSession();

  // 1) Compact 40x15 keeps all 5 restore options and Esc back visible with 1-line summary
  const narrow = await renderSolid(
    () => (
      <LiveDialog rows={15}>
        <RewindDialog width={40} onCancel={() => cancelled++} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 40, rows: 15},
  );
  try {
    const listFrame = narrow.frame();
    expect(listFrame).toContain('5m ago · 2 files');
    expect(listFrame).toContain('Current state');
    expect(listFrame).toContain('Enter review restore options');
    await narrow.press(UP);
    await narrow.press(ENTER);
    const confirmFrame = narrow.frame();
    expect(confirmFrame.split('\n').length).toBeLessThanOrEqual(15);
    for (const label of [
      '1. Restore code and conversation',
      '2. Restore conversation only',
      '3. Restore code only',
      '4. Summarize from here',
      '5. Never mind',
      'Esc back',
    ]) {
      expect(confirmFrame).toContain(label);
    }
    // Pressing '5' selects Never mind and calls onCancel cleanly
    await narrow.press('5');
    expect(cancelled).toBe(1);
    expect(calls).toEqual([]);
  } finally {
    await narrow.unmount();
  }

  // 2) Wide 80x24 lists every affected file with +add/-del and executes numeric choice '2'
  const wide = await renderSolid(
    () => (
      <LiveDialog rows={24}>
        <RewindDialog width={80} onCancel={() => cancelled++} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 80, rows: 24},
  );
  try {
    await wide.press(UP);
    await wide.press(ENTER);
    const frame = wide.frame();
    expect(frame).toContain('src/parser.ts +12/-4');
    expect(frame).toContain('src/parser.test.ts +8/-2');
    await wide.press('2');
    await wide.flush();
    expect(calls).toEqual(['cp-rich:conversation']);
  } finally {
    await wide.unmount();
  }
});

test('RewindDialog Summarize input supports cursor editing, Ctrl+V paste, and sliding cursor window', async () => {
  const cp = sampleCheckpoint();
  const submitted: string[] = [];
  const fixture = dialogFixture({
    startSession: () => ({id: 's', selection, messages: []}),
    checkpoints: () => [cp],
    rewindCheckpoint: async (_session, id, scope, _signal, instructions) => {
      submitted.push(`${id}:${scope}:${instructions ?? ''}`);
      return {checkpointId: id, scope, restored: true};
    },
  });
  fixture.client.createSession();

  const view = await renderSolid(() => <RewindDialog width={36} readClipboard={async () => 'tail-note'} />, {
    client: fixture.client,
    width: 36,
    rows: 24,
  });
  try {
    await view.press(UP);
    await view.press(ENTER);
    await view.press('4');
    expect(view.frame()).toContain('Optional focus');

    await view.press('alpha beta');
    await view.press(LEFT);
    await view.press(LEFT);
    await view.press(LEFT);
    await view.press(LEFT);
    await view.press('mid ');
    expect(view.frame()).toContain('alpha mid ▏beta');

    // Ctrl+A jumps to start, Ctrl+E jumps to end, Ctrl+V pastes clipboard
    await view.press('\x01');
    await view.press('start ');
    await view.press('\x05');
    await view.press('\x16');
    await view.flush();
    // Narrow 36-col window slices long text around the cursor with ellipsis
    expect(view.frame()).toContain('…');
    expect(view.frame()).toContain('tail-note▏');

    // Backspace deletes from end, then Enter submits full instructions
    await view.press(BACKSPACE);
    await view.press(ENTER);
    await view.flush();
    expect(submitted).toEqual(['cp-rich:summarize:start alpha mid betatail-not']);
  } finally {
    await view.unmount();
  }
});

test('RewindDialog confirm and summarize views render 2-column checkpoint card at wide width and return on BreadcrumbBar click', async () => {
  const cp = sampleCheckpoint({
    prompt: 'Refactor parser limits and add streaming safeguard tests',
    text: 'Refactor parser limits and add streaming safeguard tests',
  });
  const unRestorable = sampleCheckpoint({
    id: 'cp-chat-only',
    prompt: 'Explain architecture',
    text: 'Explain architecture',
    fileChanges: [],
    files: 0,
    restorable: false,
  });
  const fixture = dialogFixture({
    startSession: () => ({id: 's', selection, messages: []}),
    checkpoints: () => [unRestorable, cp],
  });
  fixture.client.createSession();

  const clickText = async (view: Awaited<ReturnType<typeof renderSolid>>, needle: string) => {
    const lines = view.frame().split('\n');
    const y = lines.findIndex(line => line.includes(needle));
    expect(y).toBeGreaterThanOrEqual(0);
    const x = lines[y]!.indexOf(needle) + 1;
    await view.mockMouse.click(x, y);
    await view.flush();
  };

  const view = await renderSolid(
    () => (
      <LiveDialog rows={28}>
        <RewindDialog width={116} />
      </LiveDialog>
    ),
    {client: fixture.client, width: 116, rows: 28},
  );
  try {
    // Select restorable checkpoint (index 1) -> Enter restore options
    await view.press(UP);
    await view.press(ENTER);
    const confirmFrame = view.frame();
    expect(confirmFrame).toContain('← Checkpoints / Restore options');
    expect(confirmFrame).toContain('Checkpoint details');
    expect(confirmFrame).toContain('Refactor parser limits and add streaming safeguard');
    expect(confirmFrame).toContain('tests');
    expect(confirmFrame).toContain('Affected files: 2');
    expect(confirmFrame).toContain('src/parser.ts +12/-4');
    expect(confirmFrame).toContain('1. Restore code and conversation');
    expect(confirmFrame).toContain('5. Never mind');

    // Enter Summarize mode in 2-column layout and edit with left arrow (arrowFocus={false} preserves cursor)
    await view.press('4');
    expect(view.frame()).toContain('Optional focus');
    expect(view.frame()).toContain('Checkpoint details');
    await view.press('ab');
    await view.press(LEFT);
    await view.press('X');
    expect(view.frame()).toContain('aX▏b');

    // Click BreadcrumbBar returns directly to Checkpoints list
    await clickText(view, '← Checkpoints');
    expect(view.frame()).toContain('Enter review restore options · Esc cancel');
    expect(view.frame()).not.toContain('← Checkpoints / Restore options');

    // Non-restorable checkpoint displays code restore warning in right column
    await view.press(UP);
    await view.press(ENTER);
    expect(view.frame()).toContain('⚠ Code restore is unavailable for this checkpoint.');
    await clickText(view, '← Checkpoints');
    expect(view.frame()).toContain('Enter review restore options · Esc cancel');
  } finally {
    await view.unmount();
  }
});
