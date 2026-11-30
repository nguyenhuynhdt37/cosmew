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
      const frame = await view.waitFor('❯ Undo');
      expect(frame).toContain('Cancel');
      expect(frame).toContain('a.ts, b.ts');
      expect(frame).toContain('enter confirm');
      expect(frame).toContain('esc cancel');
      if (canRestoreFiles) expect(frame).toContain('2 file changes');
      else expect(frame).toContain('Undo conversation only');
      await view.handleKey('Down');
      await view.handleKey('Enter');
      expect(calls).toEqual([]);
      expect(fixture.client.activeSession()?.messages).toEqual(oldMessages);

      await view.executeSlashCommand('/undo');
      await view.waitFor('❯ Undo');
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
