/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {WorkspaceDiffBase, WorkspaceDiffReport} from '@cosmew/sdk';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {SolidShell} from '../../shell';
import {DIFF_PANEL_RESIZE_MESSAGE} from '.';

const report: WorkspaceDiffReport = {
  workspace: '/fixture',
  gitAvailable: true,
  state: 'ready',
  base: 'uncommitted',
  capabilities: {session: {available: true}, uncommitted: {available: true}, branch: {available: true}},
  totalAdditions: 2,
  totalDeletions: 0,
  files: ['first.ts', 'second.ts'].map(path => ({
    path,
    status: 'modified',
    layer: 'unstaged',
    additions: 1,
    deletions: 0,
    lines: [{type: 'add', oldLine: null, newLine: 1, content: `${path} content`}],
  })),
};
function fixture() {
  return dialogFixture({
    getWorkspaceDiff: options => ({...report, base: options?.base ?? 'uncommitted'}),
    refreshWorkspaceDiff: async options => ({...report, base: options?.base ?? 'uncommitted'}),
  });
}

test('/diff at 120 columns opens the side panel beside the default transcript and leaves the composer available', async () => {
  const {client} = fixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    expect(view.frame()).toContain('Cosmew');
    await view.press('/diff');
    await view.press('\r');
    expect(view.frame()).toContain('source: Uncommitted');
    expect(view.frame()).toContain('modified');
    expect(view.frame()).toContain('first.ts content');
    expect(view.frame()).toContain('Cosmew');
    expect(view.frame()).toContain('shift+tab permissions');
    await view.press('draft');
    expect(view.frame()).toContain('❯ draft');
  } finally {
    await view.unmount();
  }
});

test('/diff at 80 columns opens the full-width Diff dialog and Esc returns to an editable composer', async () => {
  const {client} = fixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 80, rows: 36});
  try {
    await view.press('/diff');
    await view.press('\r');
    expect(view.frame()).toContain('Diff');
    expect(view.frame()).toContain('layer: all');
    expect(view.frame()).toContain('first.ts');
    expect(view.frame()).toContain('source: Uncommitted');
    await view.press('\x1b');
    expect(view.frame()).toContain('shift+tab permissions');
    await view.press('draft');
    expect(view.frame()).toContain('❯ draft');
  } finally {
    await view.unmount();
  }
});

test('Ctrl+X B awaits the requested comparison and retains the inspected source until it is ready', async () => {
  let finish!: (next: WorkspaceDiffReport) => void;
  const requested: WorkspaceDiffBase[] = [];
  const {client} = dialogFixture({
    getWorkspaceDiff: () => report,
    refreshWorkspaceDiff: options => {
      const base = options?.base ?? 'uncommitted';
      requested.push(base);
      return base === 'branch'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({...report, base});
    },
  });
  const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 36});
  try {
    expect(view.frame()).toContain('source: Uncommitted');
    await view.press('\x18');
    await view.press('b');
    expect(requested.at(-1)).toBe('branch');
    expect(view.frame()).toContain('source: Uncommitted');
    finish({
      ...report,
      base: 'branch',
      files: [{...report.files[0]!, lines: [{type: 'add', oldLine: null, newLine: 1, content: 'BRANCH_COMPARISON'}]}],
    });
    await view.flush();
    expect(view.frame()).toContain('source: Branch');
    expect(view.frame()).toContain('BRANCH_COMPARISON');
  } finally {
    await view.unmount();
  }
});

test('Tab focuses the panel, detail Escape returns to its list, and a second Escape returns focus to the prompt', async () => {
  const {client} = fixture();
  const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 36});
  try {
    await view.press('\t');
    expect(view.frame()).toContain('tab prompt');
    await view.press('j');
    expect(view.frame()).toContain('2/2 second.ts');
    expect(view.frame()).not.toContain('❯ j');
    await view.press('\r');
    expect(view.frame()).not.toContain('❯ M second.ts');
    await view.press('\x1b');
    expect(view.frame()).toContain('❯ M second.ts');
    await view.press('\x1b');
    expect(view.frame()).toContain('tab focus');
    await view.press('draft');
    expect(view.frame()).toContain('❯ draft');
    expect(view.frame()).toContain('source: Uncommitted');
  } finally {
    await view.unmount();
  }
});

test('Tab completes /di and keeps the slash draft editable when the diff panel is open', async () => {
  const {client} = fixture();
  const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 36});
  try {
    await view.press('/di');
    expect(view.frame()).toContain('❯ /di');
    await view.press('\t');
    expect(view.frame()).toContain('❯ /diff');
    expect(view.frame()).not.toContain('Diff · Focused');
    await view.press('\t');
    expect(view.frame()).not.toContain('Diff · Focused');
    await view.press('\r');
    expect(view.frame()).not.toContain('source: Uncommitted');
    await view.press('editable draft');
    expect(view.frame()).toContain('❯ editable draft');
  } finally {
    await view.unmount();
  }
});

test('pasting Markdown while the diff panel is focused returns focus to the editable prompt', async () => {
  const {client} = fixture();
  const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 36});
  try {
    await view.press('\t');
    expect(view.frame()).toContain('Diff · Focused');
    const prompt = ['# Test plan', ...Array.from({length: 396}, (_, index) => `Check ${index}`)].join('\n');
    await view.mockInput.pasteBracketedText(prompt);
    await view.flush();
    expect(view.frame()).not.toContain('Diff · Focused');
    expect(view.frame()).toContain('❯ [Pasted text #1 +396 lines]');
    await view.press(' edit');
    expect(view.frame()).toContain('[Pasted text #1 +396 lines] edit');
    await view.press('\x7f');
    expect(view.frame()).toContain('[Pasted text #1 +396 lines] edi');
    expect(view.frame()).toContain('source: Uncommitted');
  } finally {
    await view.unmount();
  }
});

test('resizing an open side panel below 110 columns closes it and reports the resize requirement', async () => {
  const {client} = fixture();
  const view = await renderSolid(() => <SolidShell initialCommand="/diff" />, {client, width: 120, rows: 36});
  try {
    expect(view.frame()).toContain('source: Uncommitted');
    await view.resize(109);
    expect(view.frame()).not.toContain('source: Uncommitted');
    expect(view.frame()).toContain(DIFF_PANEL_RESIZE_MESSAGE);
    expect(view.frame()).toMatch(/shift\+tab (permissions|mode)/i);
    await view.resize(120);
    expect(view.frame()).not.toContain('source: Uncommitted');
  } finally {
    await view.unmount();
  }
});

for (const history of [false, true])
  test(`Ctrl+O shows the detailed default ${history ? 'history' : 'welcome'} transcript and restores the composer on exit`, async () => {
    const {client} = dialogFixture({
      resumeSession: () => ({
        id: 'history-session',
        selection,
        messages: [
          {role: 'user', content: 'HISTORY_PROMPT'},
          {role: 'assistant', content: 'HISTORY_RESPONSE'},
        ],
      }),
    });
    if (history) client.resumeSession('history-session');
    const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
    try {
      expect(view.frame()).toContain('Cosmew');
      expect(view.frame()).toMatch(/shift\+tab (permissions|mode)/i);
      if (history) expect(view.frame()).toContain('HISTORY_RESPONSE');
      await view.press('\x0f');
      expect(view.frame()).not.toMatch(/shift\+tab (permissions|mode)/i);
      expect(view.frame()).toContain('ctrl+o');
      if (history) expect(view.frame()).toContain('HISTORY_RESPONSE');
      else expect(view.frame()).toContain('Cosmew');
      await view.press('\x0f');
      expect(view.frame()).toMatch(/shift\+tab (permissions|mode)/i);
      await view.press('draft');
      expect(view.frame()).toContain('❯ draft');
    } finally {
      await view.unmount();
    }
  });
