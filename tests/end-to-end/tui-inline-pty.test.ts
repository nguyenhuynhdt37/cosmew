import {expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import type {FutrynClient} from '@cosmew/sdk';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {fixtureServer, memoryVault} from '../fixtures';
import {TerminalScreen} from '../fixtures/terminal-screen';

const completedOnboarding = ['theme', 'auth', 'security'];

function finishFixtureOnboarding(client: FutrynClient) {
  for (const step of completedOnboarding) client.completeOnboardingStep(step);
}

function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '');
}

function initDisposableGitRepo(dir: string) {
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(
      [
        'git',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'user.name=PTY Inline Fixture',
        '-c',
        'user.email=inline-pty@example.invalid',
        ...args,
      ],
      {
        cwd: dir,
        env: {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'},
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    expect(result.exitCode, result.stderr.toString()).toBe(0);
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, '.git/info/exclude'), 'state/\n');
  writeFileSync(join(dir, 'sample.ts'), 'export const mode = "old";\n');
  git('add', 'sample.ts');
  git('commit', '-qm', 'inline baseline');
  writeFileSync(join(dir, 'sample.ts'), 'export const mode = "inline";\n');
}

test.skipIf(process.platform === 'win32')(
  'Inline mode PTY at 120x36: split-footer scrollback without alt-screen or mouse capture, turn commit, Studio/Ctrl+O round-trip, /fullscreen <-> Alt+V, and clean exit',
  async () => {
    const server = fixtureServer();
    server.set({
      script: () => ({text: 'INLINE_REPLY_SENTINEL: native scrollback committed cleanly.'}),
    });
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-inline-pty-')));
    const runtimeDir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-inline-rt-')));
    const stateDir = join(dir, 'state');
    const app = startup(stateDir, {vault: memoryVault()});
    let terminal: Bun.Terminal | undefined;
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      initDisposableGitRepo(dir);
      app.registry.add(server.provider('chat', {id: 'inline-pty', auth: 'none'}));
      await app.accounts.add('inline-pty', 'Inline fixture', {kind: 'none'});
      const client = app.createFutrynClient(dir);
      finishFixtureOnboarding(client);
      await client.discoverModels();
      client.selectModel('fixture-model');
      client.trustWorkspace();
      client.updateAppearance({animations: {...client.getAppearance().animations, enabled: false}});

      let output = '';
      const screen = new TerminalScreen(120, 36);
      terminal = new Bun.Terminal({
        cols: 120,
        rows: 36,
        data(_t, bytes) {
          screen.write(bytes);
          output += Buffer.from(bytes).toString('utf8');
        },
      });
      child = Bun.spawn([process.execPath, resolve('apps/cli/src/index.ts'), 'tui', '--inline'], {
        cwd: dir,
        terminal,
        env: {
          PATH: process.env.PATH,
          HOME: runtimeDir,
          TMPDIR: runtimeDir,
          BUN_INSTALL_CACHE_DIR: join(runtimeDir, 'bun-cache'),
          XDG_CACHE_HOME: join(runtimeDir, 'cache'),
          COSMEW_HOME: stateDir,
          COSMEW_COMMAND_BACKEND: 'none',
          TERM: 'xterm-256color',
          LANG: 'en_US.UTF-8',
          NO_COLOR: '1',
        },
      });

      const waitRaw = async (needle: string, fromOffset = 0, timeoutMs = 12000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && child!.exitCode === null) {
          if (stripAnsi(output.slice(fromOffset)).includes(needle)) return;
          await Bun.sleep(15);
        }
        expect(
          stripAnsi(output.slice(fromOffset)).includes(needle),
          `waiting for ${JSON.stringify(needle)}; tail: ${JSON.stringify(stripAnsi(output.slice(-3000)))}`,
        ).toBe(true);
        expect(child!.exitCode).toBeNull();
      };
      const waitScreen = async (needle: string, timeoutMs = 12000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && child!.exitCode === null) {
          if (screen.text().includes(needle)) return;
          await Bun.sleep(15);
        }
        expect(
          screen.text().includes(needle),
          `waiting for screen ${JSON.stringify(needle)}; screen:\n${screen.text()}`,
        ).toBe(true);
        expect(child!.exitCode).toBeNull();
      };
      const send = async (text: string, pauseMs = 120) => {
        const offset = output.length;
        terminal!.write(text);
        await Bun.sleep(pauseMs);
        return offset;
      };

      // 1) Startup in Inline mode: native scrollback Welcome + live split-footer, zero alt-screen, zero mouse capture.
      await waitScreen('manual mode on');
      await waitRaw('Inline (scrollback)');
      expect(output).not.toContain('\x1b[?1049h');
      expect(output).not.toContain('\x1b[?1000h');
      expect(stripAnsi(output)).toContain('QUICK START');
      expect(stripAnsi(output)).toContain('/view');

      // 2) Send a prompt and verify reply commits to native scrollback without entering alt-screen or enabling mouse.
      const turnStart = await send('Explain native inline scrollback');
      await send('\r', 200);
      await waitRaw('INLINE_REPLY_SENTINEL: native scrollback committed cleanly.', turnStart);
      await waitScreen('manual mode on');
      expect(output).not.toContain('\x1b[?1049h');
      expect(output).not.toContain('\x1b[?1000h');

      // 3) Opening /diff in Inline mode temporarily enters Full-Screen Studio (alt-screen) and returns cleanly on Esc.
      const diffStart = await send('/diff');
      await send('\r', 200);
      await waitScreen('source: Uncommitted');
      expect(output.slice(diffStart)).toContain('\x1b[?1049h');
      await waitScreen('sample.ts');

      const diffClose = await send('\x1b', 200);
      await waitScreen('manual mode on');
      expect(output.slice(diffClose)).toContain('\x1b[?1049l');

      // 4) Ctrl+O detailed viewer round-trips through temporary alt-screen and back to split-footer.
      const detailStart = await send('\x0f', 200);
      await waitScreen('Showing detailed transcript');
      expect(output.slice(detailStart)).toContain('\x1b[?1049h');
      const detailClose = await send('\x1b', 200);
      await waitScreen('manual mode on');
      expect(output.slice(detailClose)).toContain('\x1b[?1049l');

      // 5) Runtime switch Inline -> Fullscreen via /fullscreen, then back via Alt+V, persisted in settings.json.
      const toFull = await send('/fullscreen');
      await send('\r', 200);
      await waitScreen('Fullscreen');
      expect(output.slice(toFull)).toContain('\x1b[?1049h');
      const afterFull = JSON.parse(readFileSync(join(stateDir, 'settings.json'), 'utf8')) as {
        displayMode?: string;
      };
      expect(afterFull.displayMode).toBe('fullscreen');

      const backInline = await send('\x1bv', 250);
      await waitScreen('inline');
      expect(output.slice(backInline)).toContain('\x1b[?1049l');
      const afterInline = JSON.parse(readFileSync(join(stateDir, 'settings.json'), 'utf8')) as {
        displayMode?: string;
      };
      expect(afterInline.displayMode).toBe('inline');

      // 6) Clean exit via double Ctrl+C prints the resume command and exits 0.
      await send('\x03', 150);
      await send('\x03', 150);
      const exitCode = await Promise.race([
        child.exited,
        Bun.sleep(6000).then(() => {
          child?.kill('SIGKILL');
          return -1;
        }),
      ]);
      expect(exitCode).toBe(0);
      expect(stripAnsi(output)).toContain('Resume this session with: cosmew --resume');
    } finally {
      try {
        if (child && child.exitCode === null) child.kill('SIGKILL');
      } catch {}
      try {
        terminal?.close();
      } catch {}
      server.server.stop(true);
      rmSync(dir, {recursive: true, force: true});
      rmSync(runtimeDir, {recursive: true, force: true});
    }
  },
  40000,
);

test.skipIf(process.platform === 'win32')(
  'Inline mode PTY at narrow 40x15 with NO_COLOR=1 stays bounded, avoids alt-screen/mouse, and exits cleanly',
  async () => {
    const server = fixtureServer();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-inline-narrow-')));
    const runtimeDir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-inline-narrow-rt-')));
    const stateDir = join(dir, 'state');
    const app = startup(stateDir, {vault: memoryVault()});
    let terminal: Bun.Terminal | undefined;
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      app.registry.add(server.provider('chat', {id: 'inline-narrow', auth: 'none'}));
      await app.accounts.add('inline-narrow', 'Inline narrow', {kind: 'none'});
      const client = app.createFutrynClient(dir);
      finishFixtureOnboarding(client);
      await client.discoverModels();
      client.selectModel('fixture-model');
      client.trustWorkspace();
      client.updateAppearance({animations: {...client.getAppearance().animations, enabled: false}});

      let output = '';
      const screen = new TerminalScreen(40, 15);
      terminal = new Bun.Terminal({
        cols: 40,
        rows: 15,
        data(_t, bytes) {
          screen.write(bytes);
          output += Buffer.from(bytes).toString('utf8');
        },
      });
      child = Bun.spawn([process.execPath, resolve('apps/cli/src/index.ts'), 'tui', '--view=inline'], {
        cwd: dir,
        terminal,
        env: {
          PATH: process.env.PATH,
          HOME: runtimeDir,
          TMPDIR: runtimeDir,
          BUN_INSTALL_CACHE_DIR: join(runtimeDir, 'bun-cache'),
          XDG_CACHE_HOME: join(runtimeDir, 'cache'),
          COSMEW_HOME: stateDir,
          COSMEW_COMMAND_BACKEND: 'none',
          TERM: 'xterm-256color',
          LANG: 'en_US.UTF-8',
          NO_COLOR: '1',
        },
      });

      const waitScreen = async (needle: string, timeoutMs = 10000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && child!.exitCode === null) {
          if (screen.text().includes(needle)) return;
          await Bun.sleep(15);
        }
        expect(screen.text().includes(needle), `screen:\n${screen.text()}`).toBe(true);
      };
      const waitRaw = async (needle: string, timeoutMs = 10000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && child!.exitCode === null) {
          if (stripAnsi(output).includes(needle)) return;
          await Bun.sleep(15);
        }
        expect(stripAnsi(output).includes(needle), `tail:\n${stripAnsi(output.slice(-2000))}`).toBe(true);
      };

      await waitScreen('manual mode');
      expect(output).not.toContain('\x1b[?1049h');
      expect(output).not.toContain('\x1b[?1000h');

      terminal.write('/view status');
      await Bun.sleep(120);
      terminal.write('\r');
      await waitRaw('Display mode: Inline');
      expect(output).not.toContain('\x1b[?1049h');

      terminal.write('\x03');
      await Bun.sleep(150);
      terminal.write('\x03');
      const exitCode = await Promise.race([
        child.exited,
        Bun.sleep(6000).then(() => {
          child?.kill('SIGKILL');
          return -1;
        }),
      ]);
      expect(exitCode).toBe(0);
    } finally {
      try {
        if (child && child.exitCode === null) child.kill('SIGKILL');
      } catch {}
      try {
        terminal?.close();
      } catch {}
      server.server.stop(true);
      rmSync(dir, {recursive: true, force: true});
      rmSync(runtimeDir, {recursive: true, force: true});
    }
  },
  30000,
);

test.skipIf(process.platform === 'win32')(
  'Inline mode PTY handles permission approval in-context without entering alt-screen and commits turn file-change summary',
  async () => {
    const server = fixtureServer();
    server.set({
      tools: true,
      script: view =>
        view.results.length === 0
          ? {calls: [{name: 'write', input: {path: 'inline-note.txt', content: 'hello inline\n'}}]}
          : {text: `INLINE_PERM_DONE:${view.results.length}`},
    });
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-inline-perm-')));
    const runtimeDir = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-inline-perm-rt-')));
    const stateDir = join(dir, 'state');
    const app = startup(stateDir, {vault: memoryVault()});
    let terminal: Bun.Terminal | undefined;
    let child: ReturnType<typeof Bun.spawn> | undefined;
    try {
      app.registry.add(server.provider('anthropic', {id: 'inline-perm', auth: 'none'}));
      await app.accounts.add('inline-perm', 'Inline perm', {kind: 'none'});
      const client = app.createFutrynClient(dir);
      finishFixtureOnboarding(client);
      await client.discoverModels();
      client.selectModel('fixture-model');
      client.trustWorkspace();
      client.updateAppearance({animations: {...client.getAppearance().animations, enabled: false}});

      let output = '';
      const screen = new TerminalScreen(100, 30);
      terminal = new Bun.Terminal({
        cols: 100,
        rows: 30,
        data(_t, bytes) {
          screen.write(bytes);
          output += Buffer.from(bytes).toString('utf8');
        },
      });
      child = Bun.spawn([process.execPath, resolve('apps/cli/src/index.ts'), 'tui', '--inline'], {
        cwd: dir,
        terminal,
        env: {
          PATH: process.env.PATH,
          HOME: runtimeDir,
          TMPDIR: runtimeDir,
          BUN_INSTALL_CACHE_DIR: join(runtimeDir, 'bun-cache'),
          XDG_CACHE_HOME: join(runtimeDir, 'cache'),
          COSMEW_HOME: stateDir,
          COSMEW_COMMAND_BACKEND: 'none',
          TERM: 'xterm-256color',
          LANG: 'en_US.UTF-8',
          NO_COLOR: '1',
        },
      });

      const waitScreen = async (needle: string, timeoutMs = 12000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && child!.exitCode === null) {
          if (screen.text().includes(needle)) return;
          await Bun.sleep(15);
        }
        expect(screen.text().includes(needle), `screen:\n${screen.text()}`).toBe(true);
      };
      const waitRaw = async (needle: string, timeoutMs = 12000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && child!.exitCode === null) {
          if (stripAnsi(output).includes(needle)) return;
          await Bun.sleep(15);
        }
        expect(stripAnsi(output).includes(needle), `tail:\n${stripAnsi(output.slice(-2500))}`).toBe(true);
      };

      await waitScreen('manual mode on');
      terminal.write('Create the verification note file');
      await Bun.sleep(120);
      terminal.write('\r');

      // Permission prompt renders in-context inside split-footer (no alt-screen!).
      await waitScreen('inline-note.txt');
      await waitScreen('Yes');
      expect(output).not.toContain('\x1b[?1049h');
      expect(output).not.toContain('\x1b[?1000h');

      // Approve once (first option highlighted -> Enter).
      terminal.write('\r');
      await waitRaw('INLINE_PERM_DONE:1');
      await waitScreen('? help');
      expect(stripAnsi(output)).toContain('Changed 1 file (+1 -0)');
      expect(readFileSync(join(dir, 'inline-note.txt'), 'utf8')).toBe('hello inline\n');
      expect(output).not.toContain('\x1b[?1049h');
      expect(output).not.toContain('\x1b[?1000h');

      terminal.write('\x03');
      await Bun.sleep(150);
      terminal.write('\x03');
      const exitCode = await Promise.race([
        child.exited,
        Bun.sleep(6000).then(() => {
          child?.kill('SIGKILL');
          return -1;
        }),
      ]);
      expect(exitCode).toBe(0);
    } finally {
      try {
        if (child && child.exitCode === null) child.kill('SIGKILL');
      } catch {}
      try {
        terminal?.close();
      } catch {}
      server.server.stop(true);
      rmSync(dir, {recursive: true, force: true});
      rmSync(runtimeDir, {recursive: true, force: true});
    }
  },
  35000,
);
