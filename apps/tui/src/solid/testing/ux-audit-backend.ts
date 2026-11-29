import {Readable, Writable} from 'node:stream';
import {
  CosmewIpcHost,
  RemoteCosmewClient,
  type BackendExitedEvent,
  type RemoteBackendMessage,
  type RemoteClientMessage,
} from '@cosmew/sdk';
import {render} from '@opentui/solid';
import {createTestRenderer} from '@opentui/core/testing';
import {TerminalScreen} from '../../../../../tests/fixtures/terminal-screen';
import {runSolidTui} from '../runtime';
import {auditFixture, auditTheme} from './ux-audit-fixture';

export async function captureBackendExit(width: number, rows: number) {
  const {client} = auditFixture();
  for (const step of ['theme', 'auth', 'security']) client.completeOnboardingStep(step);
  client.trustWorkspace();
  client.createSession();
  const backend = new Set<(message: RemoteClientMessage) => void>();
  const frontend = new Set<(message: RemoteBackendMessage) => void>();
  const exits = new Set<(event: BackendExitedEvent) => void>();
  const host = new CosmewIpcHost(client, {
    send: message => queueMicrotask(() => frontend.forEach(listener => listener(message))),
    onMessage(listener) {
      backend.add(listener);
      return () => backend.delete(listener);
    },
  });
  const exitCode = process.exitCode;
  try {
    const remote = await RemoteCosmewClient.connect({
      send: message => queueMicrotask(() => backend.forEach(listener => listener(message))),
      onMessage(listener) {
        frontend.add(listener);
        return () => frontend.delete(listener);
      },
      onExit(listener) {
        exits.add(listener);
        return () => exits.delete(listener);
      },
      close: () => frontend.clear(),
    });
    const view = await createTestRenderer({width, height: rows, consoleMode: 'disabled', exitSignals: []});
    const mounted = Promise.withResolvers<void>();
    const output = new TerminalScreen(width, rows);
    let diagnostic = '';
    const runtime = runSolidTui(
      {
        client: remote,
        themeEngine: await auditTheme(client),
        stdin: Object.assign(new Readable({read() {}}), {isTTY: true}),
        stdout: Object.assign(new Writable({write: (_chunk, _encoding, done) => done()}), {isTTY: true}),
        stderr: new Writable({
          write(chunk, _encoding, done) {
            diagnostic += chunk.toString();
            done();
          },
        }),
      },
      {
        renderer: view.renderer,
        mount: tree => {
          void render(tree, view.renderer).then(mounted.resolve, mounted.reject);
        },
      },
    );
    try {
      await Promise.race([
        mounted.promise,
        runtime.then(() => {
          throw new Error('Runtime exited before mounting');
        }),
      ]);
      await view.flush();
      if (!view.captureCharFrame().includes('Cosmew')) throw new Error('Shell did not paint before backend exit');
      for (const listener of exits) listener({exitCode: 23, signalCode: null, reason: 'audit fixture disconnected'});
      await runtime;
      if (process.exitCode !== 1 || !diagnostic.includes('backend process exited') || !view.renderer.isDestroyed)
        throw new Error('Expected the closed shell and its backend exit diagnostic');
      // Restored PTYs translate LF to CRLF before the terminal sees stderr.
      output.write(new TextEncoder().encode(diagnostic.replaceAll('\n', '\r\n')));
      return output.text();
    } finally {
      await view.dispose();
      await runtime.catch(() => {});
      await remote.shutdown(10);
    }
  } finally {
    // Bun ignores an assignment of undefined, leaving the test runner's exit code at 1.
    process.exitCode = exitCode ?? 0;
    await host.dispose();
  }
}
