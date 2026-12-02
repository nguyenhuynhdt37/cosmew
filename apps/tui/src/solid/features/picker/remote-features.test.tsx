/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  decodeWireValue,
  type RemoteClientMessage,
  type RemoteBackendMessage,
  type BackendExitedEvent,
} from '@cosmew/sdk';
import {dialogFixture, selection} from '../../../core/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {settle, waitForFrame} from '../../testing/wait';
import {SolidShell} from '../../shell';
import {callClient} from '../../hooks/client-call';
import {installRemotePrompts} from '../../hooks/remote-prompts';
import {PermissionsDialog} from '../permissions';
import {QuestionDialog} from '../question';
import {PlanApprovalDialog} from '../plan-approval';
import {SettingsDialog} from '../settings';
import {Composer} from '../composer';
import {useSubagents} from '../subagents';
import {TextLine} from '../../ui';
import {child} from '../../../core/features/picker/test-fixture';

async function connected(fixture = dialogFixture()) {
  const backend = new Set<(message: RemoteClientMessage) => void>();
  const frontend = new Set<(message: RemoteBackendMessage) => void>();
  const sent: RemoteClientMessage[] = [];
  const exits = new Set<(event: BackendExitedEvent) => void>();
  let shutdowns = 0;
  const host = new CosmewIpcHost(
    fixture.client,
    {
      send(message) {
        queueMicrotask(() => frontend.forEach(listener => listener(message)));
      },
      onMessage(listener) {
        backend.add(listener);
        return () => backend.delete(listener);
      },
    },
    {
      onShutdown: () => {
        shutdowns++;
      },
    },
  );
  const client = await RemoteCosmewClient.connect(
    {
      send(message) {
        sent.push(message);
        queueMicrotask(() => backend.forEach(listener => listener(message)));
      },
      onMessage(listener) {
        frontend.add(listener);
        return () => frontend.delete(listener);
      },
      onExit(listener) {
        exits.add(listener);
        return () => exits.delete(listener);
      },
      close() {
        frontend.clear();
      },
    },
    {immutableSnapshotReads: true},
  );
  return {
    client,
    sent,
    crash() {
      for (const listener of exits) listener({exitCode: 23, signalCode: null, reason: 'test crash'});
    },
    get shutdowns() {
      return shutdowns;
    },
    async close() {
      await host.dispose();
      await client.shutdown(10);
    },
  };
}

test('remote settings await backend preference mutation and redraw the pushed snapshot', async () => {
  const fixture = dialogFixture();
  const remote = await connected(fixture);
  const view = await renderSolid(() => <SettingsDialog />, {client: remote.client, width: 100, rows: 40});
  try {
    await view.press('\r');
    await settle();
    expect(fixture.client.userPreferences().autoCompact).toBe(false);
    expect(view.frame()).toMatch(/Auto-compact +OFF/);
    expect(
      remote.sent.filter(message => message.type === 'call' && message.method === 'updateUserPreferences'),
    ).toHaveLength(1);
  } finally {
    await view.unmount();
    await remote.close();
  }
});

test('remote permission bridge returns the chosen scope once and waits for acknowledgement', async () => {
  const fixture = dialogFixture();
  const resolve = spyOn(fixture.client, 'resolvePermission');
  const remote = await connected(fixture);
  const dispose = installRemotePrompts(remote.client);
  fixture.client.enqueuePermissionRequest({
    capability: 'fs.read',
    action: 'read',
    target: 'src/a.ts',
    reason: 'Inspect',
  });
  await settle();
  const view = await renderSolid(() => <PermissionsDialog />, {client: remote.client, width: 100, rows: 40});
  try {
    expect(view.frame()).toContain('src/a.ts');
    await view.press('2');
    await settle();
    expect(fixture.client.listPermissions()[0]?.status).toBe('approved_session');
    expect(remote.client.listPendingPermissions()).toHaveLength(0);
    expect(resolve).toHaveBeenCalledTimes(1);
    const answers = remote.sent.filter(message => message.type === 'reverse-result');
    expect(answers).toHaveLength(1);
    expect(answers[0]?.type === 'reverse-result' && decodeWireValue(answers[0].value)).toBe('session');
    expect(remote.sent.some(message => message.type === 'call' && message.method === 'resolvePermission')).toBe(false);
  } finally {
    await view.unmount();
    dispose();
    resolve.mockRestore();
    await remote.close();
  }
});

test('remote question bridge returns exact answers and dismissal without duplicate decisions', async () => {
  for (const cancel of [false, true]) {
    const fixture = dialogFixture();
    fixture.client.setUserInputAvailable(true);
    const resolve = spyOn(fixture.client, 'answerQuestion');
    const dismiss = spyOn(fixture.client, 'dismissQuestion');
    const remote = await connected(fixture);
    const dispose = installRemotePrompts(remote.client);
    await settle();
    const outcome = fixture.client.askUser([
      {id: 'mode', header: 'Mode', question: 'Choose mode', options: [{label: 'Fast', description: 'Quick'}]},
    ]);
    await settle();
    const view = await renderSolid(() => <QuestionDialog />, {client: remote.client, width: 100, rows: 40});
    try {
      await view.press(cancel ? '\x1b' : '\r');
      await settle();
      expect(await outcome).toEqual(
        cancel ? {kind: 'dismissed'} : {kind: 'answered', answers: {mode: {answers: ['Fast']}}},
      );
      expect(resolve).toHaveBeenCalledTimes(cancel ? 0 : 1);
      expect(dismiss).toHaveBeenCalledTimes(cancel ? 1 : 0);
      expect(remote.client.listPendingQuestions()).toHaveLength(0);
    } finally {
      await view.unmount();
      dispose();
      resolve.mockRestore();
      dismiss.mockRestore();
      await remote.close();
    }
  }
});

test('remote plan bridge sends feedback and manual approval through the selected reverse response', async () => {
  for (const feedback of [false, true]) {
    const fixture = dialogFixture({startSession: () => ({id: 'owner', selection, messages: []})});
    fixture.client.createSession();
    fixture.client.setPermissionMode('plan');
    fixture.client.setUserInputAvailable(true);
    const resolve = spyOn(fixture.client, 'resolvePlanApproval');
    const remote = await connected(fixture);
    const dispose = installRemotePrompts(remote.client);
    await settle();
    const abort = new AbortController();
    const outcome = fixture.client.proposePlan('# Implement a change', abort.signal);
    await settle();
    const view = await renderSolid(() => <PlanApprovalDialog onCancel={() => abort.abort()} />, {
      client: remote.client,
      width: 100,
      rows: 40,
    });
    try {
      await view.press('\x1b[B');
      if (feedback) {
        await view.press('\x1b[B');
        await view.press('Add cancellation checks');
      }
      await view.press('\r');
      await settle();
      expect(await outcome).toEqual(
        feedback ? {kind: 'feedback', feedback: 'Add cancellation checks'} : {kind: 'approved', mode: 'manual'},
      );
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(remote.client.permissionMode()).toBe(feedback ? 'plan' : 'default');
      expect(remote.client.pendingPlanApproval()).toBeNull();
    } finally {
      await view.unmount();
      abort.abort();
      dispose();
      resolve.mockRestore();
      await remote.close();
    }
  }
});

test('remote prompt disposal denies pending permissions and does not leave a reverse callback waiting', async () => {
  const fixture = dialogFixture();
  const remote = await connected(fixture);
  const dispose = installRemotePrompts(remote.client);
  fixture.client.enqueuePermissionRequest({capability: 'fs.read', action: 'read', target: 'a.ts', reason: 'Inspect'});
  await settle();
  dispose();
  await settle();
  expect(fixture.client.listPermissions()[0]?.status).toBe('denied');
  expect(remote.sent.filter(message => message.type === 'reverse-error')).toHaveLength(1);
  await remote.close();
});

test('remote composer loads workspace completion and durable history through async queries', async () => {
  const fixture = dialogFixture({
    listWorkspaceFiles: () => ['src/remote-file.ts'],
    promptHistory: () => [
      {id: 'entry', sessionId: 'owner', content: 'A durable remote prompt', timestamp: '2026-11-29T00:00:00.000Z'},
    ],
  });
  fixture.client.setToolsEnabled(true);
  const remote = await connected(fixture);
  const view = await renderSolid(() => <Composer workspaceAccess width={100} onSubmit={() => {}} />, {
    client: remote.client,
    width: 100,
    rows: 40,
  });
  try {
    await view.press('@remote');
    await settle();
    expect(view.frame()).toContain('src/remote-file.ts');
    await view.press('\x15');
    await view.press('\x12');
    await settle();
    expect(view.frame()).toContain('A durable remote prompt');
    expect(remote.sent.some(message => message.type === 'call' && message.method === 'listWorkspaceFiles')).toBe(true);
    expect(remote.sent.some(message => message.type === 'call' && message.method === 'promptHistory')).toBe(true);
  } finally {
    await view.unmount();
    await remote.close();
  }
});

test('remote question remains pending across unrelated snapshots and its answer draft survives', async () => {
  const fixture = dialogFixture();
  fixture.client.setUserInputAvailable(true);
  const remote = await connected(fixture);
  const dispose = installRemotePrompts(remote.client);
  await settle();
  const outcome = fixture.client.askUser([
    {id: 'mode', header: 'Mode', question: 'Choose mode', options: [{label: 'Fast', description: 'Quick'}]},
  ]);
  await settle();
  const view = await renderSolid(() => <QuestionDialog />, {client: remote.client, width: 100, rows: 40});
  try {
    await view.press('\x1b[B');
    await view.press('Typed answer');
    fixture.client.setReasoningEffort('high');
    await settle();
    expect(remote.client.listPendingQuestions()).toHaveLength(1);
    expect(view.frame()).toContain('Typed answer');
    await view.press('\r');
    await settle();
    expect(await outcome).toEqual({kind: 'answered', answers: {mode: {answers: ['Typed answer']}}});
  } finally {
    await view.unmount();
    dispose();
    await remote.close();
  }
});

test('remote subagent observers read the snapshot following the event', async () => {
  let children = [child];
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    subagents: () => children,
  });
  fixture.client.createSession();
  const remote = await connected(fixture);
  function Agents() {
    const state = useSubagents();
    return <TextLine>{state.agents.map(item => item.description).join(', ')}</TextLine>;
  }
  const view = await renderSolid(() => <Agents />, {client: remote.client, width: 100, rows: 40});
  try {
    expect(view.frame()).toContain('Inspect rendering');
    children = [{...child, description: 'Updated after snapshot'}];
    fixture.client.emitReactiveEvent('idle');
    await settle();
    expect(view.frame()).toContain('Updated after snapshot');
    expect(view.frame()).not.toContain('Inspect rendering');
  } finally {
    await view.unmount();
    await remote.close();
  }
});

test('backend cancellation releases the pending reverse plan callback without approving', async () => {
  const fixture = dialogFixture({startSession: () => ({id: 'owner', selection, messages: []})});
  fixture.client.createSession();
  fixture.client.setPermissionMode('plan');
  fixture.client.setUserInputAvailable(true);
  const remote = await connected(fixture);
  const dispose = installRemotePrompts(remote.client);
  await settle();
  const abort = new AbortController();
  const outcome = fixture.client.proposePlan('# Pending plan', abort.signal).catch(error => error.code);
  await settle();
  try {
    abort.abort();
    await settle(300);
    expect(await outcome).toBe('CANCELLED');
    expect(remote.client.pendingPlanApproval()).toBeNull();
    expect(remote.client.permissionMode()).toBe('plan');
    expect(remote.sent.filter(message => message.type === 'reverse-error')).toHaveLength(1);
  } finally {
    dispose();
    await remote.close();
  }
});

test('disposing a remote prompt bridge during acknowledgement rejects the wait without duplicating its answer', async () => {
  const fixture = dialogFixture();
  const remote = await connected(fixture);
  const dispose = installRemotePrompts(remote.client);
  fixture.client.enqueuePermissionRequest({capability: 'fs.read', action: 'read', target: 'a.ts', reason: 'Inspect'});
  await settle();
  const request = remote.client.listPendingPermissions()[0]!;
  const response = callClient(remote.client, 'resolvePermission', request.approvalId, request.scopeHash, 'once').catch(
    error => error.code,
  );
  dispose();
  expect(await response).toBe('CANCELLED');
  await settle();
  expect(fixture.client.listPermissions()[0]?.status).toBe('approved_once');
  expect(remote.sent.filter(message => message.type === 'reverse-result')).toHaveLength(1);
  expect(remote.sent.some(message => message.type === 'call' && message.method === 'resolvePermission')).toBe(false);
  await remote.close();
});

test('remote Solid shell trusts through RPC, answers a live question, steers the turn and shuts down cleanly', async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  const steering: string[] = [];
  let answer: unknown;
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    validateAccount: async () => ({models: 1, validation: 'Ready'}),
    steerTurn: (_id, content) => {
      steering.push(content);
      return {accepted: true, turnId: 'remote-turn', steerId: 'remote-steer'};
    },
    async *sendTurn(_id, _content, signal) {
      yield {type: 'textDelta', text: 'REMOTE_BEGIN'};
      answer = await fixture.client.askUser(
        [
          {
            id: 'choice',
            header: 'Choice',
            question: 'REMOTE_QUESTION',
            options: [{label: 'Continue', description: 'Proceed'}],
          },
        ],
        signal,
      );
      yield {type: 'textDelta', text: ' REMOTE_ANSWERED'};
      await blocked;
      yield {type: 'textDelta', text: ' REMOTE_COMPLETE'};
    },
  });
  const remote = await connected(fixture);
  let shutdown!: () => Promise<void>;
  const view = await renderSolid(
    () => (
      <SolidShell
        client={remote.client}
        registerShutdown={value => {
          shutdown = value;
        }}
      />
    ),
    {client: remote.client, width: 100, rows: 30},
  );
  const waiting = (text: string) => waitForFrame({lastFrame: view.frame}, frame => frame.includes(text));
  try {
    await waiting('Accessing workspace:');
    await view.press('\x1b[A');
    await view.press('\r');
    await waiting('manual mode on');
    expect(fixture.client.workspaceTrusted()).toBe(true);
    expect(remote.sent.some(message => message.type === 'call' && message.method === 'trustWorkspace')).toBe(true);
    await view.press('remote task');
    await view.press('\r');
    await waiting('REMOTE_QUESTION');
    expect(remote.client.listPendingQuestions()).toHaveLength(1);
    await view.press('\r');
    await waiting('REMOTE_ANSWERED');
    expect(answer).toEqual({kind: 'answered', answers: {choice: {answers: ['Continue']}}});
    await view.press('Change remote direction');
    await view.press('\r');
    await settle();
    expect(steering).toEqual(['Change remote direction']);
    expect(remote.sent.some(message => message.type === 'call' && message.method === 'submitWhileBusy')).toBe(true);
    release();
    await waiting('REMOTE_COMPLETE');
    await shutdown();
    await remote.client.shutdown();
    expect(remote.shutdowns).toBe(1);
    expect(remote.sent.filter(message => message.type === 'reverse-result')).toHaveLength(1);
  } finally {
    release();
    await view.unmount();
    await remote.close();
  }
});

test('remote backend crash rejects an active shell turn and reports the exit callback', async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  const fixture = dialogFixture({
    startSession: () => ({id: 'owner', selection, messages: []}),
    validateAccount: async () => ({models: 1, validation: 'Ready'}),
    async *sendTurn() {
      yield {type: 'textDelta', text: 'BEFORE_REMOTE_CRASH'};
      await blocked;
    },
  });
  fixture.client.trustWorkspace();
  const remote = await connected(fixture);
  const exited: BackendExitedEvent[] = [];
  remote.client.onBackendExited(event => exited.push(event));
  let shutdown!: () => Promise<void>;
  const view = await renderSolid(
    () => (
      <SolidShell
        client={remote.client}
        registerShutdown={value => {
          shutdown = value;
        }}
      />
    ),
    {client: remote.client, width: 100, rows: 30},
  );
  try {
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('manual mode on'));
    await view.press('start crash fixture');
    await view.press('\r');
    await waitForFrame({lastFrame: view.frame}, frame => frame.includes('BEFORE_REMOTE_CRASH'));
    remote.crash();
    await settle();
    expect(exited).toEqual([{exitCode: 23, signalCode: null, reason: 'test crash'}]);
    await expect(remote.client.call('setMode', 'chat')).rejects.toMatchObject({remoteCode: 'BACKEND_EXITED'});
    await shutdown();
    expect(view.frame()).toContain('BEFORE_REMOTE_CRASH');
  } finally {
    release();
    await view.unmount();
    await remote.close();
  }
});

test('verification mode apply and save redraw the panel and footer from the IPC snapshot', async () => {
  const fixture = dialogFixture();
  fixture.client.trustWorkspace();
  const remote = await connected(fixture);
  const view = await renderSolid(() => <SolidShell client={remote.client} />, {
    client: remote.client,
    width: 80,
    rows: 30,
  });
  const wait = (text: string) => waitForFrame({lastFrame: view.frame}, frame => frame.includes(text));
  try {
    await wait('manual mode');
    expect(view.frame()).not.toContain('verify:');
    await view.press('/verify strict');
    await view.press('\r');
    const frame = await wait('Session override · Strict');
    expect(frame).toContain('No verdict yet');
    expect(frame).toContain('↑↓ move · Enter apply/expand · d save default · Esc close');
    expect(fixture.client.verification()).toMatchObject({mode: 'strict', settingsMode: 'off'});
    await view.press('\x1b[A');
    await view.press('\r');
    await wait('Session override · Adaptive');
    expect(fixture.client.verification()).toMatchObject({mode: 'adaptive', settingsMode: 'off'});
    await view.press('\x1b[A');
    await view.press('d');
    await wait('Default · Light');
    expect(fixture.client.verification()).toMatchObject({mode: 'light', settingsMode: 'light'});
    await view.press('\x1b');
    await wait('verify: light');
    expect(
      remote.sent.flatMap(message =>
        message.type === 'call' && message.method === 'setVerificationMode'
          ? [message.args.map(value => decodeWireValue(value))]
          : [],
      ),
    ).toEqual([['strict'], ['adaptive', 'session'], ['light', 'user']]);
  } finally {
    await view.unmount();
    await remote.close();
  }
});

test('the verification panel shows corrective rounds and bounded diagnostic rows', async () => {
  const fixture = dialogFixture();
  fixture.client.trustWorkspace();
  const snapshot = spyOn(fixture.client, 'verification').mockReturnValue({
    mode: 'strict',
    settingsMode: 'off',
    verdict: {
      turnId: 'diagnostic-turn',
      mode: 'strict',
      status: 'fail',
      stopReason: 'budget',
      generation: 1,
      required: 1,
      passed: 0,
      criteria: [],
      evidence: [],
      budget: {
        limits: {},
        used: {steps: 4, toolCalls: 4, tokens: 1000, durationMs: 200, knownCostUSD: 0},
        corrections: 2,
      },
      correctionRounds: 2,
      diagnostic: {
        symptoms: ['HTTP returned 500', 'Second symptom', 'Third symptom', 'Fourth symptom', 'Fifth symptom'],
        reproSteps: [],
        evidenceSnippets: [],
        candidateModules: ['src/cart.ts', 'src/a.ts', 'src/b.ts', 'src/c.ts', 'src/hidden.ts'],
      },
      exploratory: {
        status: 'fail',
        scenariosPlanned: 1,
        scenariosRun: 1,
        summary: 'Checkout failed.',
        evidenceIds: [],
      },
    },
  });
  const remote = await connected(fixture);
  const view = await renderSolid(() => <SolidShell client={remote.client} />, {
    client: remote.client,
    width: 100,
    rows: 40,
  });
  try {
    await view.press('/verify');
    await view.press('\r');
    const frame = await waitForFrame({lastFrame: view.frame}, frame => frame.includes('Rounds: 2'));
    expect(frame).toContain('Observed evidence');
    expect(frame).toContain('HTTP returned 500');
    expect(frame).toContain('Candidate modules');
    expect(frame).toContain('src/cart.ts');
    expect(frame).toContain('Checkout failed.');
    expect(frame).not.toContain('Fifth symptom');
    expect(frame).not.toContain('src/hidden.ts');
  } finally {
    snapshot.mockRestore();
    await view.unmount();
    await remote.close();
  }
});
