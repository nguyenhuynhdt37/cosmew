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

test('composer opens and accepts typing immediately after folder consent while slow MCP/catalog prep is pending, and send awaits it', async () => {
  let prepStarted = 0;
  let prepFinished = false;
  let finishPrep!: () => void;
  const turns: string[] = [];
  const {client} = dialogFixture({
    validateAccount: async () => ({models: 1, validation: 'fixture'}),
    startSession: () => ({id: 'slow-prep-session', selection, messages: []}),
    prepareWorkspace: async signal => {
      prepStarted++;
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(new Error('aborted'));
        signal?.addEventListener('abort', onAbort, {once: true});
        finishPrep = () => {
          signal?.removeEventListener('abort', onAbort);
          prepFinished = true;
          resolve();
        };
      });
    },
    async *sendTurn(_id, content) {
      turns.push(content);
      yield {type: 'textDelta', text: 'Reply after slow prep'};
    },
  });
  const view = await renderSolid(() => <SolidShell client={client} />, {client, width: 100, rows: 30});
  try {
    expect(view.frame()).toContain('Yes, I trust this folder');
    prepStarted = 0;
    prepFinished = false;
    await view.press('\x1b[B');
    const tEnter = performance.now();
    await view.press('\r');
    const deadline = performance.now() + 200;
    while (!view.frame().includes('manual mode on') && performance.now() < deadline) {
      await Bun.sleep(5);
      await view.flush();
    }
    const elapsedMs = performance.now() - tEnter;
    expect(view.frame()).toContain('manual mode on');
    expect(elapsedMs).toBeLessThan(200);
    expect(prepStarted).toBe(1);
    expect(prepFinished).toBe(false);

    // Typing works immediately while slow MCP/catalog work is still pending.
    await view.press('hello while pending');
    expect(view.frame()).toContain('hello while pending');

    // Submitting awaits the pending workspace prep before starting the model turn.
    await view.press('\r');
    await Bun.sleep(30);
    await view.flush();
    expect(turns).toEqual([]);
    expect(prepFinished).toBe(false);

    finishPrep();
    const replyDeadline = performance.now() + 2000;
    while (!view.frame().includes('Reply after slow prep') && performance.now() < replyDeadline) {
      await Bun.sleep(5);
      await view.flush();
    }
    expect(turns).toEqual(['hello while pending']);
    expect(view.frame()).toContain('Reply after slow prep');
  } finally {
    finishPrep?.();
    await view.unmount();
  }
});
