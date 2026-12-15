/** @jsxImportSource @opentui/solid */
import {afterEach, expect, spyOn, test} from 'bun:test';
import {CosmewError} from '@cosmew/contracts';
import {dialogFixture} from '../../testing/dialog-fixture';
import {SolidShell} from '../../shell/shell';
import {renderSolid, type SolidRender} from '../../testing/render-solid';
import {PermissionsDialog} from '../permissions/main';
import {PlanApprovalDialog} from '../plan-approval/main';
import {QuestionDialog} from './main';

const UP = '\x1b[A';
const DOWN = '\x1b[B';
const LEFT = '\x1b[D';
const ENTER = '\r';
const ESC = '\x1b';
const BACKSPACE = '\x7f';

const views: SolidRender[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

async function mountSolid(tree: Parameters<typeof renderSolid>[0], options: Parameters<typeof renderSolid>[1]) {
  const view = await renderSolid(tree, options);
  views.push(view);
  return view;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

test('permission amend Escape closes amend input without denying; second Escape denies', async () => {
  const fixture = dialogFixture();
  fixture.client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'edit',
    target: 'notes.ts',
    reason: 'Update note',
    decisions: ['once', 'session'],
  });
  const deniedReasons: string[] = [];
  const view = await mountSolid(() => <PermissionsDialog onDenied={reason => void deniedReasons.push(reason)} />, {
    client: fixture.client,
    width: 80,
    rows: 30,
  });
  await view.press('\t');
  expect(view.frame()).toContain('Tell Cosmew what to do differently');
  await view.press('Keep old signature');
  expect(view.frame()).toContain('Keep old signature');

  // Escape while amending must only return to the Allow/Deny choices.
  await view.press(ESC);
  expect(fixture.client.listPendingPermissions()).toHaveLength(1);
  expect(fixture.client.listPermissions()[0]?.status).toBe('pending');
  expect(deniedReasons).toEqual([]);
  expect(view.frame()).toContain('1. Yes');
  expect(view.frame()).not.toContain('Tell Cosmew what to do differently');

  // A subsequent Escape on the main menu denies the request.
  await view.press(ESC);
  expect(fixture.client.listPendingPermissions()).toHaveLength(0);
  expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  expect(deniedReasons).toEqual(['']);
});

test('permission amend supports backspaceUnicode, bracketed paste, Ctrl+V/Cmd+V, and safe async onDenied', async () => {
  // 1) Unicode grapheme deletion and bracketed paste
  const fixture1 = dialogFixture();
  fixture1.client.enqueuePermissionRequest({
    capability: 'process.execute',
    action: 'exec_command',
    target: 'echo test',
    reason: 'Run command',
    decisions: ['once'],
  });
  const reasons1: string[] = [];
  const view1 = await mountSolid(() => <PermissionsDialog onDenied={reason => void reasons1.push(reason)} />, {
    client: fixture1.client,
    width: 80,
    rows: 30,
  });
  await view1.press('\t');
  await view1.press('cafe\u0301');
  await view1.press(BACKSPACE);
  expect(view1.frame()).toContain('❯ caf▏');
  await view1.press(' hi👨‍👩‍👧');
  await view1.press(BACKSPACE);
  expect(view1.frame()).toContain('❯ caf hi▏');
  await view1.mockInput.pasteBracketedText(' line1\nline2\n');
  await view1.flush();
  await view1.press(ENTER);
  expect(reasons1).toEqual(['caf hi line1 line2']);
  expect(fixture1.client.listPermissions()[0]?.status).toBe('denied');

  // 2) Ctrl+V and Cmd+V clipboard paste + rejected async onDenied does not leak unhandled rejections
  for (const shortcut of ['\x16', '\x1b[118;9u']) {
    const fixture = dialogFixture();
    fixture.client.enqueuePermissionRequest({
      capability: 'fs.read',
      action: 'read',
      target: 'file.ts',
      reason: 'Inspect',
      decisions: ['once'],
    });
    const delivered: string[] = [];
    const unhandled: unknown[] = [];
    const capture = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', capture);
    try {
      const view = await mountSolid(
        () => (
          <PermissionsDialog
            readClipboard={async () => '  pasted note\nsecond line  '}
            onDenied={async reason => {
              delivered.push(reason);
              throw new Error('feedback bridge offline');
            }}
          />
        ),
        {client: fixture.client, width: 80, rows: 30},
      );
      await view.press('\t');
      await view.press(shortcut);
      await view.flush();
      expect(view.frame()).toContain('pasted note second line');
      await view.press(ENTER);
      await Bun.sleep(10);
      expect(delivered).toEqual(['  pasted note second line  ']);
      expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', capture);
    }
  }
});

test('plan approval blocks duplicate submit keys while busy', async () => {
  const fixture = dialogFixture({
    startSession: () => ({id: 'plan-busy', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
  });
  fixture.client.createSession();
  fixture.client.setPermissionMode('plan');
  fixture.client.setUserInputAvailable(true);
  const abort = new AbortController();
  const pending = fixture.client.proposePlan('# Busy plan\nStep 1', abort.signal);

  const gate = deferred<{kind: 'approved'; mode: 'acceptEdits'}>();
  const resolveSpy = spyOn(fixture.client, 'resolvePlanApproval').mockImplementation(() => gate.promise as never);
  let cancelled = 0;

  try {
    const view = await mountSolid(
      () => (
        <PlanApprovalDialog
          onCancel={() => {
            cancelled++;
            abort.abort();
          }}
        />
      ),
      {client: fixture.client, width: 80, rows: 30},
    );
    await view.press(ENTER);
    expect(resolveSpy).toHaveBeenCalledTimes(1);

    // Additional submit keys, numeric shortcuts, and Escape must be ignored while task is busy.
    await view.press(ENTER);
    await view.press('1');
    await view.press('2');
    await view.press('\x1b[Z');
    await view.press(ESC);
    expect(resolveSpy).toHaveBeenCalledTimes(1);
    expect(cancelled).toBe(0);

    resolveSpy.mockRestore();
    const settled = fixture.client.resolvePlanApproval('acceptEdits');
    gate.resolve(settled as never);
    expect(await pending).toEqual({kind: 'approved', mode: 'acceptEdits'});
  } finally {
    resolveSpy.mockRestore();
    if (fixture.client.pendingPlanApproval()) {
      abort.abort();
      await pending.catch(() => {});
    }
  }
});

test('plan approval Escape clears/exits feedback mode first, and supports paste, backspaceUnicode, and sliding cursor window', async () => {
  const fixture = dialogFixture({
    startSession: () => ({id: 'plan-fb', selection: {accountId: 'a', modelId: 'm'}, messages: []}),
  });
  fixture.client.createSession();
  fixture.client.setPermissionMode('plan');
  fixture.client.setUserInputAvailable(true);
  const abort = new AbortController();
  const pending = fixture.client.proposePlan('# Plan\nDetail', abort.signal);
  const cancelledOutcome = pending.catch((error: unknown) => (error as CosmewError).code);

  const view = await mountSolid(
    () => <PlanApprovalDialog width={40} onCancel={() => abort.abort()} readClipboard={async () => 'tail-clipboard'} />,
    {client: fixture.client, width: 40, rows: 30},
  );

  // Move to feedback row (choice 2), test Escape when empty exits feedback mode without cancelling.
  await view.press(DOWN);
  await view.press(DOWN);
  expect(view.frame()).toContain('Feedback: ▏');
  await view.press(ESC);
  expect(fixture.client.pendingPlanApproval()).not.toBeNull();
  expect(view.frame()).not.toContain('Feedback:');

  // Re-enter feedback mode, verify backspaceUnicode, cursor left/right, paste, and sliding window.
  await view.press(DOWN);
  await view.press('cafe\u0301');
  await view.press(BACKSPACE);
  expect(view.frame()).toContain('Feedback: caf▏');
  await view.press('👨‍👩‍👧end');
  await view.press(LEFT);
  await view.press(LEFT);
  await view.press(LEFT);
  expect(view.frame()).toContain('Feedback: caf👨‍👩‍👧▏end');
  await view.press(BACKSPACE);
  expect(view.frame()).toContain('Feedback: caf▏end');

  // Paste long text so sliding window activates at width 40 while cursor is in the middle.
  await view.mockInput.pasteBracketedText('012345678901234567890123456789');
  await view.flush();
  const frameAfterPaste = view.frame();
  expect(frameAfterPaste).toContain('▏end');
  await view.press(LEFT);
  await view.press(LEFT);
  await view.press(LEFT);
  // Move further left into the middle of the long string and confirm both cursor and trailing text appear.
  for (let i = 0; i < 6; i++) await view.press(LEFT);
  const midFrame = view.frame();
  const feedbackLine = midFrame.split('\n').find(line => line.includes('Feedback:'));
  expect(feedbackLine).toBeDefined();
  expect(feedbackLine).toContain('▏');
  expect(feedbackLine).toContain('…');
  expect(feedbackLine).toMatch(/Feedback: ….*▏.+…/);

  // Escape with feedback present clears feedback and exits feedback mode without cancelling the plan.
  await view.press(ESC);
  expect(fixture.client.pendingPlanApproval()).not.toBeNull();
  expect(view.frame()).not.toContain('Feedback:');

  // Re-enter feedback mode, test Ctrl+V and Cmd+V paste, then move away and confirm Escape clears feedback first.
  await view.press(DOWN);
  await view.press('\x16');
  await view.flush();
  expect(view.frame()).toContain('tail-clipboard');
  await view.press('\x1b[118;9u');
  await view.flush();
  expect(view.frame()).toContain('clipboardtail-clipboard');
  await view.press(UP);
  await view.press(ESC);
  expect(fixture.client.pendingPlanApproval()).not.toBeNull();

  // Final Escape with no feedback and cursor not on feedback cancels the plan.
  await view.press(ESC);
  expect(await cancelledOutcome).toBe('CANCELLED');
});

test('question dialog locks double submit while busy, toggles multiSelect with Space, warns on empty Next/Submit, and supports paste/backspaceUnicode', async () => {
  // 1) Double submit prevention while answerQuestion is pending
  const fixture1 = dialogFixture();
  fixture1.client.setUserInputAvailable(true);
  const outcome1 = fixture1.client.askUser([
    {
      id: 'q1',
      header: 'Choice',
      question: 'Pick one',
      options: [{label: 'Alpha', description: ''}],
    },
  ]);
  const submitGate = deferred();
  const answerSpy = spyOn(fixture1.client, 'answerQuestion').mockImplementation(() => submitGate.promise as never);
  try {
    const view1 = await mountSolid(() => <QuestionDialog />, {client: fixture1.client, width: 80, rows: 30});
    await view1.press(ENTER);
    expect(answerSpy).toHaveBeenCalledTimes(1);
    await view1.press(ENTER);
    await view1.press(ENTER);
    expect(answerSpy).toHaveBeenCalledTimes(1);

    answerSpy.mockRestore();
    fixture1.client.answerQuestion(fixture1.client.listPendingQuestions()[0]!.questionId, {
      q1: {answers: ['Alpha']},
    });
    submitGate.resolve();
    expect(fixture1.client.listPendingQuestions()).toHaveLength(0);
    expect(await outcome1).toEqual({kind: 'answered', answers: {q1: {answers: ['Alpha']}}});
  } finally {
    answerSpy.mockRestore();
  }

  // 2) Multi-select Space toggle vs typing Space in Other, empty Next/Submit warning, paste, and backspaceUnicode
  const fixture2 = dialogFixture();
  fixture2.client.setUserInputAvailable(true);
  const outcome2 = fixture2.client.askUser([
    {
      id: 'checks',
      header: 'Checks',
      question: 'Which checks?',
      multiple: true,
      options: [
        {label: 'Lint', description: 'Check formatting'},
        {label: 'Types', description: 'Check types'},
      ],
    },
    {
      id: 'confirm',
      header: 'Confirm',
      question: 'Ready?',
      options: [{label: 'Yes', description: ''}],
    },
  ]);
  const view2 = await mountSolid(() => <QuestionDialog readClipboard={async () => ' extra'} />, {
    client: fixture2.client,
    width: 80,
    rows: 30,
  });

  // Move directly to Next (row 3) without answering -> pressing Enter must show warning and stay on tab 1.
  await view2.press(DOWN);
  await view2.press(DOWN);
  await view2.press(DOWN);
  await view2.press(ENTER);
  expect(view2.frame()).toContain('Select an option or type an answer');
  expect(view2.frame()).toContain('Question 1/2');

  // Move to empty Other row and press Enter -> warning appears instead of silent no-op.
  await view2.press(UP);
  await view2.press(ENTER);
  expect(view2.frame()).toContain('Type an answer or select an option');

  // Move up to options and toggle with Space.
  await view2.press(UP);
  await view2.press(UP);
  await view2.press(' ');
  expect(view2.frame()).toContain('[✔] Lint');
  expect(view2.frame()).toContain('Question 1/2');
  await view2.press(' ');
  expect(view2.frame()).toContain('[ ] Lint');
  await view2.press(DOWN);
  await view2.press(' ');
  expect(view2.frame()).toContain('[✔] Types');

  // Move to Other row: Space must insert a space into Other text, backspaceUnicode deletes grapheme, paste & Ctrl+V / Cmd+V work.
  await view2.press(DOWN);
  await view2.press('cafe\u0301');
  await view2.press(BACKSPACE);
  await view2.press(' hi👨‍👩‍👧');
  await view2.press(BACKSPACE);
  await view2.mockInput.pasteBracketedText(' world');
  await view2.flush();
  await view2.press('\x16');
  await view2.flush();
  await view2.press('\x1b[118;9u');
  await view2.flush();
  expect(view2.frame()).toContain('3. [✔] caf hi world extra extra▏');

  // Advance via Next, answer tab 2, and submit at Review.
  await view2.press(DOWN);
  await view2.press(ENTER);
  expect(view2.frame()).toContain('Question 2/2');
  await view2.press(ENTER);
  expect(view2.frame()).toContain('Review your answers');
  await view2.press(ENTER);
  expect(await outcome2).toEqual({
    kind: 'answered',
    answers: {
      checks: {answers: ['Types', 'caf hi world extra extra']},
      confirm: {answers: ['Yes']},
    },
  });
});

test('question single multiSelect Next with no answer shows warning instead of silent no-op', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const outcome = fixture.client.askUser([
    {
      id: 'only',
      header: 'Only',
      question: 'Pick any',
      multiple: true,
      options: [{label: 'One', description: ''}],
    },
  ]);
  const view = await mountSolid(() => <QuestionDialog />, {client: fixture.client, width: 80, rows: 30});
  await view.press(DOWN);
  await view.press(DOWN); // Next row
  await view.press(ENTER);
  expect(view.frame()).toContain('Select an option or type an answer');
  await view.press(UP);
  await view.press(UP);
  await view.press(' ');
  expect(view.frame()).toContain('[✔] One');
  await view.press(DOWN);
  await view.press(DOWN);
  await view.press(ENTER);
  expect(await outcome).toEqual({kind: 'answered', answers: {only: {answers: ['One']}}});
});

test('shell dialogs present pending permissions in FIFO order and pin active approvalId when subagent prompts arrive', async () => {
  // 1) Enqueue multiple requests spaced >1ms apart (so SDK lists newest-first) before shell flush -> oldest renders first (FIFO)
  const fixture = dialogFixture();
  const first = fixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'first-fifo.ts',
    reason: 'First request',
    decisions: ['once'],
  });
  await Bun.sleep(5);
  const second = fixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'second-fifo.ts',
    reason: 'Second request',
    decisions: ['once'],
    subagent: {agentId: 'sub-1', agentType: 'explore', description: 'Parallel child 1'},
  });
  await Bun.sleep(5);
  const third = fixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'third-fifo.ts',
    reason: 'Third request',
    decisions: ['once'],
    subagent: {agentId: 'sub-2', agentType: 'explore', description: 'Parallel child 2'},
  });

  const view = await mountSolid(() => <SolidShell />, {client: fixture.client, width: 80, rows: 40});
  expect(view.frame()).toContain('first-fifo.ts');
  expect(view.frame()).not.toContain('third-fifo.ts');

  // Open amend note on first request and ensure a newly arriving fourth subagent prompt does not steal focus or reset amend draft.
  await view.press('\t');
  await view.press('keep pinned');
  await Bun.sleep(5);
  const fourth = fixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'fourth-fifo.ts',
    reason: 'Fourth request',
    decisions: ['once'],
    subagent: {agentId: 'sub-3', agentType: 'explore', description: 'Parallel child 3'},
  });
  await view.flush();
  expect(view.frame()).toContain('first-fifo.ts');
  expect(view.frame()).toContain('keep pinned');

  // Resolve first via Escape out of amend + 1 (approve once), then second -> third -> fourth in strict FIFO order.
  await view.press(ESC);
  await view.press('1');
  expect(fixture.client.listPermissions().find(item => item.approvalId === first.approvalId)?.status).toBe(
    'approved_once',
  );
  expect(view.frame()).toContain('second-fifo.ts');

  await view.press('1');
  expect(fixture.client.listPermissions().find(item => item.approvalId === second.approvalId)?.status).toBe(
    'approved_once',
  );
  expect(view.frame()).toContain('third-fifo.ts');

  await view.press('1');
  expect(fixture.client.listPermissions().find(item => item.approvalId === third.approvalId)?.status).toBe(
    'approved_once',
  );
  expect(view.frame()).toContain('fourth-fifo.ts');

  await view.press('1');
  expect(fixture.client.listPermissions().find(item => item.approvalId === fourth.approvalId)?.status).toBe(
    'approved_once',
  );
  expect(fixture.client.listPendingPermissions()).toHaveLength(0);
});
