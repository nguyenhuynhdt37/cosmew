/** @jsxImportSource @opentui/solid */
import {createCliRenderer, type CliRenderer} from '@opentui/core';
import {render, type JSX} from '@opentui/solid';
import {createSignal, Show} from 'solid-js';
import {createTestRenderer} from '@opentui/core/testing';
import {frameOutputStream, observeViewportShifts, routeExternalOutput} from './output/frame-output';
import {callClient, isRemoteClient} from '../client-call';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {createExternalEditor} from './editor';
import type {FutrynTuiOptions} from '../types';
import {ThemeEngine} from '../theme/theme';
import {queryTerminalBackground} from '../theme/terminal-background';
import {keybindingsPath, keybindingsLogPath, watchKeybindings} from '../core/hooks/keymap/user-config';
import {keymapStore} from '../core/hooks/keymap/store';
import {Box} from './ui/primitives';
import {TextLine, wrapText} from './ui/text-line';
import {notifySelectionCopied} from './selection-copy';
import {copyToClipboard} from '../clipboard';
import type {Selection} from '@opentui/core';
import {BYPASS_PERMISSIONS_WARNING, FutrynError} from '@cosmew/contracts';
import type {SolidAppSlots} from './shell';

export interface SolidRuntimeOptions extends FutrynTuiOptions {
  initialCommand?: string;
  stdin?: NodeJS.ReadableStream & {isTTY?: boolean};
  stdout?: NodeJS.WritableStream & {isTTY?: boolean; columns?: number};
  stderr?: NodeJS.WritableStream;
  slots?: SolidAppSlots;
}

/** The UI owns its terminal lifecycle; the CLI continues to own the SDK/backend. */
interface PreparedRuntime {
  renderer: CliRenderer;
  wrappedOutput?: boolean;
  mount(tree: () => JSX.Element): void;
}
export async function runSolidTui(options: SolidRuntimeOptions, prepared?: PreparedRuntime): Promise<void> {
  const {SolidApp} = await import('./app');
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const engine = options.themeEngine ?? new ThemeEngine({client: options.client, env: options.env});
  await callClient(options.client, 'setToolsEnabled', false);
  await callClient(options.client, 'setUserInputAvailable', false);
  let renderer: CliRenderer | undefined = prepared?.renderer;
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
      stopBackend = remote.onBackendExited(({exitCode, signalCode}) => {
        backendFailure = {exitCode, signalCode, sessionId: remote.status().activeSessionId ?? undefined};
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
    if (!prepared?.renderer) engine.applyTerminalBackground(await queryTerminalBackground({stdin, stdout}));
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
    });
    if (finishing) {
      renderer.destroy();
      await renderer.closed;
      return;
    }
    if (output) {
      restoreStdout = routeExternalOutput(stdout as NodeJS.WriteStream, output);
      stopViewport = observeViewportShifts(renderer, output.viewportShifted);
    }
    const owner = renderer;
    if (output || prepared?.wrappedOutput) stopResize = watchOutputResize(owner, stdout);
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
    if (prepared) prepared.mount(tree);
    else await render(tree, renderer);
    await renderer.closed;
  } finally {
    stopSelection();
    stopResize();
    stopViewport();
    stopBackend();
    stopKeybindings();
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    try {
      await shutdown();
    } finally {
      restoreStdout();
      output?.destroy();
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
      (options.stderr ?? process.stderr).write(lines.flatMap(line => wrapText(line, width)).join('\n') + '\n');
    }
    if (interactive && !backendFailure) {
      const sessionId = options.client.activeSession()?.id;
      if (sessionId) {
        const line = `Resume this session with: cosmew --resume ${sessionId}`;
        stdout.write((engine.colorCapability === 'none' ? line : `\x1b[2m${line}\x1b[22m`) + '\n');
      }
    }
  }
}

/** Mount a minimal native frame while the backend snapshot and full shell load in parallel. */
export async function runPendingSolidTui(ready: Promise<SolidRuntimeOptions>): Promise<void> {
  // Attach rejection handlers immediately: backend startup can fail while the native library loads.
  const outcome = ready.then(
    options => ({options}),
    error => ({error}),
  );
  const background = queryTerminalBackground({stdin: process.stdin, stdout: process.stdout});
  const appLoaded = import('./app');
  void appLoaded.catch(() => {});
  let rejectCancelled!: (error: Error) => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    rejectCancelled = reject;
  });
  void cancelled.catch(() => {});
  const cancel = () => rejectCancelled(new FutrynError('CANCELLED'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let renderer: CliRenderer | undefined;
  let output: ReturnType<typeof frameOutputStream> | undefined;
  let stopResize = () => {};
  let stopViewport = () => {};
  let restoreStdout = () => {};
  const pendingKey = (key: {ctrl: boolean; name: string}) => {
    if (key.ctrl && (key.name === 'c' || key.name === 'd')) cancel();
  };
  const stopPending = () => {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    renderer?.keyInput.off('keypress', pendingKey);
  };
  try {
    await Promise.race([background, cancelled]);
    if (!hostMultiplexer()) output = frameOutputStream(process.stdout);
    renderer = await createCliRenderer({
      stdin: process.stdin,
      stdout: output ?? process.stdout,
      remote: output ? false : undefined,
      screenMode: 'alternate-screen',
      exitOnCtrlC: false,
      exitSignals: [],
      targetFps: 60,
      maxFps: 60,
      consoleMode: 'disabled',
      openConsoleOnError: false,
    });
    if (output) {
      restoreStdout = routeExternalOutput(process.stdout, output);
      stopResize = watchOutputResize(renderer, process.stdout);
      stopViewport = observeViewportShifts(renderer, output.viewportShifted);
    }
    renderer.keyInput.on('keypress', pendingKey);
    const [tree, setTree] = createSignal<(() => JSX.Element) | undefined>();
    await render(
      () => (
        <Show
          when={tree()}
          fallback={
            <box flexDirection="column">
              <text>Cosmew</text>
              <text>Starting workspace…</text>
            </box>
          }
          keyed
        >
          {node => node()}
        </Show>
      ),
      renderer,
    );
    const result = await Promise.race([outcome, cancelled]);
    if ('error' in result) throw result.error;
    await Promise.race([appLoaded, cancelled]);
    result.options.themeEngine ??= new ThemeEngine({client: result.options.client, env: result.options.env});
    result.options.themeEngine.applyTerminalBackground(await background);
    stopPending();
    stopResize();
    await runSolidTui(result.options, {
      renderer,
      wrappedOutput: Boolean(output),
      mount: tree => {
        setTree(() => tree);
      },
    });
  } finally {
    stopPending();
    stopResize();
    stopViewport();
    renderer?.destroy();
    try {
      await renderer?.closed;
    } finally {
      restoreStdout();
      output?.destroy();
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
