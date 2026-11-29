/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {SolidShell} from '../../shell';

test('shell starts from verbose preference, applies live changes and uses the active model fallback', async () => {
  const {client} = dialogFixture({
    resumeSession: () => ({
      id: 'history',
      selection,
      messages: [
        {role: 'user', content: 'prompt'},
        {role: 'assistant', content: 'answer'},
      ],
    }),
  });
  client.resumeSession('history');
  client.updateUserPreferences({verbose: true});
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    expect(view.frame()).toContain('Showing detailed transcript');
    expect(view.frame().split('sample-model').length - 1).toBe(2);
    expect(view.frame()).not.toContain('enter send');
    client.updateUserPreferences({verbose: false});
    await view.flush();
    expect(view.frame()).toContain('enter send');
    await view.press('\x0f');
    expect(view.frame()).toContain('Showing detailed transcript');
    // Unrelated snapshot updates must not undo the user's Ctrl+O toggle.
    client.updateUserPreferences({showTurnDuration: false});
    await view.flush();
    expect(view.frame()).toContain('Showing detailed transcript');
    client.updateUserPreferences({verbose: true});
    await view.flush();
    client.updateUserPreferences({verbose: false});
    await view.flush();
    expect(view.frame()).toContain('enter send');
  } finally {
    await view.unmount();
  }
});
