import {expect, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {emptySettings} from '@cosmew/contracts';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {waitForCondition} from '../../apps/tui/src/testing/wait';

for (const failure of ['newer database', 'invalid settings'] as const) {
  test.skipIf(process.platform === 'win32')(
    `${failure} exits with status 1 within 3 seconds and leaves a clean PTY`,
    async () => {
      const state = mkdtempSync(join(tmpdir(), 'cosmew-tty-startup-'));
      const db = new Database(join(state, 'provider-auth.sqlite'));
      if (failure === 'newer database') {
        db.exec('PRAGMA user_version=17;');
      } else {
        db.exec('PRAGMA user_version=15; CREATE TABLE settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL)');
        db.query('INSERT INTO settings VALUES (1, ?)').run(
          JSON.stringify({...emptySettings(), unexpectedSetting: 'private fixture value'}),
        );
      }
      db.close();
      let output = '';
      const decoder = new TextDecoder();
      const terminal = new Bun.Terminal({
        cols: 120,
        rows: 24,
        data(_terminal, bytes) {
          output += decoder.decode(bytes, {stream: true});
        },
      });
      const child = Bun.spawn([process.execPath, resolve('apps/cli/src/index.ts'), '--dangerously-skip-permissions'], {
        terminal,
        timeout: 3_000,
        killSignal: 'SIGKILL',
        env: {...process.env, COSMEW_HOME: state, COSMEW_BACKEND_PROCESS: '1', TERM: 'xterm-256color', NO_COLOR: '1'},
      });
      try {
        expect(await child.exited).toBe(1);
        // The PTY can deliver the final diagnostic after the child's exit event.
        await waitForCondition(() => /Error code STORAGE\r?\n$/.test(output) || undefined, 1500);
        expect(output).toMatch(/\r?\nCosmew could not open state at /);
        expect(output).toContain(state);
        if (failure === 'newer database') {
          expect(output).toContain('user_version 17 exceeds the supported maximum of 16');
        } else {
          expect(output).toContain('Stored settings could not be validated at $.unexpectedSetting.');
          expect(output).not.toContain('private fixture value');
        }
        expect(output).toContain('Update Cosmew');
        expect(output).toMatch(/Error code STORAGE\r?\n$/);
        expect(output).not.toMatch(/\{\s*"code"|\$y|\d;\d+R|\b1R|\b4c|Gi=/);
        // Checking what went out catches a premature probe even with a silent emulator.
        expect(output).not.toMatch(/\x1b\[(?:6n|\??[\d;]*c|\?u|\?\d+\$p)|\x1b\]11;\?|\x1b_G|\x1b\[\?1049h/);
        for (const sequence of ['\x1b[?1000l', '\x1b[?1006l', '\x1b[?1004l', '\x1b[?2004l', '\x1b[0m', '\x1b[?25h']) {
          expect(output.indexOf(sequence)).toBeGreaterThanOrEqual(0);
          expect(output.indexOf(sequence)).toBeLessThan(output.indexOf('Cosmew could not open state at'));
        }
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await child.exited;
        terminal.close();
        rmSync(state, {recursive: true, force: true});
      }
    },
    5_000,
  );
}
