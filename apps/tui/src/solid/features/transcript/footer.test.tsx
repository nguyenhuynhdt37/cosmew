/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {buildKeymap, keymapStore} from '../../../core/hooks/keymap';
import {DetailedFooter} from './detailed-footer';
import {renderSolid} from '../../testing/render-solid';
import {openSolid} from '../../testing/solid-session';

afterEach(() => keymapStore.reset());

test('inline shell keeps the full footer for an empty transcript with a draft at width 140', async () => {
  const fixture = dialogFixture({validateAccount: async () => ({models: 1, validation: 'fixture'})});
  const view = await openSolid(fixture.client, {width: 140});
  try {
    expect(view.frame()).toContain('manual mode on');
    await view.press('keep this');
    await view.press('\x0f');
    expect(view.frame()).toContain('↑/↓ to scroll · v to open in');
    expect(view.frame()).toContain('? for shortcuts');
    expect(view.frame()).not.toContain('to show all');
  } finally {
    await view.close();
  }
});

test('rendered footer uses default arrows and updates hints after a live keymap remap', async () => {
  const view = await renderSolid(() => <DetailedFooter width={140} editorName="code" />, {width: 140});
  expect(view.frame()).toContain('↑/↓ to scroll · v to open in code · ? for shortcuts');
  keymapStore.set(
    buildKeymap(
      JSON.stringify({
        bindings: [
          {context: 'Global', bindings: {'ctrl+o': null, 'alt+t': 'app:toggleTranscript'}},
          {context: 'Transcript', bindings: {v: null, x: 'transcript:openEditor', '?': null, h: 'transcript:help'}},
        ],
      }),
    ),
  );
  await view.flush();
  expect(view.frame()).toContain('alt+t to toggle');
  expect(view.frame()).toContain('x to open in code · h for shortcuts');
});
