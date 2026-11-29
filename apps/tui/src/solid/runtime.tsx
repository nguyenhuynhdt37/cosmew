/** @jsxImportSource @opentui/solid */
import {createCliRenderer, type CliRenderer} from '@opentui/core';
import {render, type JSX} from '@opentui/solid';
import {createTestRenderer} from '@opentui/core/testing';
import {frameOutputStream, observeViewportShifts, routeExternalOutput} from './output/frame-output';
import {callClient, isRemoteClient} from '../client-call';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {createExternalEditor} from './editor';
import type {FutrynTuiOptions} from '../types';
import {ThemeEngine} from '../theme/theme';
import {queryTerminalBackground} from '../theme/terminal-background';
import {deferCookedMode, restoreTerminal, type TerminalInput} from '../input/terminal-exit';
import {keybindingsPath, keybindingsLogPath, watchKeybindings} from '../core/hooks/keymap/user-config';
import {keymapStore} from '../core/hooks/keymap/store';
import {Box} from './ui/primitives';
import {TextLine, wrapText} from './ui/text-line';
import {notifySelectionCopied} from './selection-copy';
import {copyToClipboard} from '../clipboard';
import type {Selection} from '@opentui/core';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
import type {SolidAppSlots} from './shell';

export interface SolidRuntimeOptions extends FutrynTuiOptions {
  initialCommand?: string;
  stdin?: TerminalInput;
  signal?: AbortSignal;
  stdout?: NodeJS.WritableStream & {isTTY?: boolean; columns?: number};
  stderr?: NodeJS.WritableStream;
  slots?: SolidAppSlots;
}

interface PreparedRuntime {
  renderer: CliRenderer;
  mount(tree: () => JSX.Element): void;
}

const RUNTIME_SHUTDOWN_TIMEOUT_MS = 300;
const RENDERER_CLOSE_TIMEOUT_MS = 250;

function settleWithin(work: Promise<unknown> | undefined, ms: number): Promise<void> {
  if (!work) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** The UI owns its terminal lifecycle; the CLI continues to own the SDK/backend. */
export async function runSolidTui(options: SolidRuntimeOptions, prepared?: PreparedRuntime): Promise<void> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const engine = options.themeEngine ?? new ThemeEngine({client: options.client, env: options.env});
  let renderer = prepared?.renderer;
  let stopping = Boolean(options.signal?.aborted);
  let releaseRawMode = () => {};
  let stopKeybindings = () => {};
  let finishing: Promise<void> | undefined;
  let shellShutdown: (() => Promise<void>) | undefined;
  let stopBackend = () => {};
  let stopSelection = () => {};
  let stopResize = () => {};
  let stopViewport = () => {};
  let restoreStdout = () => {};
  let output: ReturnType<typeof frameOutputStream> | undefined;
  let backendFailure: {exitCode: number | null; signalCode: string | null; sessionId?: string} | undefined;
  let resolveClosed!: () => void;
  const closedSignal = new Promise<void>(resolve => {
    resolveClosed = resolve;
  });
  const shutdown = () => {
    finishing ??= Promise.resolve().then(async () => {
      try {
        await settleWithin(shellShutdown?.(), RUNTIME_SHUTDOWN_TIMEOUT_MS);
      } finally {
        try {
          if (!shellShutdown || options.client.toolsEnabled()) {
            await settleWithin(
              Promise.allSettled([
                callClient(options.client, 'setUserInputAvailable', false),
                callClient(options.client, 'setToolsEnabled', false),
              ]),
              200,
            );
          }
        } finally {
          renderer?.destroy();
          await settleWithin(renderer?.closed, RENDERER_CLOSE_TIMEOUT_MS);
          resolveClosed();
        }
      }
    });
    return finishing;
  };
  const stop = () => {
    stopping = true;
    if (renderer) void shutdown().catch(() => {});
  };
  const suspend = async (work: () => void | Promise<void>) => {
    if (!renderer || stopping) return;
    await renderer.suspend();
    try {
      await work();
    } finally {
      if (!stopping) await renderer.resume();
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
  if (interactive) {
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    options.signal?.addEventListener('abort', stop, {once: true});
  }
  try {
    if (isRemoteClient(options.client)) {
      const remote = options.client as RemoteCosmewClient;
      stopBackend = remote.onBackendExited(({exitCode, signalCode}) => {
        if (stopping) return;
        backendFailure = {exitCode, signalCode, sessionId: remote.status().activeSessionId ?? undefined};
        process.exitCode = 1;
        stop();
      });
    }
    if (stopping) return;
    const {SolidApp} = await import('./app');
    await callClient(options.client, 'setToolsEnabled', false);
    await callClient(options.client, 'setUserInputAvailable', false);
    await engine.initialize();
    if (stopping) return;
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
    if (!renderer) engine.applyTerminalBackground(await queryTerminalBackground({stdin, stdout}));
    if (stopping) return;
    stopKeybindings = watchKeybindings({path: keybindingsPath(), store: keymapStore, logPath: keybindingsLogPath()});
    if (!renderer && !hostMultiplexer()) output = frameOutputStream(stdout as NodeJS.WriteStream);
    renderer ??= await createCliRenderer({
      stdin: stdin as NodeJS.ReadStream,
      stdout: output ?? (stdout as NodeJS.WriteStream),
      remote: output ? false : undefined,
      width: options.cols,
      height: options.rows,
      screenMode: 'alternate-screen',
      exitOnCtrlC: false,
      exitSignals: [],
      targetFps: 60,
      maxFps: 60,
      consoleMode: 'disabled',
      openConsoleOnError: false,
      onDestroy: () => {
        releaseRawMode = deferCookedMode(stdin);
      },
    });
    if (stopping) return;
    if (output) {
      restoreStdout = routeExternalOutput(stdout as NodeJS.WriteStream, output);
      stopViewport = observeViewportShifts(renderer, output.viewportShifted);
    }
    const owner = renderer;
    if (output) stopResize = watchOutputResize(owner, stdout);
    const selected = (selection: Selection) => {
      const text = selection.getSelectedText();
      if (!text) return;
      void copyToClipboard(text, {terminal: sequence => stdout.write(sequence)}).then(copied => {
        if (copied && !finishing) notifySelectionCopied(owner, text);
      });
    };
    owner.on('selection', selected);
    stopSelection = () => owner.off('selection', selected);
    if (prepared) prepared.mount(tree);
    else await render(tree, renderer);
    await Promise.race([renderer.closed, closedSignal]);
  } catch (error) {
    if (!backendFailure) throw error;
  } finally {
    stopSelection();
    stopResize();
    stopViewport();
    stopBackend();
    stopKeybindings();
    try {
      await shutdown();
    } finally {
      restoreStdout();
      output?.destroy();
      releaseRawMode();
      try {
        if (interactive) await restoreTerminal(stdin, stdout);
      } finally {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
        options.signal?.removeEventListener('abort', stop);
      }
    }
    if (backendFailure) {
      const width = Math.max(1, renderer?.width ?? options.cols ?? stdout.columns ?? 80);
      const {exitCode, signalCode, sessionId} = backendFailure;
      const resume = sessionId && /^[a-zA-Z0-9_-]+$/.test(sessionId) ? `cosmew --resume ${sessionId}` : undefined;
      const lines = [
        'Cosmew backend process exited.',
        `BACKEND_EXITED · exit ${exitCode ?? 'unknown'} · signal ${signalCode ?? 'none'}`,
        resume ? 'Resume this session:' : 'Run cosmew to restart.',
        ...(resume ? (resume.length <= width ? [resume] : ['cosmew --resume \\', sessionId!]) : []),
        'Diagnostic logs: terminal stderr.',
      ];
      (options.stderr ?? process.stderr).write(
        (interactive ? '\r\n' : '') + lines.flatMap(line => wrapText(line, width)).join('\n') + '\n',
      );
    }
    if (interactive && renderer && !backendFailure) {
      const sessionId = options.client.activeSession()?.id;
      if (sessionId) {
        const line = `Resume this session with: cosmew --resume ${sessionId}`;
        stdout.write((engine.colorCapability === 'none' ? line : `\x1b[2m${line}\x1b[22m`) + '\n');
      }
    }
  }
}

/** Wrapping stdout removes OpenTUI's process.stdout identity check. Keep its
 * normal queued resize path, including while output is backpressured. */
function watchOutputResize(renderer: CliRenderer, stdout: SolidRuntimeOptions['stdout']) {
  if (stdout !== process.stdout) return () => {};
  const resize = () => renderer.requestResize(process.stdout.columns, process.stdout.rows);
  process.on('SIGWINCH', resize);
  return () => {
    process.off('SIGWINCH', resize);
  };
}

/** OpenTUI derives host-multiplexer capabilities from process.stdout identity.
 * Keep its native sink until a public override can preserve those hints. */
function hostMultiplexer() {
  return Boolean(process.env.TMUX || process.env.STY || process.env.ZELLIJ);
}
