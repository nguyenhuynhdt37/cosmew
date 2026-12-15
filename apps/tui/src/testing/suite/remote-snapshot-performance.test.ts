import {expect, spyOn, test} from 'bun:test';
import {createComputed, createRoot} from 'solid-js';
import {createClientState} from '../../contexts/client';
import {
  RemoteCosmewClient,
  REMOTE_IPC_PROTOCOL_VERSION,
  encodeWireValue,
  type RemoteBackendMessage,
  type RemoteClientTransport,
} from '@cosmew/sdk';

async function connected(immutableSnapshotReads: boolean) {
  const listeners = new Set<(message: RemoteBackendMessage) => void>();
  const emit = (message: RemoteBackendMessage) => {
    for (const listener of listeners) listener(message);
  };
  const state = {
    statusDefault: {activeSessionId: 'session', phase: 'idle', terminalRuntime: {limitations: ['initial']}},
    statusProject: {activeSessionId: 'session', phase: 'idle', terminalRuntime: {limitations: ['project']}},
    activeSession: {id: 'session', messages: [{role: 'assistant', content: 'History'}]},
    userPreferences: {verbose: false},
    context: {estimateTokens: 20, messages: 1},
    backgroundTasks: [],
    backgroundCurrentTask: undefined,
    subagents: [],
    plan: null,
    currentReactiveEvent: {kind: 'idle', seq: 0, timestamp: 0},
  };
  const transport: RemoteClientTransport = {
    send(message) {
      if (message.type === 'hello')
        queueMicrotask(() =>
          emit({
            type: 'hello-ack',
            protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
            revision: 1,
            state: encodeWireValue(state),
          }),
        );
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onExit() {
      return () => {};
    },
    close() {
      listeners.clear();
    },
  };
  const client = await RemoteCosmewClient.connect(transport, {immutableSnapshotReads});
  return {client, emit, state, close: () => transport.close()};
}

test('UI immutable snapshot reads perform zero structuredClone calls across streaming frames', async () => {
  const remote = await connected(true);
  const clone = spyOn(globalThis, 'structuredClone');
  try {
    const status = remote.client.status();
    for (let frame = 0; frame < 200; frame++) {
      remote.client.status();
      remote.client.status(true);
      remote.client.activeSession();
      remote.client.userPreferences();
      remote.client.context();
      remote.client.backgroundTasks();
      remote.client.backgroundCurrentTask();
      remote.client.subagents();
      remote.client.plan();
    }
    expect(clone).not.toHaveBeenCalled();
    expect(remote.client.status()).toBe(status);
    expect(Object.isFrozen(status)).toBe(true);
    expect(Object.isFrozen(status.terminalRuntime.limitations)).toBe(true);
    expect(() => status.terminalRuntime.limitations.push('mutation')).toThrow();
    remote.emit({
      type: 'snapshot',
      revision: 2,
      state: encodeWireValue({
        ...remote.state,
        statusDefault: {...remote.state.statusDefault, terminalRuntime: {limitations: ['updated']}},
      }),
    });
    expect(remote.client.status()).not.toBe(status);
    expect(remote.client.status().terminalRuntime.limitations).toEqual(['updated']);
    expect(status.terminalRuntime.limitations).toEqual(['initial']);
    console.info('P2 immutable UI reads: 1801 getters / 200 frames, structuredClone calls', clone.mock.calls.length);
  } finally {
    clone.mockRestore();
    remote.close();
  }
});

test('snapshot signals ignore repeated revisions and publish only changed fields', async () => {
  const remote = await connected(true);
  const statusReads = spyOn(remote.client, 'status');
  const counts = {phase: 0, title: 0, project: 0, revision: 0};
  const {state, dispose} = createRoot(dispose => {
    const state = createClientState(remote.client);
    createComputed(() => {
      state.status().phase;
      counts.phase++;
    });
    createComputed(() => {
      state.status().activeSessionId;
      counts.title++;
    });
    createComputed(() => {
      state.projectStatus().activeSessionId;
      counts.project++;
    });
    createComputed(() => {
      state.revision();
      counts.revision++;
    });
    return {state, dispose};
  });
  const publish = (revision: number, snapshot = remote.state) =>
    remote.emit({type: 'snapshot', revision, state: encodeWireValue(snapshot)});
  try {
    statusReads.mockClear();
    const preferences = remote.client.userPreferences();
    for (let revision = 2; revision <= 101; revision++) {
      publish(revision);
      publish(revision, {...remote.state, statusProject: {...remote.state.statusProject, activeSessionId: 'stale'}});
    }
    publish(102, {...remote.state, statusDefault: {...remote.state.statusDefault, activeSessionId: 'new-session'}});
    console.info(
      `P5 snapshots / 201 deliveries: ${statusReads.mock.calls.length} status getter reads, ${counts.revision - 1} revision publications, field updates phase/title/project ${counts.phase - 1}/${counts.title - 1}/${counts.project - 1}`,
    );
    expect(statusReads.mock.calls).toEqual([[false]]);
    expect(counts).toEqual({phase: 1, title: 2, project: 1, revision: 2});
    expect(state.status().activeSessionId).toBe('new-session');
    expect(state.projectStatus().activeSessionId).toBe('session');
    expect(remote.client.userPreferences()).toBe(preferences);
  } finally {
    dispose();
    statusReads.mockRestore();
    remote.close();
  }
});

test('SDK default snapshot reads still return independent defensive copies', async () => {
  const remote = await connected(false);
  try {
    const first = remote.client.status();
    first.terminalRuntime.limitations.push('local');
    expect(remote.client.status().terminalRuntime.limitations).toEqual(['initial']);
    expect(remote.client.status()).not.toBe(first);
  } finally {
    remote.close();
  }
});
