import {CosmewError, ProviderBillingError} from '@cosmew/contracts';
import {
  COSMEW_CLIENT_SURFACE,
  CosmewIpcHost,
  LocalCosmewClient,
  McpManagementError,
  REMOTE_IPC_PROTOCOL_VERSION,
  RemoteBackendError,
  RemoteCosmewClient,
  UNSUPPORTED_REMOTE_METHODS,
  UnsupportedRemoteError,
  decodeWireValue,
  encodeWireValue,
  summarizeRemoteSurface,
  type CosmewClient,
  type RemoteBackendMessage,
  type RemoteClientMessage,
  type RemoteClientTransport,
} from '@cosmew/sdk';
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

function extractPublicCosmewClientMembers(): string[] {
  const src = readFileSync(resolve('packages/sdk/src/client.ts'), 'utf8');
  const lines = src.split('\n');
  const start = lines.findIndex(line => line.startsWith('export class LocalCosmewClient'));
  expect(start).toBeGreaterThan(-1);
  const members: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('}')) break;
    const match = line.match(
      /^  (?!private |protected |constructor\b|\/\*|\/\/|\*|})(?:public )?(?:readonly )?(?:async )?(?:get |set )?(?:\*\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:<|\(|=|:)/,
    );
    if (match) members.push(match[1]!);
  }
  return members;
}

describe('Remote SDK surface classification & wire protocol', () => {
  test('every public CosmewClient member is classified in COSMEW_CLIENT_SURFACE', () => {
    const publicMembers = extractPublicCosmewClientMembers();
    const classified = Object.keys(COSMEW_CLIENT_SURFACE);

    const missing = publicMembers.filter(name => !Object.hasOwn(COSMEW_CLIENT_SURFACE, name));
    const extra = classified.filter(name => !publicMembers.includes(name));

    expect(missing).toEqual([]);
    expect(extra).toEqual([]);

    // Also verify every classified method exists on both LocalCosmewClient.prototype and RemoteCosmewClient.prototype.
    for (const name of classified) {
      expect(typeof (LocalCosmewClient.prototype as unknown as Record<string, unknown>)[name]).toBe('function');
      expect(typeof (RemoteCosmewClient.prototype as unknown as Record<string, unknown>)[name]).toBe('function');
    }

    const counts = summarizeRemoteSurface();
    expect(
      counts.rpc +
        counts.stream +
        counts.snapshot +
        counts.subscription +
        counts['reverse-rpc'] +
        counts['unsupported-remote'],
    ).toBe(publicMembers.length);
  });

  test('every unsupported-remote member throws UnsupportedRemoteError naming an async alternative', async () => {
    const messageListeners = new Set<(message: RemoteBackendMessage) => void>();
    const transport: RemoteClientTransport = {
      send(message: RemoteClientMessage) {
        if (message.type === 'hello') {
          queueMicrotask(() => {
            for (const listener of messageListeners) {
              listener({
                type: 'hello-ack',
                protocolVersion: REMOTE_IPC_PROTOCOL_VERSION,
                revision: 1,
                state: encodeWireValue({}),
              });
            }
          });
        }
      },
      onMessage(listener) {
        messageListeners.add(listener);
        return () => messageListeners.delete(listener);
      },
      onExit() {
        return () => {};
      },
      close() {
        messageListeners.clear();
      },
    };

    const client = await RemoteCosmewClient.connect(transport);
    try {
      for (const method of UNSUPPORTED_REMOTE_METHODS) {
        const entry = COSMEW_CLIENT_SURFACE[method];
        expect(entry.asyncAlternative).toBeTruthy();
        let caught: unknown;
        try {
          (client as unknown as Record<string, (...args: unknown[]) => unknown>)[method]!();
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(UnsupportedRemoteError);
        expect(caught).toBeInstanceOf(CosmewError);
        const err = caught as UnsupportedRemoteError;
        expect(err.code).toBe('UNSUPPORTED');
        expect(err.remoteCode).toBe('UNSUPPORTED_REMOTE');
        expect(err.method).toBe(method);
        expect(err.message).toContain('UNSUPPORTED_REMOTE');
        expect(err.message).toContain(entry.asyncAlternative!);
      }
    } finally {
      transport.close();
    }
  });

  test('wire codec preserves Date, Map, Set, Uint8Array, BigInt, undefined, and error subclasses through JSON', () => {
    const customCosmew = new CosmewError('RATE_LIMIT', true, 4500);
    customCosmew.message = 'Custom rate limit message';
    const billing = new ProviderBillingError('Add credits on dashboard');
    const mcpErr = new McpManagementError('OAUTH_FAILED', 'Token expired');
    const unsupportedErr = new UnsupportedRemoteError('selectModel', "client.call('selectModel', ...args)");
    const backendErr = new RemoteBackendError('BACKEND_EXITED', 'Child crashed', 137, 'SIGKILL');

    const payload = {
      date: new Date('2026-11-29T01:02:03.456Z'),
      map: new Map<string, unknown>([
        ['k1', 42],
        ['k2', new Set(['a', 'b'])],
      ]),
      set: new Set([1, 2, 3]),
      bytes: new Uint8Array([0, 1, 2, 254, 255]),
      big: 9007199254740993n,
      tuple: [1, undefined, 'x'],
      errors: [
        customCosmew,
        billing,
        mcpErr,
        unsupportedErr,
        backendErr,
        new TypeError('bad type'),
        new CosmewError('OUTPUT_LIMIT'),
      ],
    };

    const jsonRoundTrip = JSON.parse(JSON.stringify(encodeWireValue(payload)));
    const decoded = decodeWireValue(jsonRoundTrip) as typeof payload;

    expect(decoded.date).toBeInstanceOf(Date);
    expect(decoded.date.toISOString()).toBe('2026-11-29T01:02:03.456Z');
    expect(decoded.map).toBeInstanceOf(Map);
    expect(decoded.map.get('k1')).toBe(42);
    expect(decoded.map.get('k2')).toEqual(new Set(['a', 'b']));
    expect(decoded.set).toEqual(new Set([1, 2, 3]));
    expect(decoded.bytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(decoded.bytes)).toEqual([0, 1, 2, 254, 255]);
    expect(decoded.big).toBe(9007199254740993n);
    expect(decoded.tuple).toEqual([1, undefined, 'x']);

    const [e0, e1, e2, e3, e4, e5, e6] = decoded.errors;
    expect(e0).toBeInstanceOf(CosmewError);
    expect((e0 as CosmewError).code).toBe('RATE_LIMIT');
    expect((e0 as CosmewError).retryable).toBe(true);
    expect((e0 as CosmewError).retryAfterMs).toBe(4500);
    expect(e0!.message).toBe('Custom rate limit message');

    expect(e1).toBeInstanceOf(ProviderBillingError);
    expect((e1 as ProviderBillingError).code).toBe('PROVIDER_BILLING');
    expect((e1 as ProviderBillingError).providerHint).toBe('Add credits on dashboard');

    expect(e2).toBeInstanceOf(McpManagementError);
    expect((e2 as McpManagementError).code).toBe('OAUTH_FAILED');

    expect(e3).toBeInstanceOf(UnsupportedRemoteError);
    expect((e3 as UnsupportedRemoteError).remoteCode).toBe('UNSUPPORTED_REMOTE');
    expect((e3 as UnsupportedRemoteError).method).toBe('selectModel');

    expect(e4).toBeInstanceOf(RemoteBackendError);
    expect((e4 as RemoteBackendError).remoteCode).toBe('BACKEND_EXITED');
    expect((e4 as RemoteBackendError).exitCode).toBe(137);
    expect((e4 as RemoteBackendError).signalCode).toBe('SIGKILL');

    expect(e5).toBeInstanceOf(Error);
    expect(e5!.name).toBe('TypeError');
    expect(e6).toBeInstanceOf(CosmewError);
    expect((e6 as CosmewError).code).toBe('OUTPUT_LIMIT');
    expect(e5!.message).toBe('bad type');
  });

  test('protocol version mismatch rejects RemoteCosmewClient.connect with PROTOCOL_MISMATCH', async () => {
    const messageListeners = new Set<(message: RemoteBackendMessage) => void>();
    const transport: RemoteClientTransport = {
      send(message: RemoteClientMessage) {
        if (message.type === 'hello') {
          queueMicrotask(() => {
            for (const listener of messageListeners) {
              listener({
                type: 'hello-error',
                protocolVersion: REMOTE_IPC_PROTOCOL_VERSION + 99,
                message: 'Version mismatch',
              });
            }
          });
        }
      },
      onMessage(listener) {
        messageListeners.add(listener);
        return () => messageListeners.delete(listener);
      },
      onExit() {
        return () => {};
      },
      close() {
        messageListeners.clear();
      },
    };

    let caught: unknown;
    try {
      await RemoteCosmewClient.connect(transport);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RemoteBackendError);
    expect((caught as RemoteBackendError).remoteCode).toBe('PROTOCOL_MISMATCH');
  });

  test('a failure while building the initial snapshot preserves the typed error and retry guidance', async () => {
    const error = new CosmewError('STORAGE', true, 250);
    error.message = 'State is temporarily locked.';
    const client = {
      onDesktopNotification: () => () => {},
      workspace() {
        throw error;
      },
    } as unknown as CosmewClient;
    const requests = new Set<(message: RemoteClientMessage) => void>();
    const replies = new Set<(message: RemoteBackendMessage) => void>();
    const host = new CosmewIpcHost(client, {
      send: message => replies.forEach(listener => listener(message)),
      onMessage(listener) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    });
    try {
      await expect(
        RemoteCosmewClient.connect(
          {
            send: message => requests.forEach(listener => listener(message)),
            onMessage(listener) {
              replies.add(listener);
              return () => replies.delete(listener);
            },
            onExit: () => () => {},
            close: () => replies.clear(),
          },
          {handshakeTimeoutMs: 250},
        ),
      ).rejects.toMatchObject({
        code: 'STORAGE',
        message: 'State is temporarily locked.',
        retryable: true,
        retryAfterMs: 250,
      });
    } finally {
      await host.dispose();
    }
  });
});
