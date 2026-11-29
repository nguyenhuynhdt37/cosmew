/** @jsxImportSource @opentui/solid */
import {afterEach, expect, jest, test} from 'bun:test';
import {createEffect, createRoot, createSignal} from 'solid-js';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteBackendMessage, type RemoteClientMessage} from '@cosmew/sdk';
import {createClientFixture} from '../../core/testing/client-fixture';
import {renderSolid} from '../testing/render-solid';
import {createClientState, useClientState} from './client';
import {createKeybindings} from './keymap';

afterEach(() => jest.useRealTimers());

for (const kind of ['streaming', 'reasoning'] as const)
  test(`${kind} status publishes at most twenty times per second without sliding the deadline`, () => {
    const {client} = createClientFixture();
    createRoot(dispose => {
      const state = createClientState(client);
      const published: number[] = [];
      // Effects start after the root is initialized; read the memo synchronously instead.
      let previous = state.revision();
      jest.useFakeTimers();
      try {
        for (let millisecond = 1; millisecond <= 1000; millisecond++) {
          client.emitReactiveEvent(kind);
          jest.advanceTimersByTime(1);
          const current = state.revision();
          if (current !== previous) published.push(millisecond);
          previous = current;
        }
        expect(published).toEqual(Array.from({length: 20}, (_, at) => (at + 1) * 50));
        expect(state.revision().seq).toBe(client.currentReactiveEvent().seq);
        client.emitReactiveEvent('streaming');
        dispose();
        jest.advanceTimersByTime(100);
        expect(state.revision().seq).toBe(1000);
      } finally {
        dispose();
      }
    });
  });

test('semantic status transitions flush immediately and clear the pending streaming publication', () => {
  const {client} = createClientFixture();
  createRoot(dispose => {
    const state = createClientState(client);
    jest.useFakeTimers();
    try {
      client.emitReactiveEvent('streaming');
      jest.advanceTimersByTime(10);
      const done = client.emitReactiveEvent('done');
      expect(state.revision()).toBe(done);
      jest.advanceTimersByTime(100);
      expect(state.revision()).toBe(done);
      client.emitReactiveEvent('streaming');
      const changed = client.emitReactiveEvent('streaming', 'state-changed');
      expect(state.revision()).toBe(changed);
      jest.advanceTimersByTime(100);
      expect(state.revision()).toBe(changed);
    } finally {
      dispose();
    }
  });
});

test('native key handlers update their view while a streaming status batch is still pending', async () => {
  const {client} = createClientFixture();
  let keyUpdates = 0;
  let readRevision!: ReturnType<typeof useClientState>['revision'];
  function Probe() {
    const state = useClientState();
    readRevision = state.revision;
    const [keys, setKeys] = createSignal(0);
    createKeybindings({
      Chat: {
        'chat:submit': () => {
          setKeys(value => value + 1);
        },
      },
    });
    createEffect(() => (keyUpdates = keys()));
    return <text>keys={keys()}</text>;
  }
  const view = await renderSolid(() => <Probe />, {client});
  try {
    const initial = readRevision();
    client.emitReactiveEvent('streaming');
    await view.mockInput.pressKeys(['\r']);
    expect(keyUpdates).toBe(1);
    expect(readRevision()).toBe(initial);
    await view.flush();
    expect(view.frame()).toBe('keys=1');
  } finally {
    jest.useRealTimers();
    await view.unmount();
  }
});

test('remote reasoning deltas keep the UI cadence while semantic snapshots still publish immediately', async () => {
  const {client: backendClient} = createClientFixture();
  const backend = new Set<(message: RemoteClientMessage) => void>();
  const frontend = new Set<(message: RemoteBackendMessage) => void>();
  let snapshots = 0;
  const host = new CosmewIpcHost(backendClient, {
    send(message) {
      if (message.type === 'snapshot') snapshots++;
      queueMicrotask(() => frontend.forEach(listener => listener(message)));
    },
    onMessage(listener) {
      backend.add(listener);
      return () => backend.delete(listener);
    },
  });
  const remote = await RemoteCosmewClient.connect(
    {
      send(message) {
        queueMicrotask(() => backend.forEach(listener => listener(message)));
      },
      onMessage(listener) {
        frontend.add(listener);
        return () => frontend.delete(listener);
      },
      onExit: () => () => {},
      close: () => frontend.clear(),
    },
    {immutableSnapshotReads: true},
  );
  const {state, dispose} = createRoot(dispose => ({state: createClientState(remote), dispose}));
  let forwarded = 0;
  const stop = remote.onReactiveEvent(() => forwarded++);
  const drain = async () => {
    for (let tick = 0; tick < 4; tick++) await Promise.resolve();
  };
  try {
    jest.useFakeTimers();
    let previous = state.revision();
    let publications = 0;
    let firstReasoningStatus: ReturnType<typeof remote.status> | undefined;
    for (let millisecond = 1; millisecond <= 1000; millisecond++) {
      backendClient.emitReactiveEvent('reasoning', 'Provider thinking');
      await drain();
      firstReasoningStatus ??= remote.status();
      jest.advanceTimersByTime(1);
      if (state.revision() !== previous) publications++;
      previous = state.revision();
    }
    expect(publications).toBe(20);
    expect(forwarded).toBe(1000);
    expect(snapshots).toBe(0);
    expect(remote.status()).toBe(firstReasoningStatus!);
    expect(state.status().phase).toBe('reasoning');
    expect(state.projectStatus().phase).toBe('reasoning');
    backendClient.emitReactiveEvent('reasoning', 'Provider thinking');
    await drain();
    backendClient.emitReactiveEvent('reasoning', 'state-changed');
    await drain();
    expect(snapshots).toBe(1);
    expect(state.revision().detail).toBe('state-changed');
    expect(state.status().phase).toBe('reasoning');
    backendClient.emitReactiveEvent('done');
    await drain();
    expect(snapshots).toBe(2);
    expect(state.revision().kind).toBe('done');
    expect(state.status().phase).toBe('done');
    jest.advanceTimersByTime(100);
    expect(state.revision().kind).toBe('done');
  } finally {
    jest.useRealTimers();
    stop();
    dispose();
    await host.dispose();
    await remote.shutdown(10);
  }
});
