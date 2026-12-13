/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {SLASH_COMMANDS} from '@cosmew/sdk';
import {dialogFixture} from '../../../core/features/picker/test-fixture';
import {buildKeymap} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {renderSolid} from '../../testing/render-solid';
import {SolidShell} from '../../shell';
import {HelpDialog} from '.';
import {commandRows, shortcutRows} from '../../../core/features/help/logic';
import {vietnameseCommandDescriptions, vietnameseCommandTitles} from '../../../core/features/help/copy';

test('help lists the SDK commands in order and generates shortcuts from user keybindings', () => {
  expect(commandRows().map(item => item.id)).toEqual(
    SLASH_COMMANDS.filter(command => command.help !== false).map(command => command.command),
  );
  keymapStore.set(
    buildKeymap(
      JSON.stringify({bindings: [{context: 'Chat', bindings: {'ctrl+g': null, 'ctrl+e': 'chat:externalEditor'}}]}),
    ),
  );
  try {
    expect(shortcutRows(110).join('\n')).toContain('ctrl+e');
    expect(shortcutRows(110).join('\n')).not.toContain('ctrl+g');
  } finally {
    keymapStore.reset();
  }
});

test('help tabs show General, built-in Commands and Custom commands', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <HelpDialog />, {client, width: 110, rows: 60});
  try {
    expect(view.frame()).toContain('[General]');
    expect(view.frame()).toContain('Commands');
    expect(view.frame()).toContain('Custom commands');
    expect(view.frame()).toContain('Shortcuts');
    expect(view.frame()).toContain('↑/↓/PgUp/PgDn scroll · ←/→ tabs · Esc close');
    await view.press('\t');
    expect(view.frame()).toContain('Workspace & Security');
    expect(view.frame()).toContain('/sandbox');
    expect(view.frame()).toContain('Filter commands');
    expect(view.frame()).toContain('Type to filter · ↑/↓ move · Enter run · ←/→ tabs · Esc close');
    expect(view.frame()).not.toContain('Shortcuts');
    await view.press('\t');
    expect(view.frame()).toContain('No custom commands found');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('/sandbox');
    await view.press('theme');
    expect(view.frame()).toContain('/theme');
  } finally {
    await view.unmount();
  }
});

test('Vietnamese help translates both tabs and shortcut text while retaining canonical commands', async () => {
  const {client} = dialogFixture();
  client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await renderSolid(() => <HelpDialog />, {client, width: 110, rows: 40});
  try {
    expect(view.frame()).toContain('Trợ giúp');
    expect(view.frame()).toContain('[Chung]');
    expect(view.frame()).toContain('Phím tắt');
    expect(view.frame()).toContain('để chạy lệnh shell');
    await view.press('\t');
    await view.press('/language');
    expect(view.frame()).toContain('/language');
    expect(view.frame()).toContain('Chọn ngôn ngữ hiển thị trong terminal');
    await view.press('ZZZ');
    expect(view.frame()).toContain('Không có kết quả');
    await view.press('\t');
    expect(view.frame()).toContain('Chưa có lệnh tùy chỉnh');
  } finally {
    await view.unmount();
  }
});

test('every public slash command has localized help and picker labels', () => {
  for (const row of commandRows()) {
    expect(vietnameseCommandDescriptions[row.id], row.id).toBeTruthy();
    expect(vietnameseCommandTitles[row.id], row.id).toBeTruthy();
  }
});

test('help General tab scrolls cleanly in small terminals and reflects vim, efforts, and 2-column width', async () => {
  const {account, model} = await import('../../../core/features/picker/test-fixture');
  const noEffortFixture = dialogFixture({
    cachedModels: () => [{...model, id: 'plain-model', name: 'Plain Model', reasoningEfforts: undefined}],
    resolveSelection: () => ({accountId: account.id, modelId: 'plain-model'}),
  });
  noEffortFixture.client.setEditorMode('vim');

  // 62 <= width < 96 uses a 2-column layout without spilling over width
  const midRows = shortcutRows(80, undefined, {efforts: false, vim: false});
  expect(midRows.length).toBeLessThan(20);
  expect(midRows.some(line => /\S {2,}\S/.test(line))).toBe(true);
  for (const line of shortcutRows(62, undefined, {efforts: true, vim: true})) {
    expect(Bun.stringWidth(line)).toBeLessThanOrEqual(60);
  }

  // 3-column table at 100 columns always leaves >= 2 spaces between columns (never glues columns like "historyctrl+")
  const wide100 = shortcutRows(100);
  expect(wide100.join('\n')).not.toContain('historyctrl');
  for (const line of wide100) {
    const parts = line.trimEnd().split(/ {2,}/);
    expect(parts.length).toBeGreaterThanOrEqual(1);
    expect(line).not.toMatch(/history[^\s]/);
  }

  // 40x15 scrolls all the way to HELP_MORE and reflects vim + omitted efforts
  const small = await renderSolid(() => <HelpDialog />, {client: noEffortFixture.client, width: 40, rows: 15});
  try {
    expect(small.frame()).toContain('PgUp/PgDn');
    expect(small.frame()).not.toContain('shift+↑/↓ to change effort');
    expect(small.frame()).not.toContain('docs/)');
    const seen = [small.frame()];
    for (let i = 0; i < 6 && !small.frame().includes('docs/)'); i++) {
      await small.press('\x1b[6~'); // PageDown
      seen.push(small.frame());
    }
    expect(small.frame()).toContain('docs/)');
    expect(seen.join('\n')).toContain('visual');
  } finally {
    await small.unmount();
  }
});

test('help Commands and Custom commands filter, group by category, and prefill required-argument commands', async () => {
  const {client} = dialogFixture({
    skills: () => ({
      skills: [
        {
          path: '/fixture/.cosmew/skills/review/SKILL.md',
          directory: '/fixture/.cosmew/skills/review',
          shortPath: '.cosmew/skills/review/SKILL.md',
          name: 'review',
          description: 'Review changes',
          source: 'project',
          disableModelInvocation: false,
        },
        {
          path: '/home/.cosmew/skills/notes/SKILL.md',
          directory: '/home/.cosmew/skills/notes',
          shortPath: '~/.cosmew/skills/notes/SKILL.md',
          name: 'notes',
          description: 'Manage notes',
          source: 'user',
          disableModelInvocation: false,
        },
      ],
      warnings: [],
      errors: [],
    }),
  });
  const ran: string[] = [];
  const drafted: string[] = [];
  const view = await renderSolid(
    () => <HelpDialog onCommand={cmd => ran.push(cmd)} onSelectDraft={draft => drafted.push(draft)} />,
    {client, width: 100, rows: 30},
  );
  try {
    await view.press('\t'); // Commands
    expect(view.frame()).toContain('Workspace & Security');
    await view.press('btw');
    expect(view.frame()).toContain('/btw');
    await view.press('\r');
    expect(ran).toEqual([]);
    expect(drafted).toEqual(['/btw ']);

    await view.press('\x1b'); // Esc clears filter
    await view.press('theme');
    await view.press('\r');
    expect(ran).toEqual(['/theme']);

    await view.press('\x1b'); // clear 'theme'
    await view.press('\t'); // Custom commands
    expect(view.frame()).toContain('Filter custom commands');
    expect(view.frame()).toContain('Project');
    expect(view.frame()).toContain('User');
    await view.press('notes');
    expect(view.frame()).toContain('/notes');
    expect(view.frame()).not.toContain('/review');
    await view.press('\r');
    expect(ran).toEqual(['/theme', '/notes']);
  } finally {
    await view.unmount();
  }

  // Without onSelectDraft, selecting a required-arg command does not invoke onCommand with empty args
  const ranFallback: string[] = [];
  const fallback = await renderSolid(() => <HelpDialog onCommand={cmd => ranFallback.push(cmd)} />, {
    client,
    width: 100,
    rows: 30,
  });
  try {
    await fallback.press('\t');
    await fallback.press('batch');
    await fallback.press('\r');
    expect(ranFallback).toEqual([]);
    expect(fallback.frame()).toContain('/batch requires arguments');
  } finally {
    await fallback.unmount();
  }
});

test('question-mark shortcut table closes on Escape and is separate from the help overlay', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 110, rows: 60});
  try {
    await view.press('?');
    expect(view.frame()).toContain('ctrl+g');
    await view.press('\x1b');
    expect(view.frame()).not.toContain('ctrl+g');
    await view.press('/help');
    await view.press('\r');
    expect(view.frame()).toContain('Shortcuts');
    expect(view.frame()).not.toContain('? help');
    await view.press('\x1b');
    expect(view.frame()).toContain('? help');
  } finally {
    await view.unmount();
  }
});

test('shell clears a draft before arming the double Ctrl+C exit', async () => {
  const {client} = dialogFixture();
  let exits = 0;
  const view = await renderSolid(
    () => (
      <SolidShell
        onExit={() => {
          exits++;
        }}
      />
    ),
    {client, width: 80, rows: 24},
  );
  try {
    await view.press('draft');
    await view.press('\x03');
    expect(view.frame()).not.toContain('draft');
    expect(exits).toBe(0);
    await view.press('\x03');
    expect(view.frame()).toContain('Ctrl+C again to exit');
    expect(exits).toBe(0);
    await view.press('\x03');
    expect(exits).toBe(1);
  } finally {
    await view.unmount();
  }
});

test('external editor and suspend callbacks run through the runtime suspension hook', async () => {
  const {client} = dialogFixture();
  const calls: string[] = [];
  const view = await renderSolid(
    () => (
      <SolidShell
        suspend={async work => {
          calls.push('leave');
          await work();
          calls.push('return');
        }}
        onEdit={async draft => {
          calls.push(`edit:${draft}`);
          return 'edited';
        }}
        onSuspend={() => {
          calls.push('suspend');
        }}
      />
    ),
    {client, width: 80, rows: 24},
  );
  try {
    await view.press('hello');
    await view.press('\x07');
    expect(calls).toEqual(['leave', 'edit:hello', 'return']);
    expect(view.frame()).toContain('edited');
    await view.press('\x1a');
    expect(calls.slice(-3)).toEqual(['leave', 'suspend', 'return']);
  } finally {
    await view.unmount();
  }
});

test('shell keeps a short bypass warning while the mode is active', async () => {
  const {BYPASS_PERMISSIONS_WARNING} = await import('@cosmew/contracts');
  const {client} = dialogFixture({permissionMode: 'bypassPermissions'});
  const view = await renderSolid(() => <SolidShell />, {client, width: 160, rows: 30});
  try {
    expect(view.frame()).toContain('Bypass active');
    expect(view.frame()).not.toContain(BYPASS_PERMISSIONS_WARNING.split('.')[0]!);
    client.setPermissionMode('default');
    await view.flush();
    expect(view.frame()).not.toContain('Bypass active');
  } finally {
    await view.unmount();
  }
});

test('shell slots retain transcript and plan while the modal replaces composer and status', async () => {
  const {TextLine} = await import('../../ui');
  const {client} = dialogFixture();
  const view = await renderSolid(
    () => (
      <SolidShell
        slots={{
          transcript: <TextLine>Transcript slot</TextLine>,
          plan: <TextLine>Plan slot</TextLine>,
          composer: <TextLine>Composer slot</TextLine>,
          status: <TextLine>Status slot</TextLine>,
        }}
      />
    ),
    {client, width: 110, rows: 60},
  );
  try {
    for (const text of ['Transcript slot', 'Plan slot', 'Composer slot', 'Status slot'])
      expect(view.frame()).toContain(text);
    await view.press('/theme');
    await view.press('\r');
    expect(view.frame()).toContain('Transcript slot');
    expect(view.frame()).toContain('Plan slot');
    expect(view.frame()).toContain('Preview ·');
    expect(view.frame()).not.toContain('Composer slot');
    expect(view.frame()).not.toContain('Status slot');
    await view.press('\x1b');
    expect(view.frame()).toContain('Composer slot');
    expect(view.frame()).toContain('Status slot');
  } finally {
    await view.unmount();
  }
});

function locateInFrame(frame: string, needle: string): {row: number; column: number} {
  const lines = frame.split('\n');
  for (let row = 0; row < lines.length; row++) {
    const index = lines[row]!.indexOf(needle);
    if (index >= 0) {
      return {row, column: Bun.stringWidth(lines[row]!.slice(0, index))};
    }
  }
  throw new Error(`Expected ${JSON.stringify(needle)} in frame:\n${frame}`);
}

test('full-screen wide Help General tab shows clickable quick-jump pills and hides command pills without onCommand', async () => {
  const {LiveDialog} = await import('../../ui');
  const {useOverlay} = await import('../../contexts/overlay');
  const {onMount, Show} = await import('solid-js');
  const {client} = dialogFixture();
  const ran: string[] = [];

  function RoutedHelpHarness(props: {withCommands: boolean}) {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open('help', () => (
        <LiveDialog rows={30} fullScreen>
          <HelpDialog onCommand={props.withCommands ? cmd => ran.push(cmd) : undefined} />
        </LiveDialog>
      ));
    });
    return (
      <Show when={overlay.active}>
        {entry => {
          const content = entry().content;
          return typeof content === 'function' ? content() : content;
        }}
      </Show>
    );
  }

  const withCmds = await renderSolid(() => <RoutedHelpHarness withCommands />, {client, width: 110, rows: 30});
  try {
    expect(withCmds.frame()).toContain('[Commands]');
    expect(withCmds.frame()).toContain('[Custom commands]');
    expect(withCmds.frame()).toContain('[/model]');
    expect(withCmds.frame()).toContain('[/permissions]');
    expect(withCmds.frame()).toContain('[/sandbox]');
    expect(withCmds.frame()).toContain('[/mcp]');
    expect(withCmds.frame()).toContain('Shortcuts');

    // Clicking [Commands] jumps directly to the Commands tab.
    const commandsPill = locateInFrame(withCmds.frame(), '[Commands]');
    await withCmds.mockMouse.click(commandsPill.column + 2, commandsPill.row, 0);
    await withCmds.flush();
    expect(withCmds.frame()).toContain('Filter commands');

    // Return to General and click [Custom commands].
    await withCmds.press('\x1b[Z');
    const customPill = locateInFrame(withCmds.frame(), '[Custom commands]');
    await withCmds.mockMouse.click(customPill.column + 2, customPill.row, 0);
    await withCmds.flush();
    expect(withCmds.frame()).toContain('No custom commands found');

    // Return to General; non-primary / modifier clicks on [/model] are ignored.
    await withCmds.press('\t');
    const modelPill = locateInFrame(withCmds.frame(), '[/model]');
    await withCmds.mockMouse.click(modelPill.column + 2, modelPill.row, 2);
    await withCmds.mockMouse.click(modelPill.column + 2, modelPill.row, 0, {modifiers: {ctrl: true}});
    await withCmds.flush();
    expect(ran).toEqual([]);

    // Primary click on [/sandbox] closes Help and triggers onCommand('/sandbox').
    const sandboxPill = locateInFrame(withCmds.frame(), '[/sandbox]');
    await withCmds.mockMouse.click(sandboxPill.column + 2, sandboxPill.row, 0);
    await withCmds.flush();
    expect(ran).toEqual(['/sandbox']);
    expect(withCmds.frame()).not.toContain('Shortcuts');
  } finally {
    await withCmds.unmount();
  }

  // Without onCommand, only tab-jump pills appear.
  const withoutCmds = await renderSolid(() => <RoutedHelpHarness withCommands={false} />, {
    client,
    width: 110,
    rows: 30,
  });
  try {
    expect(withoutCmds.frame()).toContain('[Commands]');
    expect(withoutCmds.frame()).toContain('[Custom commands]');
    expect(withoutCmds.frame()).not.toContain('[/model]');
    expect(withoutCmds.frame()).not.toContain('[/mcp]');
  } finally {
    await withoutCmds.unmount();
  }

  // Below 92 columns, quick-jump pills are omitted even in full-screen mode.
  const narrowFull = await renderSolid(
    () => (
      <LiveDialog rows={30} fullScreen>
        <HelpDialog onCommand={cmd => ran.push(cmd)} />
      </LiveDialog>
    ),
    {client, width: 80, rows: 30},
  );
  try {
    expect(narrowFull.frame()).not.toContain('[/model]');
    expect(narrowFull.frame()).toContain('Shortcuts');
  } finally {
    await narrowFull.unmount();
  }
});
