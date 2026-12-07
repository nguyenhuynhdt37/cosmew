import {expect, test} from 'bun:test';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {waitForFrame} from '../../testing/wait';

test('user preferences toggle from Config and switch the live transcript view', async () => {
  const {openSolid, DOWN, ENTER, ESC} = await import('../../testing/solid-session');
  const fixture = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'fixture'}),
    startSession: () => ({id: 'settings-session', selection, messages: []}),
    async *sendTurn() {
      const call = {id: 'read', name: 'read', input: {path: 'fixture.txt'}};
      yield {type: 'toolCallComplete', call};
      yield {type: 'toolResult', result: {callId: call.id, name: call.name, status: 'ok', content: 'DETAIL_SENTINEL'}};
      yield {type: 'textDelta', text: 'Fixture turn complete'};
    },
  });
  const view = await openSolid(fixture.client, {width: 100, rows: 30});
  const wait = (pattern: RegExp) => waitForFrame({lastFrame: () => view.frame()}, frame => pattern.test(frame));
  try {
    await view.submitPrompt('Read the fixture');
    await wait(/· done /);
    expect(view.frame()).not.toContain('DETAIL_SENTINEL');
    await view.submit('/config');
    await wait(/❯ Auto-compact +ON/);
    await view.press(ENTER);
    await wait(/❯ Auto-compact +OFF/);
    await view.press(DOWN);
    await wait(/❯ Verbose +OFF/);
    await view.press(ENTER);
    await wait(/❯ Verbose +ON/);
    await view.press(DOWN);
    await wait(/❯ Show turn duration +ON/);
    await view.press(ENTER);
    await wait(/❯ Show turn duration +OFF/);
    await view.press(ESC);
    await wait(/DETAIL_SENTINEL/);
    expect(view.frame()).not.toContain('Showing detailed transcript');
    expect(view.frame()).toContain('DETAIL_SENTINEL');
    expect(view.frame()).not.toContain('· done ');
    expect(view.frame()).toContain('manual mode');
    expect(fixture.client.userPreferences()).toEqual({
      autoCompact: false,
      autoFormat: true,
      verbose: true,
      showTurnDuration: false,
      learnFromMistakes: true,
      desktopNotifications: true,
      displayMode: 'fullscreen',
    });
  } finally {
    await view.close();
  }

  const reopened = await openSolid(fixture.client, {width: 100, rows: 30});
  try {
    await waitForFrame({lastFrame: () => reopened.frame()}, frame => frame.includes('manual mode'));
    expect(reopened.frame()).not.toContain('Showing detailed transcript');
    await reopened.press('still typing');
    await waitForFrame({lastFrame: () => reopened.frame()}, frame => frame.includes('still typing'));
    await reopened.handleKey('Ctrl+O');
    await waitForFrame({lastFrame: () => reopened.frame()}, frame => frame.includes('Showing detailed transcript'));
    await reopened.handleKey('Ctrl+O');
    await waitForFrame({lastFrame: () => reopened.frame()}, frame => frame.includes('manual mode'));
  } finally {
    await reopened.close();
  }
});
