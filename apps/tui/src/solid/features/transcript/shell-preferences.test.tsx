/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {SolidShell} from '../../shell';

test('verbose expands tool output in the normal view while keeping the composer usable and Ctrl+O independent', async () => {
  const {client} = dialogFixture({
    resumeSession: () => ({
      id: 'history',
      selection,
      messages: [
        {role: 'user', content: 'prompt'},
        {
          role: 'assistant',
          content: 'answer',
          toolCalls: [{id: 'read-1', name: 'read', input: {path: 'fixture.txt'}}],
        },
        {role: 'tool', toolCallId: 'read-1', toolName: 'read', content: 'VERBOSE_TOOL_SENTINEL', status: 'ok'},
      ],
    }),
  });
  client.resumeSession('history');
  client.updateUserPreferences({verbose: true});
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    // Normal view with composer visible and expanded tool output — never forces Ctrl+O detailed view.
    expect(view.frame()).not.toContain('Showing detailed transcript');
    expect(view.frame()).toContain('enter send');
    expect(view.frame()).toContain('VERBOSE_TOOL_SENTINEL');
    await view.press('hello verbose');
    expect(view.frame()).toContain('hello verbose');

    // Toggling verbose off collapses tool output live while keeping the composer visible.
    client.updateUserPreferences({verbose: false});
    await view.flush();
    expect(view.frame()).toContain('enter send');
    expect(view.frame()).not.toContain('VERBOSE_TOOL_SENTINEL');

    // Ctrl+O enters the detailed transcript viewer and shows the model stamp; preference changes must not force it.
    await view.press('\x0f');
    expect(view.frame()).toContain('Showing detailed transcript');
    expect(view.frame().split('sample-model').length - 1).toBe(2);
    expect(view.frame()).not.toContain('enter send');

    // Unrelated snapshot updates must not undo the user's Ctrl+O toggle.
    client.updateUserPreferences({showTurnDuration: false});
    await view.flush();
    expect(view.frame()).toContain('Showing detailed transcript');

    // Leaving detailed view via Ctrl+O returns to the composer; toggling verbose on must not force detailed view back.
    await view.press('\x0f');
    expect(view.frame()).not.toContain('Showing detailed transcript');
    expect(view.frame()).toContain('enter send');
    client.updateUserPreferences({verbose: true});
    await view.flush();
    expect(view.frame()).not.toContain('Showing detailed transcript');
    expect(view.frame()).toContain('enter send');
    expect(view.frame()).toContain('VERBOSE_TOOL_SENTINEL');
  } finally {
    await view.unmount();
  }
});
