/** @jsxImportSource @opentui/solid */
import {createCliRenderer, type CliRenderer} from '@opentui/core';
import {render} from '@opentui/solid';
import {createTestRenderer} from '@opentui/core/testing';
import {callClient, isRemoteClient} from '../client-call';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {createExternalEditor} from './editor';
import type {FutrynTuiOptions} from '../types';
import {ThemeEngine} from '../theme/theme';
import {queryTerminalBackground} from '../theme/terminal-background';
import {keybindingsPath, keybindingsLogPath, watchKeybindings} from '../ink/hooks/keymap/user-config';
import {keymapStore} from '../ink/hooks/keymap/store';
import {SolidApp} from './app';
import {Box, TextLine} from './ui';
import {notifySelectionCopied} from './selection-copy';
import {copyToClipboard} from '../clipboard';
import type {Selection} from '@opentui/core';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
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
  await callClient(options.client, 'setToolsEnabled', false);
  await callClient(options.client, 'setUserInputAvailable', false);
  let renderer: CliRenderer | undefined;
  let stopKeybindings = () => {};
  let finishing: Promise<void> | undefined;
  let shellShutdown: (() => Promise<void>) | undefined;
  let stopBackend = () => {};
  let stopSelection = () => {};
  let backendFailure: string | undefined;
  const shutdown = () => {
    finishing ??= Promise.resolve().then(async () => {
      await shellShutdown?.();
      await Promise.allSettled([
        callClient(options.client, 'setUserInputAvailable', false),
        callClient(options.client, 'setToolsEnabled', false),
      ]);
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
  const editDraft = createExternalEditor({suspend});
  const suspendProcess = async () => {
    if (process.platform === 'win32') return;
    await new Promise<void>(resolve => {
      process.once('SIGCONT', resolve);
      process.kill(process.pid, 'SIGTSTP');
    });
  };
  const tree = () => (
    <SolidApp
      client={options.client}
      themeEngine={engine}
      initialCommand={options.initialCommand}
      slots={
        options.slots ??
        (!interactive
          ? {
              status: (
                <Box flexDirection="column">
                  <TextLine>Cosmew · Solid + OpenTUI</TextLine>
                  <TextLine>Non-TTY preview · workspace access and interactive input are disabled.</TextLine>
                  {options.client.permissionMode() === 'bypassPermissions' ? (
                    <TextLine>{BYPASS_PERMISSIONS_WARNING}</TextLine>
                  ) : null}
                  {options.initialCommand ? (
                    <TextLine>Initial command skipped: the interactive command requires a TTY.</TextLine>
                  ) : null}
                </Box>
              ),
            }
          : undefined)
      }
      onExit={stop}
      writeTranscript={text => {
        stdout.write(text);
      }}
      onEditPlan={text => editDraft(text, true)}
      suspend={suspend}
      registerShutdown={shutdown => {
        shellShutdown = shutdown;
      }}
      onSuspend={suspendProcess}
    />
  );
  try {
    if (isRemoteClient(options.client)) {
      const remote = options.client as RemoteCosmewClient;
      stopBackend = remote.onBackendExited(() => {
        backendFailure = 'Cosmew backend process exited unexpectedly. Restart Cosmew to resume your session.';
        process.exitCode = 1;
        stop();
      });
    }
    await engine.initialize();
    if (backendFailure) return;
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
    if (finishing) {
      renderer.destroy();
      await renderer.closed;
      return;
    }
    const owner = renderer;
    const selected = (selection: Selection) => {
      const text = selection.getSelectedText();
      if (!text) return;
      void copyToClipboard(text, {terminal: sequence => stdout.write(sequence)}).then(copied => {
        if (copied && !finishing) notifySelectionCopied(owner, text);
      });
    };
    owner.on('selection', selected);
    stopSelection = () => owner.off('selection', selected);
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    await render(tree, renderer);
    await renderer.closed;
  } finally {
    stopSelection();
    stopBackend();
    stopKeybindings();
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    await shutdown();
    if (backendFailure) (options.stderr ?? process.stderr).write(`${backendFailure}\n`);
    if (interactive && !backendFailure) {
      const sessionId = options.client.activeSession()?.id;
      if (sessionId) {
        const line = `Resume this session with: cosmew --resume ${sessionId}`;
        stdout.write((engine.colorCapability === 'none' ? line : `\x1b[2m${line}\x1b[22m`) + '\n');
      }
    }
  }
}
