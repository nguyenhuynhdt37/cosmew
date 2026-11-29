/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {SolidShell} from '../../shell';
import {renderSolid} from '../../testing/render-solid';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';

test('production-owned shell never mistakes enabled tools for persisted folder consent', async () => {
  const {client} = dialogFixture();
  expect(client.toolsEnabled()).toBe(true);
  expect(client.workspaceTrusted()).toBe(false);
  const view = await renderSolid(() => <SolidShell client={client} />, {client});
  try {
    expect(view.frame()).toContain('❯ No, exit');
    expect(client.toolsEnabled()).toBe(false);
    await view.press('\r');
    expect(client.workspaceTrusted()).toBe(false);
    expect(client.toolsEnabled()).toBe(false);
  } finally {
    await view.unmount();
  }
});

test('context-only embedding leaves tool enablement to its lifecycle owner', async () => {
  const {client} = dialogFixture();
  client.setToolsEnabled(false);
  const view = await renderSolid(() => <SolidShell />, {client});
  try {
    expect(client.toolsEnabled()).toBe(false);
    await view.press('draft');
    await view.press('\r');
    expect(client.toolsEnabled()).toBe(false);
    expect(view.frame()).toContain('draft');
  } finally {
    await view.unmount();
  }
});

test('a rejected remote verification keeps its draft and renders only a safe diagnostic', async () => {
  const {client} = dialogFixture();
  client.trustWorkspace();
  client.verifyAccount = async () => {
    throw new Error('private remote response');
  };
  const view = await renderSolid(() => <SolidShell client={client} />, {client});
  try {
    await view.press('keep draft');
    await view.press('\r');
    expect(view.frame()).toContain('Could not verify the account connection');
    expect(view.frame()).toContain('Connect · accounts');
    expect(view.frame()).not.toContain('private remote response');
    await view.press('\x1b');
    expect(view.frame()).toContain('keep draft');
  } finally {
    await view.unmount();
  }
});

test('Escape during verification aborts it and retains the draft without sending', async () => {
  let signal: AbortSignal | undefined;
  let finish!: () => void;
  let turns = 0;
  const {client} = dialogFixture({
    validateAccount: async (_account, abort) => {
      signal = abort;
      await new Promise<void>(resolve => {
        finish = resolve;
      });
      return {models: 1, validation: 'fixture'};
    },
    startSession: () => ({id: 'cancel-verification', selection, messages: []}),
    async *sendTurn() {
      turns++;
      yield {type: 'textDelta', text: 'Unexpected'};
    },
  });
  client.trustWorkspace();
  const view = await renderSolid(() => <SolidShell client={client} />, {client});
  try {
    await view.press('keep draft');
    await view.press('\r');
    await view.press('\x1b');
    expect(signal?.aborted).toBe(true);
    finish();
    await Bun.sleep(0);
    await view.flush();
    expect(turns).toBe(0);
    expect(view.frame()).toContain('keep draft');
  } finally {
    await view.unmount();
  }
});
