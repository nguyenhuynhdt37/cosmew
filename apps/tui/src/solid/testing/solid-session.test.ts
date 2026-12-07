import {expect, test} from 'bun:test';
import {dialogFixture} from '../../core/features/picker/test-fixture';
import {openSolid} from './solid-session';

test('openSolid mirrors feature-test navigation with a real SDK client', async () => {
  const {client} = dialogFixture();
  const committed = client.getAppearance().theme;
  const ui = await openSolid(client, {width: 110, rows: 40});
  try {
    await ui.executeSlashCommand('/theme');
    await ui.waitFor('Preview ·');
    expect(ui.computeFrameSnapshot().plainText).toContain('Single theme');
    await ui.handleKey('Down');
    expect(client.getAppearance().theme).toBe(committed);
    await ui.handleKey('Escape');
    await ui.executeSlashCommand('/theme');
    await ui.handleKey('Down');
    await ui.handleKey('Enter');
    await ui.idle();
    expect(client.getAppearance().theme).not.toBe(committed);
    expect(ui.frame()).toContain('? help');
    await ui.submit('/help');
    await ui.waitFor('Shortcuts');
    await ui.handleKey('Tab');
    expect(ui.frame()).toContain('/sandbox');
    await ui.type('theme');
    expect(ui.frame()).toContain('/theme');
    await ui.handleKey('Escape');
    expect(ui.frames()).toContain('Preview ·');
    await ui.resize(80, 40);
    expect(
      ui
        .frame()
        .split('\n')
        .every(line => Bun.stringWidth(line) <= 80),
    ).toBe(true);
    ui.discardCapturedFrames();
    expect(ui.frames()).toBe(ui.frame());
    expect(ui.getTranscript()).toEqual([]);
  } finally {
    await ui.close();
    await ui.close();
  }
});
