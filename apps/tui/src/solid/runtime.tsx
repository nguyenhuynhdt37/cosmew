/** @jsxImportSource @opentui/solid */
import {createCliRenderer, type CliRenderer} from '@opentui/core';
import {render} from '@opentui/solid';
import {createTestRenderer} from '@opentui/core/testing';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {FutrynTuiOptions} from '../types';
import {ThemeEngine} from '../theme/theme';
import {queryTerminalBackground} from '../theme/terminal-background';
import {keybindingsPath, keybindingsLogPath, watchKeybindings} from '../ink/hooks/keymap/user-config';
import {keymapStore} from '../ink/hooks/keymap/store';
import {SolidApp} from './app';
import type {SolidAppSlots} from './shell';

export interface SolidRuntimeOptions extends FutrynTuiOptions {
  initialCommand?: string;
  stdin?: NodeJS.ReadableStream & {isTTY?: boolean};
  stdout?: NodeJS.WritableStream & {isTTY?: boolean; columns?: number};
  stderr?: NodeJS.WritableStream;
  slots?: SolidAppSlots;
}

/** The UI owns its terminal lifecycle; the CLI continues to own the SDK/backend. */
export async function runSolidTui(options: SolidRuntimeOptions): Promise<void> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const engine = options.themeEngine ?? new ThemeEngine({client: options.client, env: options.env});
  options.client.setToolsEnabled(false);
  options.client.setUserInputAvailable(false);
  let renderer: CliRenderer | undefined;
  let stopKeybindings = () => {};
  let finishing: Promise<void> | undefined;
  let editing = false;
  const shutdown = () => {
    finishing ??= Promise.resolve().then(async () => {
      options.client.setUserInputAvailable(false);
      options.client.setToolsEnabled(false);
      renderer?.destroy();
      await renderer?.closed;
    });
    return finishing;
  };
  const stop = () => {
    void shutdown();
  };
  const suspend = async (work: () => void | Promise<void>) => {
    if (!renderer || finishing) return;
    await renderer.suspend();
    try {
      await work();
    } finally {
      if (!finishing) await renderer.resume();
    }
  };
  const editDraft = async (draft: string): Promise<string | undefined> => {
    if (editing) return;
    editing = true;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'cosmew-edit-'));
      const file = join(directory, 'prompt.md');
      await writeFile(file, draft, {mode: 0o600});
      const [bin, ...args] = (
        process.env.VISUAL ||
        process.env.EDITOR ||
        (process.platform === 'win32' ? 'notepad.exe' : 'vi')
      )
        .trim()
        .split(/\s+/);
      let success = false;
      await suspend(async () => {
        success = await new Promise<boolean>(resolve => {
          const child = spawn(bin!, [...args, file], {stdio: 'inherit'});
          child.once('error', () => resolve(false));
          child.once('exit', code => resolve(code === 0));
        });
      });
      return success ? (await readFile(file, 'utf8')).replace(/\n$/, '') : undefined;
    } finally {
      editing = false;
      if (directory) await rm(directory, {recursive: true, force: true});
    }
  };
  const suspendProcess = async () => {
    if (process.platform === 'win32') return;
    await suspend(
      () =>
        new Promise<void>(resolve => {
          process.once('SIGCONT', resolve);
          process.kill(process.pid, 'SIGTSTP');
        }),
    );
  };
  const tree = () => (
    <SolidApp
      client={options.client}
      themeEngine={engine}
      initialCommand={options.initialCommand}
      slots={options.slots}
      onExit={stop}
      onEdit={editDraft}
      onSuspend={suspendProcess}
    />
  );
  try {
    await engine.initialize();
    if (!interactive) {
      const view = await createTestRenderer({
        width: options.cols ?? stdout.columns ?? 80,
        height: options.rows ?? 40,
        exitOnCtrlC: false,
        consoleMode: 'disabled',
      });
      renderer = view.renderer;
      await render(tree, renderer);
      await view.flush();
      stdout.write(
        view
          .captureCharFrame()
          .split('\n')
          .map(line => line.trimEnd())
          .join('\n')
          .trimEnd() + '\n',
      );
      return;
    }
    engine.applyTerminalBackground(await queryTerminalBackground({stdin, stdout}));
    stopKeybindings = watchKeybindings({path: keybindingsPath(), store: keymapStore, logPath: keybindingsLogPath()});
    renderer = await createCliRenderer({
      stdin: stdin as NodeJS.ReadStream,
      stdout: stdout as NodeJS.WriteStream,
      width: options.cols,
      height: options.rows,
      screenMode: 'alternate-screen',
      exitOnCtrlC: false,
      exitSignals: [],
      targetFps: 60,
      maxFps: 60,
      consoleMode: 'disabled',
      openConsoleOnError: false,
    });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    await render(tree, renderer);
    await renderer.closed;
  } finally {
    stopKeybindings();
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    await shutdown();
    if (interactive) {
      const sessionId = options.client.activeSession()?.id;
      if (sessionId) {
        const line = `Resume this session with: cosmew --resume ${sessionId}`;
        stdout.write((engine.colorCapability === 'none' ? line : `\x1b[2m${line}\x1b[22m`) + '\n');
      }
    }
  }
}
