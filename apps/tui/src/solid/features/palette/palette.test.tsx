/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {SLASH_COMMANDS} from '@cosmew/sdk';
import {DEFAULT_BINDINGS} from '../../../core/hooks/keymap/defaults';
import {formatChord, parseChord} from '../../../core/hooks/keymap/keystroke';
import {dialogFixture, selection, session} from '../../../core/features/picker/test-fixture';
import {SolidShell} from '../../shell';
import type {SolidRender} from '../../testing/render-solid';
import {cleanupSessionViews, renderSessionView} from '../../testing/session-view';
import {waitForFrame} from '../../testing/wait';
import {WelcomeHero} from '../welcome/hero';
import {CommandPaletteDialog} from './index';

const altK = '\x1bk';
const ctrlXP = '\x18p';
const escape = '\x1b';

afterEach(cleanupSessionViews);

function show(view: SolidRender, text: string) {
  return waitForFrame({lastFrame: view.frame}, frame => frame.includes(text));
}

async function clickText(view: SolidRender, text: string, onLine = text) {
  const lines = view.frame().split('\n');
  const row = lines.findIndex(line => line.includes(onLine) && line.includes(text));
  expect(row).toBeGreaterThanOrEqual(0);
  const column = Bun.stringWidth(lines[row]!.slice(0, lines[row]!.indexOf(text)));
  await view.mockMouse.click(column, row);
  await view.flush();
}

test('palette shortcuts do not collide with default bindings across contexts', () => {
  const chords = DEFAULT_BINDINGS.flatMap(binding =>
    binding.keys.flatMap(key => {
      const parsed = parseChord(key);
      return parsed.ok ? [{action: binding.action, key: formatChord(parsed.value)}] : [];
    }),
  );
  for (const key of ['alt+k', 'ctrl+x p']) {
    expect(
      chords.filter(chord => chord.key === key || chord.key.startsWith(key + ' ') || key.startsWith(chord.key + ' ')),
    ).toEqual([{action: 'app:commandPalette', key}]);
  }
});

test.each([altK, ctrlXP])(
  'shell opens the command palette with %p and restores the draft on Escape',
  async shortcut => {
    const {client} = dialogFixture();
    const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
    await view.press('keep this draft');
    await view.press(shortcut);
    const frame = await show(view, 'Command Palette');
    expect(frame).toContain('Search commands');
    expect(frame).toContain('/sandbox');

    await view.press(escape);
    await view.press(' intact');
    expect(view.frame()).not.toContain('Command Palette');
    expect(view.frame()).toContain('❯ keep this draft intact');
  },
);

test('shell closes the palette before routing the selected command to the Theme picker', async () => {
  const {client} = dialogFixture();
  const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
  await view.press(altK);
  await show(view, 'Command Palette');
  await view.press('theme');
  const filtered = await show(view, '/theme');
  expect(filtered).toContain('Theme Picker');
  expect(filtered).toContain('Appearance');
  expect(filtered).not.toContain('/sandbox');

  await view.press('\r');
  const theme = await show(view, 'Code colors');
  expect(theme).toContain('Theme');
  expect(theme).not.toContain('Command Palette');
});

test('standalone palette matches aliases and metadata, ranks command prefixes, and supports keyboard and mouse', async () => {
  const picked: string[] = [];
  let closed = 0;
  const view = await renderSessionView(
    () => <CommandPaletteDialog width={120} busy={false} onSelect={id => picked.push(id)} onClose={() => closed++} />,
    {width: 120, rows: 36},
  );
  await view.press('THEME');
  expect(view.frame()).toContain('❯ /theme');
  await view.press('\r');
  expect(picked).toEqual(['/theme']);

  await view.press('s');
  expect(view.frame()).toContain('❯ /theme'); // plural alias
  await clickText(view, 'THEMEs');
  expect(picked).toEqual(['/theme']); // search field does not select a command
  await clickText(view, '/theme');
  expect(picked).toEqual(['/theme', '/theme']);

  await view.press('\x7f'.repeat('themes'.length));
  await view.press('providers catalog'); // tokens span category and description
  expect(view.frame()).toContain('❯ /model');

  await view.press('\x7f'.repeat('providers catalog'.length));
  await view.press('\x0e');
  await view.press('\r');
  expect(picked.at(-1)).toBe('/usage');
  await view.press('\x10');
  await view.press('\r');
  expect(picked.at(-1)).toBe('/sandbox');

  await view.press(escape);
  await view.press('\x03');
  expect(closed).toBe(2);
});

test('busy palette keeps during-request commands and excludes unavailable and argument-only commands', async () => {
  const [busy, setBusy] = createSignal(true);
  const picked: string[] = [];
  const view = await renderSessionView(
    () => <CommandPaletteDialog width={120} busy={busy()} onSelect={id => picked.push(id)} onClose={() => {}} />,
    {width: 120, rows: 36},
  );
  await view.press('/model');
  expect(view.frame()).toContain('No matches');
  await view.press('\r');
  expect(picked).toEqual([]);

  setBusy(false);
  await show(view, '❯ /model');
  await view.press('\x7f'.repeat('/model'.length));
  for (const excluded of ['/btw', '/batch', '/theme edit']) {
    await view.press(excluded);
    expect(view.frame()).toContain('No matches');
    await view.press('\x7f'.repeat(excluded.length));
  }

  setBusy(true);
  await view.press('/permissions');
  expect(view.frame()).toContain('❯ /permissions');
  await view.press('\r');
  expect(picked).toEqual(['/permissions']);

  await view.press('\x7f'.repeat('/permissions'.length));
  const duringRequest = SLASH_COMMANDS.filter(def => def.duringRequest).map(def => def.command);
  for (const _ of duringRequest) await view.press('\r\x1b[B');
  expect(picked.slice(1)).toEqual(duringRequest);
});

test('Ctrl+C closes the palette without stopping an active turn', async () => {
  let finish!: () => void;
  const held = new Promise<void>(resolve => {
    finish = resolve;
  });
  const {client} = dialogFixture({
    startSession: () => ({id: session.id, selection, messages: []}),
    async *sendTurn(_id, _content, signal) {
      yield {type: 'textDelta', text: 'Streaming test'};
      await held;
      if (!signal?.aborted) yield {type: 'textDelta', text: ' survived'};
    },
  });
  const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
  try {
    await view.press('Start a turn');
    await view.press('\r');
    await show(view, 'Streaming test');

    await view.press(altK);
    await show(view, 'Command Palette');
    await view.press('/model');
    expect(view.frame()).toContain('No matches');
    await view.press('\x03');
    expect(view.frame()).not.toContain('Command Palette');
    expect(client.isSending()).toBe(true);
  } finally {
    finish();
  }
  await show(view, 'Streaming test survived');
});

test('recent session title resumes the SDK session and replaces the hero with its transcript', async () => {
  const resumed: string[] = [];
  const {client} = dialogFixture({
    listSessions: () => [session],
    resumeSession: id => {
      resumed.push(id);
      return {
        id,
        selection,
        messages: [
          {role: 'user', content: 'Saved prompt'},
          {role: 'assistant', content: 'Saved answer'},
        ],
      };
    },
  });
  const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
  await show(view, session.title);
  await clickText(view, session.title);
  const restored = await show(view, 'Saved answer');
  expect(restored).toContain('Saved prompt');
  expect(restored).not.toContain('QUICK START');
  expect(resumed).toEqual([session.id]);
  expect(client.activeSession()?.id).toBe(session.id);
});

test('the hero opens the model picker from the Quick Start row', async () => {
  const {client} = dialogFixture();
  const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
  await show(view, 'QUICK START');
  await clickText(view, 'Switch model & effort');
  expect(await show(view, 'Select model')).not.toContain('QUICK START');
});

test('the hero opens the session picker from the recent sessions header link', async () => {
  const {client} = dialogFixture({listSessions: () => [session]});
  const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
  await show(view, 'RECENT SESSIONS');
  await clickText(view, '/resume', 'RECENT SESSIONS');
  await show(view, 'Resume session');
});

test('clicking the disconnected hero CTA opens provider login', async () => {
  const {client, settings} = dialogFixture({resolveSelection: () => null, listAccounts: () => []});
  settings.accounts = [];
  settings.activeAccountId = null;
  const view = await renderSessionView(() => <SolidShell />, {client, width: 120, rows: 36});
  await show(view, '/login to connect an account');
  await clickText(view, '/login to connect an account');
  await show(view, 'Connect a provider');
});

test('the compact hero CTA dispatches /model when connected without a model', async () => {
  const status = {...dialogFixture().client.status(), selection: null};
  const picked: string[] = [];
  const view = await renderSessionView(
    () => <WelcomeHero width={66} availableRows={18} status={status} onCommand={command => picked.push(command)} />,
    {width: 66, rows: 18},
  );
  await clickText(view, '/model to choose a model');
  expect(picked).toEqual(['/model']);
});
