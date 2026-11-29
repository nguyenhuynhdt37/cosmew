import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {TerminalScreen} from '../fixtures/terminal-screen';

test('line CLI recognizes /tasks and /bashes without treating them as model prompts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-task-cli-'));
  try {
    const child = Bun.spawn(
      [process.execPath, '--config=/dev/null', '--no-env-file', resolve('apps/cli/src/index.ts'), 'chat'],
      {
        cwd: root,
        env: {...process.env, COSMEW_HOME: join(root, 'state')},
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    let out = '';
    const decoder = new TextDecoder();
    const screen = new TerminalScreen(120, 30);
    const reading = (async () => {
      for await (const chunk of child.stdout) {
        const text = decoder.decode(chunk, {stream: true});
        out += text;
        // This non-TTY CLI emits LF-only lines; give the grid their display line endings.
        screen.write(Buffer.from(text.replace(/\n/g, '\r\n')));
      }
    })();
    const errors = new Response(child.stderr).text();
    const end = Date.now() + 2000;
    while (!screen.text().includes('Ctrl-C cancels and exits.') && child.exitCode === null && Date.now() < end)
      await Bun.sleep(10);
    const startupFrame = screen.text();
    child.stdin.write('/tasks\n/bashes\n/exit\n');
    child.stdin.end();
    const [error, code] = await Promise.all([errors, child.exited, reading]);
    expect(startupFrame).toContain('Ctrl-C cancels and exits.');
    expect(code).toBe(0);
    expect(out).toContain('/tasks is an interactive panel');
    expect(out.match(/\/tasks is an interactive panel/g)).toHaveLength(2);
    expect(error).not.toContain('INVALID_INPUT');
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
