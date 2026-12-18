/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {createSignal} from 'solid-js';
import {PALETTE_COMMANDS} from './catalog';
import {DEFAULT_BINDINGS} from '../../keymap/defaults';
import {formatChord, parseChord} from '../../keymap/keystroke';
import {dialogFixture, selection, session} from '../../testing/dialog-fixture';
import {SolidShell} from '../../shell/shell';
import type {SolidRender} from '../../testing/render-solid';
import {cleanupSessionViews, renderSessionView} from '../../testing/session-view';
import {waitForFrame} from '../../testing/wait';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {WelcomeHero} from '../welcome/hero/main';
import {CommandPaletteDialog} from './main';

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

test('Vietnamese palette finds a localized command from an unaccented query', async () => {
  const {client} = dialogFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await renderSessionView(() => <SolidShell />, {client, width: 100, rows: 30});
  await view.press(altK);
  await show(view, 'Bảng lệnh');
  await view.press('ngon ngu giao dien');
  expect(await show(view, '❯ /language')).toContain('Ngôn ngữ giao diện');
  await view.press('\r');
  expect(await show(view, 'Tiếng Việt')).not.toContain('Bảng lệnh');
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

test('busy palette keeps all commands visible, disables non-duringRequest ones with reason, and rejects gently', async () => {
  const [busy, setBusy] = createSignal(true);
  const picked: string[] = [];
  let closed = 0;
  const view = await renderSessionView(
    () => <CommandPaletteDialog width={120} busy={busy()} onSelect={id => picked.push(id)} onClose={() => closed++} />,
    {width: 120, rows: 36},
  );
  await view.press('/model');
  expect(view.frame()).toContain('/model');
  expect(view.frame()).toContain('(busy — wait or Esc turn)');
  expect(view.frame()).not.toContain('No matches');
  await view.press('\r');
  expect(picked).toEqual([]);
  expect(closed).toBe(0);
  expect(view.frame()).toContain('unavailable while busy');

  // Esc clears non-empty query without closing palette; Esc again closes it
  await view.press(escape);
  expect(closed).toBe(0);
  expect(view.frame()).toContain('Command Palette');

  await view.press('/clear');
  expect(view.frame()).toContain('/clear');
  expect(view.frame()).toContain('(busy — wait or Esc turn)');
  await clickText(view, '/clear', 'Clear Conversation');
  expect(picked).toEqual([]);
  expect(view.frame()).toContain('unavailable while busy');

  setBusy(false);
  await show(view, '❯ /clear');
  await view.press('\x15'); // Ctrl+U clears query
  for (const excluded of ['/btw', '/batch', '/theme edit']) {
    await view.press(excluded);
    expect(view.frame()).toContain('No matches');
    await view.press('\x15');
  }

  setBusy(true);
  await view.press('/permissions');
  expect(view.frame()).toContain('❯ /permissions');
  await view.press('\r');
  expect(picked).toEqual(['/permissions']);

  await view.press('\x15');
  const duringRequest = PALETTE_COMMANDS.filter(entry => entry.item.duringRequest).map(entry => entry.item.command);
  expect(duringRequest).not.toContain('/btw');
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
    expect(view.frame()).toContain('/model');
    expect(view.frame()).toContain('(busy — wait or Esc turn)');
    await view.press('\x03');
    expect(view.frame()).not.toContain('Command Palette');
    expect(client.isSending()).toBe(true);
  } finally {
    finish();
  }
  await show(view, 'Streaming test survived');
});

test('palette search supports cursor editing, Unicode backspace, clipboard paste, Esc clear, and dynamic shortcuts', async () => {
  const {buildKeymap} = await import('../../keymap/keymap');
  const {keymapStore} = await import('../../keymap/store');
  let closed = 0;
  let clipboardValue = 'paste';
  keymapStore.set(
    buildKeymap(
      JSON.stringify({
        bindings: [
          {context: 'Chat', bindings: {'alt+p': null, 'ctrl+k': 'chat:modelPicker'}},
          {context: 'Global', bindings: {'ctrl+y': 'command:/theme'}},
        ],
      }),
    ),
  );
  try {
    const view = await renderSessionView(
      () => (
        <CommandPaletteDialog
          width={100}
          busy={false}
          readClipboard={async () => clipboardValue}
          onSelect={() => {}}
          onClose={() => closed++}
        />
      ),
      {width: 100, rows: 36},
    );

    // Dynamic right-aligned shortcut badges from keymapStore + fixed composer shortcuts
    await view.press('/model');
    expect(view.frame()).toContain('ctrl+k');
    await view.press('\x15'); // Ctrl+U
    await view.press('/theme');
    expect(view.frame()).toContain('ctrl+y');
    await view.press('\x15');
    await view.press('/rewind');
    expect(view.frame()).toContain('esc esc');
    await view.press('\x15');
    await view.press('/help');
    expect(view.frame()).toContain('?');
    await view.press('\x15');

    // Cursor editing: Left/Right/Home/End/Ctrl+A/E/U/K/W & Unicode Backspace
    await view.press('alpha beta');
    expect(view.frame()).toContain('alpha beta▏');
    await view.press('\x1b[D\x1b[D\x1b[D\x1b[D'); // 4x Left -> before "beta"
    expect(view.frame()).toContain('alpha ▏beta');
    await view.press('\x1b[H'); // Home
    expect(view.frame()).toContain('▏alpha beta');
    await view.press('\x1b[F'); // End
    expect(view.frame()).toContain('alpha beta▏');
    await view.press('\x01'); // Ctrl+A
    expect(view.frame()).toContain('▏alpha beta');
    await view.press('\x05'); // Ctrl+E
    expect(view.frame()).toContain('alpha beta▏');
    await view.press('\x17'); // Ctrl+W deletes "beta"
    expect(view.frame()).toContain('alpha ▏');
    await view.press('mid tail');
    await view.press('\x01' + '\x1b[C'.repeat(6)); // after "alpha "
    await view.press('\x0b'); // Ctrl+K kills to end
    expect(view.frame()).toContain('alpha ▏');
    await view.press('\x15'); // Ctrl+U clears to start

    // Unicode grapheme cluster Backspace
    await view.press('a👨‍👩‍👧');
    expect(view.frame()).toContain('a👨‍👩‍👧▏');
    await view.press('\x7f');
    expect(view.frame()).toContain('a▏');
    expect(view.frame()).not.toContain('👨‍👩‍👧');
    await view.press('\x7f');

    // Ctrl+V clipboard paste + Esc clears query before closing on second Esc
    await view.press('\x16');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('paste▏'));
    await view.press(escape);
    expect(closed).toBe(0);
    expect(view.frame()).toContain('▏Search commands');
    await view.press(escape);
    expect(closed).toBe(1);
  } finally {
    keymapStore.reset();
  }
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
  await show(view, '/model model');
  await clickText(view, '/model model');
  expect(await show(view, 'Select model')).not.toContain('┃ ❯');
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

test('category pills, Tab/Shift+Tab cycling, and staged Esc (query -> category -> close) filter commands cleanly', async () => {
  const picked: string[] = [];
  let closed = 0;
  const view = await renderSessionView(
    () => <CommandPaletteDialog width={120} busy={false} onSelect={id => picked.push(id)} onClose={() => closed++} />,
    {width: 120, rows: 36},
  );
  // Category bar lists All + natural categories from SLASH_COMMANDS
  expect(view.frame()).toContain('All');
  expect(view.frame()).toContain('Appearance');
  expect(view.frame()).toContain('Sessions');

  // Click Appearance pill -> filters strictly to Appearance commands
  await clickText(view, 'Appearance', 'All');
  expect(view.frame()).toContain('/theme');
  expect(view.frame()).not.toContain('/sandbox');

  // Type a query inside Appearance, then Esc clears query first without leaving Appearance
  await view.press('theme');
  expect(view.frame()).toContain('❯ /theme');
  await view.press(escape);
  expect(closed).toBe(0);
  expect(view.frame()).toContain('Esc all');
  expect(view.frame()).not.toContain('/sandbox');

  // Second Esc resets category back to All without closing
  await view.press(escape);
  expect(closed).toBe(0);
  expect(view.frame()).toContain('/sandbox');
  expect(view.frame()).toContain('Esc close');

  // Tab advances to next category (Workspace & Security), Shift+Tab returns to All
  await view.press('\t');
  expect(view.frame()).toContain('/sandbox');
  expect(view.frame()).not.toContain('/theme');
  await view.press('\x1b[Z');
  expect(view.frame()).toContain('/sandbox');
  expect(view.frame()).toContain('Esc close');

  // Esc from All with empty query closes the palette
  await view.press(escape);
  expect(closed).toBe(1);
});

test('wide palette renders 2-column Command Inspector with metadata, busy warning, and clickable Run action', async () => {
  const [busy, setBusy] = createSignal(false);
  const picked: string[] = [];
  const view = await renderSessionView(
    () => <CommandPaletteDialog width={120} busy={busy()} onSelect={id => picked.push(id)} onClose={() => {}} />,
    {width: 120, rows: 36},
  );

  // Move to /usage which has aliases (/cost, /stats) and is available while busy
  await view.press('/usage');
  const usageFrame = view.frame();
  expect(usageFrame).toContain('Usage & Estimated Cost');
  expect(usageFrame).toContain('Command details');
  expect(usageFrame).toMatch(/Command\s+\/usage/);
  expect(usageFrame).toMatch(/Category\s+Navigation/);
  expect(usageFrame).toMatch(/Aliases\s+\/cost, \/stats/);
  expect(usageFrame).toMatch(/Availability\s+Available/);
  expect(usageFrame).toContain('Description');
  expect(usageFrame).toContain('▶ Run /usage (Enter)');

  // Click the Inspector's Run button to execute the highlighted command
  await clickText(view, '▶ Run /usage (Enter)');
  expect(picked).toEqual(['/usage']);

  // Inspect /model which has optional arguments and becomes disabled when busy
  await view.press('\x15');
  await view.press('/model');
  const idleModel = view.frame();
  expect(idleModel).toMatch(/Arguments\s+optional/);
  expect(idleModel).toMatch(/Shortcut\s+\S+/);
  expect(idleModel).toContain('▶ Run /model (Enter)');

  setBusy(true);
  await show(view, 'Blocked while streaming');
  expect(view.frame()).toContain('Unavailable while busy');
  // Clicking the disabled Run button in the Inspector does not dispatch /model
  await clickText(view, '▶ Run /model (Enter)');
  expect(picked).toEqual(['/usage']);
});

test('narrow and 40x15 palettes keep single-column layout within viewport bounds', async () => {
  const view80 = await renderSessionView(
    () => <CommandPaletteDialog width={80} busy={false} onSelect={() => {}} onClose={() => {}} />,
    {width: 80, rows: 24},
  );
  expect(view80.frame()).toContain('All');
  expect(view80.frame()).not.toContain('▶ Run');

  const view40 = await renderSessionView(
    () => <CommandPaletteDialog width={40} busy={false} onSelect={() => {}} onClose={() => {}} />,
    {width: 40, rows: 15},
  );
  const lines = view40.frame().split('\n');
  expect(lines.length).toBeLessThanOrEqual(15);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  expect(view40.frame()).not.toContain('▶ Run');

  // Minimum 2-column split threshold (88x18) renders Inspector within exact viewport bounds
  const view88 = await renderSessionView(
    () => <CommandPaletteDialog width={88} busy={false} onSelect={() => {}} onClose={() => {}} />,
    {width: 88, rows: 18},
  );
  const lines88 = view88.frame().split('\n');
  expect(lines88.length).toBeLessThanOrEqual(18);
  for (const line of lines88) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(88);
  expect(view88.frame()).toContain('▶ Run');
});

test('CommandPaletteDialog fills full-screen 120x40 viewport with ✕ Esc, footerDivider, expanded list, Rich Inspector StudioMetaGrid, and 40x15 safety', async () => {
  const [busy, setBusy] = createSignal(false);
  let closed = 0;
  const view = await renderSessionView(
    () => (
      <LiveDialog rows={40} fullScreen>
        <CommandPaletteDialog width={120} busy={busy()} onSelect={() => {}} onClose={() => closed++} />
      </LiveDialog>
    ),
    {width: 120, rows: 40},
  );
  const frame = view.frame();
  const lines = frame.split('\n');
  expect(lines).toHaveLength(40);
  expect(lines[1]).toContain('Command Palette');
  expect(lines[1]).toContain('✕ Esc');
  expect(lines[38]).toContain('─'.repeat(116));
  expect(lines[39]).toContain('Esc close');
  expect(lines[36]).toContain('│');
  expect(lines[37]).toMatch(/[│└]/);

  // Full-height expands visible command list to 15 two-line entries (30 rows)
  expect(frame).toMatch(/1–15 of \d+/);

  // Rich Command Inspector metadata grid + description + Run action
  expect(frame).toContain('Command details');
  expect(frame).toMatch(/Command\s+\/\S+/);
  expect(frame).toMatch(/Category\s+\S+/);
  expect(frame).toMatch(/Availability\s+Available/);
  expect(frame).toContain('Description');
  expect(frame).toContain('▶ Run');

  // Streaming busy state updates Availability to Blocked while streaming
  await view.press('/model');
  setBusy(true);
  await show(view, 'Blocked while streaming');
  expect(view.frame()).toMatch(/Availability\s+Blocked while streaming/);
  expect(view.frame()).toContain('Unavailable while busy');

  // Click top-right ✕ Esc closes the palette directly
  await clickText(view, '✕ Esc');
  expect(closed).toBe(1);

  // Narrow 40x15 full-screen stays bounded and omits close chrome / footerDivider
  const narrow = await renderSessionView(
    () => (
      <LiveDialog rows={15} fullScreen>
        <CommandPaletteDialog width={40} busy={false} onSelect={() => {}} onClose={() => {}} />
      </LiveDialog>
    ),
    {width: 40, rows: 15},
  );
  const narrowFrame = narrow.frame();
  const narrowLines = narrowFrame.split('\n');
  expect(narrowLines.length).toBeLessThanOrEqual(15);
  for (const line of narrowLines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(40);
  expect(narrowFrame).not.toContain('✕ Esc');
  expect(narrowLines[13]?.trim()).not.toBe('─'.repeat(36));
  expect(narrowLines.at(-1)).toContain('Esc close');
});
