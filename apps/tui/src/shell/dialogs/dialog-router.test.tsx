/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {useOverlay} from '../../contexts/overlay';
import {dialogFixture} from '../../testing/dialog-fixture';
import {renderSolid} from '../../testing/render-solid';
import {PickerDialog} from '../../ui/dialog/picker-dialog';
import {SolidShell} from '../shell';

const request = {
  capability: 'fs.read' as const,
  action: 'read',
  target: 'a.ts',
  reason: 'Read file',
  decisions: ['once'] as const,
};

test('shell routes security/account/config commands through the shared dialogs and SDK mode parser', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 120, rows: 50});
  try {
    for (const [command, text] of [
      ['/permissions', 'Mode & Trust'],
      ['/sandbox', 'Dependencies'],
      ['/model', 'Select model'],
      ['/image-model', 'Image generation model'],
      ['/imgmodel', 'Image generation model'],
      ['/effort', 'Reasoning effort'],
      ['/login', 'Connect a provider'],
      ['/config', 'Appearance scope: global'],
    ]) {
      await view.press(command!);
      await view.press('\r');
      expect(view.frame()).toContain(text!);
      await view.press('\x1b');
    }
    await view.press('/switch');
    await view.press('\r');
    expect(view.frame()).toContain('Unknown slash command');
    await view.press('/permissions plan');
    await view.press('\r');
    expect(client.permissionMode()).toBe('plan');
    await view.press('/permissions accept-edits');
    await view.press('\r');
    expect(client.permissionMode()).toBe('acceptEdits');
  } finally {
    await view.unmount();
  }
});

test('shell presents pending permissions without approving and Escape denies before restoring the underlying dialog', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell initialCommand="/config" />, {client, width: 80, rows: 40});
  try {
    expect(view.frame()).toContain('Settings');
    const pending = client.enqueuePermissionRequest({...request, decisions: [...request.decisions]});
    await view.flush();
    expect(view.frame()).toContain('Read file');
    expect(client.listPendingPermissions()).toHaveLength(1);
    await view.press('\x1b');
    expect(client.listPermissions().find(value => value.approvalId === pending.approvalId)?.status).toBe('denied');
    expect(view.frame()).toContain('Settings');
  } finally {
    await view.unmount();
  }
});

test('a live permission keeps focus when another request arrives, and each closes only its own waiter', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 80, rows: 40});
  try {
    const first = client.enqueuePermissionRequest({...request, target: 'first.ts', decisions: [...request.decisions]});
    await view.flush();
    const second = client.enqueuePermissionRequest({
      ...request,
      target: 'second.ts',
      decisions: [...request.decisions],
    });
    await view.flush();
    expect(view.frame()).toContain('first.ts');
    expect(client.listPendingPermissions()).toHaveLength(2);
    await view.press('\x1b');
    expect(client.listPermissions().find(value => value.approvalId === first.approvalId)?.status).toBe('denied');
    expect(view.frame()).toContain('second.ts');
    expect(client.listPermissions().find(value => value.approvalId === second.approvalId)?.status).toBe('pending');
    await view.press('\x1b');
    expect(client.listPendingPermissions()).toHaveLength(0);
  } finally {
    await view.unmount();
  }
});

test('question overlay owns keys while background slot controls stay inactive, and closing dismisses', async () => {
  const {client} = dialogFixture();
  let background = 0;
  function Host() {
    const overlay = useOverlay();
    return (
      <PickerDialog
        title="Host"
        items={[{id: 'replace', label: 'Replace'}]}
        onSelect={() => {
          background++;
          overlay.open('replacement', null);
        }}
      />
    );
  }
  const view = await renderSolid(() => <SolidShell slots={{composer: <Host />}} />, {client, width: 80, rows: 40});
  try {
    const pending = client.askUser([
      {
        id: 'choice',
        header: 'Choice',
        question: 'Choose speed',
        options: [{label: 'Fast', description: 'Low latency'}],
      },
    ]);
    await view.flush();
    expect(view.frame()).toContain('Choose speed');
    await view.press('Replace');
    await view.press('\r');
    expect(await pending).toEqual({kind: 'answered', answers: {choice: {answers: ['Fast']}}});
    expect(background).toBe(0);
    const dismissed = client.askUser([
      {id: 'choice', header: 'Choice', question: 'Choose speed', options: [{label: 'Fast', description: ''}]},
    ]);
    await view.flush();
    await view.press('\x1b');
    expect(await dismissed).toEqual({kind: 'dismissed'});
  } finally {
    await view.unmount();
  }
});

test('shell disposal denies pending interactions and disables tools and user input', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client});
  const permission = client.enqueuePermissionRequest({...request, decisions: [...request.decisions]});
  const question = client.askUser([
    {id: 'q', header: 'Question', question: 'Choose', options: [{label: 'Yes', description: ''}]},
  ]);
  await view.flush();
  await view.unmount();
  expect(client.listPermissions().find(value => value.approvalId === permission.approvalId)?.status).toBe('denied');
  expect(await question).toEqual({kind: 'dismissed'});
  expect(client.toolsEnabled()).toBe(false);
});

test('Ctrl+C and Ctrl+D ask before closing a dialog; the second press denies its waiter', async () => {
  for (const [key, label] of [
    ['\x03', 'Ctrl-C'],
    ['\x04', 'Ctrl-D'],
  ] as const) {
    const {client} = dialogFixture();
    const view = await renderSolid(() => <SolidShell />, {client, width: 100, rows: 40});
    try {
      client.enqueuePermissionRequest({...request, decisions: [...request.decisions]});
      await view.flush();
      await view.press(key);
      expect(client.listPendingPermissions()).toHaveLength(1);
      expect(view.frame()).toContain(`Press ${label} again to close`);
      await view.press(key);
      expect(client.listPendingPermissions()).toHaveLength(0);
      expect(client.listPermissions()[0]?.status).toBe('denied');
    } finally {
      await view.unmount();
    }
  }
});

test('shell routes /diff below 110 columns to DiffDialog and surfaces pendingCount for queued prompts', async () => {
  const {client} = dialogFixture();
  const view = await renderSolid(() => <SolidShell />, {client, width: 80, rows: 24});
  try {
    await view.press('/diff');
    await view.press('\r');
    await view.flush();
    expect(view.frame()).toContain('Diff');
    expect(view.frame()).toContain('source:');
    await view.press('\x1b');
    await view.flush();

    const p1 = client.enqueuePermissionRequest({...request, target: 'one.ts', decisions: [...request.decisions]});
    const p2 = client.enqueuePermissionRequest({...request, target: 'two.ts', decisions: [...request.decisions]});
    await view.flush();
    expect(view.frame()).toContain('(1 of 2 pending)');
    await view.press('\x1b');
    expect(client.listPermissions().find(item => item.approvalId === p1.approvalId)?.status).toBe('denied');
    await view.flush();
    expect(view.frame()).not.toContain('pending)');
    await view.press('\x1b');
    expect(client.listPermissions().find(item => item.approvalId === p2.approvalId)?.status).toBe('denied');

    client.setUserInputAvailable(true);
    const q1 = client.askUser([
      {id: 'q1', header: 'Q1', question: 'First?', options: [{label: 'Yes', description: ''}]},
    ]);
    const q2 = client.askUser([
      {id: 'q2', header: 'Q2', question: 'Second?', options: [{label: 'No', description: ''}]},
    ]);
    await view.flush();
    expect(view.frame()).toContain('(1 of 2 pending)');
    await view.press('\x1b');
    expect(await q1).toEqual({kind: 'dismissed'});
    await view.flush();
    expect(view.frame()).not.toContain('pending)');
    await view.press('\x1b');
    expect(await q2).toEqual({kind: 'dismissed'});
  } finally {
    await view.unmount();
  }
});
