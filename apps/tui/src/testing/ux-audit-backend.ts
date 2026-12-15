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
import {runSolidTui} from '../platform/solid-runtime';
import {auditFixture, auditTheme} from './ux-audit-fixture';

/** Render plain/escaped stderr output into a fixed-width terminal grid (restored-PTY semantics). */
function renderStderrScreen(text: string, columns: number, rows: number): string {
  const lines: (string | undefined)[][] = [];
  let row = 0;
  let col = 0;
  const down = () => {
    if (row >= rows - 1) {
      lines.shift();
      row = rows - 1;
    } else {
      row++;
    }
  };
  let offset = 0;
  while (offset < text.length) {
    const remaining = text.slice(offset);
    if (remaining.startsWith('\x1b[')) {
      const match = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(remaining);
      offset += match ? match[0].length : 2;
    } else if (remaining.startsWith('\x1b]')) {
      const end = /\x07|\x1b\\/.exec(remaining);
      offset += end ? end.index + end[0].length : remaining.length;
    } else if (/^\x1b[P_X^]/.test(remaining)) {
      const end = remaining.indexOf('\x1b\\', 2);
      offset += end < 0 ? remaining.length : end + 2;
    } else if (remaining[0] === '\x1b') {
      offset += Math.min(2, remaining.length);
    } else {
      const ch = String.fromCodePoint(remaining.codePointAt(0)!);
      offset += ch.length;
      if (ch === '\r') col = 0;
      else if (ch === '\n') down();
      else if (ch === '\b') col = Math.max(0, col - 1);
      else if (ch === '\t') col = Math.min(columns - 1, (col + 8) & ~7);
      else if (ch >= ' ' && (ch < '\x7f' || ch > '\x9f')) {
        const width = Bun.stringWidth(ch);
        if (!width) {
          const line = lines[row];
          let prev = col - 1;
          while (prev >= 0 && line?.[prev] === '') prev--;
          if (line && prev >= 0 && line[prev]) line[prev] += ch;
          continue;
        }
        if (width > columns) continue;
        if (col + width > columns) {
          col = 0;
          down();
        }
        const line = (lines[row] ??= []);
        line[col] = ch;
        for (let i = 1; i < width; i++) line[col + i] = '';
        col += width;
      }
    }
  }
  return Array.from({length: lines.length}, (_, i) =>
    Array.from({length: lines[i]?.length ?? 0}, (_, c) => lines[i]?.[c] ?? ' ')
      .join('')
      .trimEnd(),
  ).join('\n');
}

export async function captureBackendExit(width: number, rows: number, reason = '') {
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
      for (const listener of exits) listener({exitCode: 23, signalCode: null, reason});
      await runtime;
      if (process.exitCode !== 1 || !diagnostic.includes('backend process exited') || !view.renderer.isDestroyed)
        throw new Error('Expected the closed shell and its backend exit diagnostic');
      // Restored PTYs translate LF to CRLF before the terminal sees stderr.
      return renderStderrScreen(diagnostic.replaceAll('\n', '\r\n'), width, rows);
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
