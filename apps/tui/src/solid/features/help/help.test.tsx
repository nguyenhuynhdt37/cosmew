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
    expect(view.frame()).toContain('General   Commands   Custom commands');
    expect(view.frame()).toContain('Shortcuts');
    await view.press('\t');
    expect(view.frame()).toContain('/theme');
    expect(view.frame()).not.toContain('Shortcuts');
    await view.press('\t');
    expect(view.frame()).toContain('No custom commands found');
    await view.press('\x1b[Z');
    expect(view.frame()).toContain('/theme');
  } finally {
    await view.unmount();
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
