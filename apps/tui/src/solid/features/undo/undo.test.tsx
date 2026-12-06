import {expect, test} from 'bun:test';
import {dialogFixture, selection, session} from '../../../core/features/picker/test-fixture';
import {openSolid} from '../../testing/solid-session';

for (const [width, rows, canRestoreFiles] of [
  [40, 15, false],
  [80, 24, true],
] as const) {
  test(`/undo confirms at ${width}×${rows}, cancels without mutation and refills the draft`, async () => {
    const oldMessages = [{role: 'user' as const, content: 'Edit the note'}];
    const calls: string[] = [];
    const fixture = dialogFixture({
      resumeSession: id => ({id, selection, messages: id === session.id ? oldMessages : []}),
      previewUndo: () => ({checkpointId: 'cp1', files: ['a.ts', 'b.ts'], canRestoreFiles}),
      undoLast: async (_sessionId, input) => {
        calls.push(`${input.checkpointId}:${input.scope}`);
        return {restored: true, sessionId: 'undo-fork', draft: 'Edit the note'};
      },
    });
    fixture.client.resumeSession(session.id);
    const view = await openSolid(fixture.client, {width, rows});
    try {
      await view.executeSlashCommand('/undo');
      const frame = await view.waitFor(canRestoreFiles ? '❯ 1. Undo' : '❯ 1. Undo conversation only');
      expect(frame).toContain('2. Cancel');
      expect(frame).toContain('a.ts');
      expect(frame).toContain('b.ts');
      expect(frame).toContain('enter confirm');
      expect(frame).toContain('esc cancel');
      if (canRestoreFiles) expect(frame).toContain('2 file changes');
      else expect(frame).toContain('Undo conversation only');
      await view.handleKey('Down');
      await view.handleKey('Enter');
      expect(calls).toEqual([]);
      expect(fixture.client.activeSession()?.messages).toEqual(oldMessages);

      await view.executeSlashCommand('/undo');
      await view.waitFor('❯ 1. Undo');
      await view.handleKey('Enter');
      expect(calls).toEqual([`cp1:${canRestoreFiles ? 'both' : 'conversation'}`]);
      expect(fixture.client.activeSession()?.messages).toEqual([]);
      await view.flush();
      expect(view.frame()).toContain('Edit the note');
    } finally {
      await view.close();
    }
  });
}

test('/undo renders full file list in scrollable DialogBody and supports numeric shortcuts 1 and 2', async () => {
  const files = Array.from({length: 12}, (_, i) => `src/file-${i + 1}.ts`);
  const calls: string[] = [];
  const fixture = dialogFixture({
    resumeSession: id => ({id, selection, messages: [{role: 'user' as const, content: 'Undo me'}]}),
    previewUndo: () => ({checkpointId: 'cp-many', files, canRestoreFiles: true}),
    undoLast: async (_sessionId, input) => {
      calls.push(`${input.checkpointId}:${input.scope}`);
      return {restored: true, sessionId: 'undo-fork', draft: 'Undo me'};
    },
  });
  fixture.client.resumeSession(session.id);
  const view = await openSolid(fixture.client, {width: 40, rows: 15});
  try {
    await view.executeSlashCommand('/undo');
    const frame = await view.waitFor('1. Undo');
    expect(frame).toContain('src/file-1.ts');
    expect(frame).toContain('more lines · PgUp/PgDn');
    expect(frame).toContain('2. Cancel');
    expect(frame.split('\n').length).toBeLessThanOrEqual(15);

    // Page down through DialogBody to inspect later files without truncating at 3 files
    for (let i = 0; i < 6 && !view.frame().includes('src/file-12.ts'); i++) {
      await view.handleKey('PageDown');
    }
    expect(view.frame()).toContain('src/file-12.ts');

    // Numeric '2' cancels without running undoLast
    await view.press('2');
    await view.flush();
    expect(calls).toEqual([]);

    // Reopen and press numeric '1' to confirm immediately
    await view.executeSlashCommand('/undo');
    await view.waitFor('1. Undo');
    await view.press('1');
    await view.flush();
    expect(calls).toEqual(['cp-many:both']);
  } finally {
    await view.close();
  }
});
