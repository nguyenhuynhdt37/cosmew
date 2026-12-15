/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {dialogFixture} from '../../testing/dialog-fixture';
import {buildKeymap} from '../../keymap/keymap';
import {keymapStore} from '../../keymap/store';
import {InputScope} from '../../contexts/input-scope';
import {SolidShell} from '../../shell/shell';
import {DetailedFooter} from './views/detailed-footer';
import {TranscriptViewport} from './viewport/main';
import {renderSolid} from '../../testing/render-solid';
import {openSolid} from '../../testing/solid-session';
import {waitForFrame} from '../../testing/wait';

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

test('DetailedFooter clickable segments trigger callbacks on primary left click and respect InputScope', async () => {
  const clickText = async (
    view: Awaited<ReturnType<typeof renderSolid>>,
    text: string,
    button: 0 | 1 | 2 = 0,
    modifiers?: {shift?: boolean; alt?: boolean; ctrl?: boolean},
  ) => {
    const lines = view.frame().split('\n');
    const row = lines.findIndex(line => line.includes(text));
    expect(row, text).toBeGreaterThanOrEqual(0);
    const col = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf(text)));
    await view.mockMouse.click(col, row, button, modifiers ? {modifiers} : {});
    await view.flush();
  };

  const events: string[] = [];
  const [active, setActive] = createSignal(true);
  const view = await renderSolid(
    () => (
      <InputScope active={active()}>
        <DetailedFooter
          width={140}
          editorName="code"
          onToggleDetailed={() => events.push('toggle')}
          onOpenEditor={() => events.push('editor')}
          onToggleHelp={() => events.push('help')}
        />
      </InputScope>
    ),
    {width: 140, rows: 6},
  );
  try {
    await clickText(view, 'ctrl+o to toggle');
    await clickText(view, 'v to open in code');
    await clickText(view, '? for shortcuts');
    expect(events).toEqual(['toggle', 'editor', 'help']);

    events.length = 0;
    await clickText(view, 'ctrl+o to toggle', 2);
    await clickText(view, '? for shortcuts', 0, {shift: true});
    setActive(false);
    await view.flush();
    await clickText(view, 'ctrl+o to toggle');
    expect(events).toEqual([]);
  } finally {
    await view.unmount();
  }

  // Inline show-all toggle
  events.length = 0;
  const showAllView = await renderSolid(
    () => (
      <DetailedFooter
        width={120}
        virtualScroll={false}
        suppressShowAll={false}
        onToggleShowAll={() => events.push('showAll')}
      />
    ),
    {width: 120, rows: 6},
  );
  try {
    await clickText(showAllView, 'ctrl+e to show all');
    expect(events).toEqual(['showAll']);
  } finally {
    await showAllView.unmount();
  }

  // Search navigation (n / N) and badge click -> search
  events.length = 0;
  const searchView = await renderSolid(
    () => (
      <DetailedFooter
        width={120}
        searchActive
        badge="2 of 7"
        onNextMatch={() => events.push('next')}
        onPreviousMatch={() => events.push('prev')}
        onOpenSearch={() => events.push('search')}
      />
    ),
    {width: 120, rows: 6},
  );
  try {
    const lines = searchView.frame().split('\n');
    const row = lines.findIndex(line => line.includes('n/N to navigate'));
    expect(row).toBeGreaterThanOrEqual(0);
    const navCol = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf('n/N to navigate')));
    await searchView.mockMouse.click(navCol, row);
    await searchView.mockMouse.click(navCol + 2, row);
    await clickText(searchView, '2 of 7');
    expect(events).toEqual(['next', 'prev', 'search']);
  } finally {
    await searchView.unmount();
  }

  // Narrow 40-column compact footer toggle
  events.length = 0;
  const narrowView = await renderSolid(
    () => <DetailedFooter width={40} onToggleDetailed={() => events.push('toggle')} />,
    {width: 40, rows: 6},
  );
  try {
    await clickText(narrowView, 'ctrl+o back');
    expect(events).toEqual(['toggle']);
  } finally {
    await narrowView.unmount();
  }
});

test('TranscriptViewport and SolidShell detailed banners respond to footer and decision-pending clicks', async () => {
  const clickText = async (view: Awaited<ReturnType<typeof renderSolid>>, text: string) => {
    const lines = view.frame().split('\n');
    const row = lines.findLastIndex(line => line.includes(text));
    expect(row, text).toBeGreaterThanOrEqual(0);
    const col = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.lastIndexOf(text)));
    await view.mockMouse.click(col, row);
    await view.flush();
  };

  let exited = 0;
  let editorOpened = 0;
  const vp = await renderSolid(
    () => (
      <TranscriptViewport
        items={[{id: '1', role: 'assistant', content: 'Hello detailed mode'}]}
        width={140}
        rows={16}
        detailed
        editorName="code"
        onExitDetailed={() => exited++}
        onOpenEditor={() => editorOpened++}
      />
    ),
    {width: 140, rows: 20},
  );
  try {
    await clickText(vp, 'v to open in code');
    expect(editorOpened).toBe(1);
    await clickText(vp, 'ctrl+o to toggle');
    expect(exited).toBe(1);
    await clickText(vp, '? for shortcuts');
    expect(vp.frame()).toContain('to close');
  } finally {
    await vp.unmount();
  }

  // Clicking the Decision pending banner in SolidShell detailed mode returns to the pending permission prompt.
  const {client} = dialogFixture();
  client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'Read secret',
    target: '.env',
    reason: 'test',
    decisions: ['once', 'session'],
  });
  const shellView = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    await waitForFrame({lastFrame: shellView.frame}, frame => frame.includes('1. Yes'));
    await shellView.press('\x0f');
    await waitForFrame({lastFrame: shellView.frame}, frame =>
      frame.includes('⏸ Decision pending — press Esc or ctrl+o to return to prompt'),
    );
    await clickText(shellView, 'Decision pending');
    await waitForFrame(
      {lastFrame: shellView.frame},
      frame => frame.includes('1. Yes') && !frame.includes('Showing detailed transcript'),
    );
  } finally {
    await shellView.unmount();
  }
});
