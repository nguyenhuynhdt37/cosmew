import {expect, spyOn, test} from 'bun:test';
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
    statusDefault: {activeSessionId: 'session', terminalRuntime: {limitations: ['initial']}},
    statusProject: {activeSessionId: 'session', terminalRuntime: {limitations: ['project']}},
    activeSession: {id: 'session', messages: [{role: 'assistant', content: 'History'}]},
    userPreferences: {verbose: false},
    context: {estimateTokens: 20, messages: 1},
    backgroundTasks: [],
    backgroundCurrentTask: undefined,
    subagents: [],
    plan: null,
    currentReactiveEvent: {kind: 'idle'},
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
