/** @jsxImportSource @opentui/solid */
import type {CliRenderer} from '@opentui/core';
import {render, type JSX} from '@opentui/solid';
import {frameOutputStream, observeViewportShifts, routeExternalOutput} from './frame-output';
import {callClient, isRemoteClient} from './client-call';
import type {DisplayMode, RemoteCosmewClient} from '@cosmew/sdk';
import {createExternalEditor} from './editor';
import type {FutrynTuiOptions} from '../types';
import {ThemeEngine} from '../theme/engine';
import {observeTerminalBackground, queryTerminalBackground} from '../theme/terminal-background';
import {restoreTerminal, type TerminalInput} from './input/terminal-exit';
import {keybindingsPath, keybindingsLogPath, watchKeybindings} from '../keymap/user-config';
import {keymapStore} from '../keymap/store';
import {Box} from '../ui/primitives/primitives';
import {TextLine} from '../ui/primitives/text-line';
import {BYPASS_PERMISSIONS_WARNING, readOptimizationFlags} from '@cosmew/contracts';
import type {SurfaceScreenMode} from '../contexts/display-mode';
import type {SolidAppSlots} from '../shell/shell';
import {
  attachSelectionClipboard,
  attachTerminalNotifications,
  createInteractiveRenderer,
  createRendererSuspend,
  createRuntimeShutdown,
  formatOsc9Notification,
  hostMultiplexer,
  redactBackendDraft,
  suspendProcess,
  watchBackendExit,
  watchOutputResize,
  writeBackendFailureReport,
  writeResumeHint,
  type BackendFailureInfo,
  type RuntimeStdoutStream,
} from './solid-runtime-terminal';

export {formatOsc9Notification, redactBackendDraft, watchOutputResize};

export interface SolidRuntimeOptions extends FutrynTuiOptions {
  initialCommand?: string;
  stdin?: TerminalInput;
  signal?: AbortSignal;
  stdout?: RuntimeStdoutStream;
  stderr?: NodeJS.WritableStream;
  slots?: SolidAppSlots;
}

interface PreparedRuntime {
  renderer: CliRenderer;
  mount(tree: () => JSX.Element): void;
}

/** The UI owns its terminal lifecycle; the CLI continues to own the SDK/backend. */
export async function runSolidTui(options: SolidRuntimeOptions, prepared?: PreparedRuntime): Promise<void> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const runtime = readOptimizationFlags().runtime;
  const detachOnExit = interactive && options.detachOnExit === true;
  const terminalNotifications = interactive && (options.env?.TERM ?? process.env.TERM) !== 'dumb';
  // OSC is a terminal command. Write to the sink without OpenTUI's external text interception.
  const writeTerminal = stdout.write.bind(stdout);
  const remote = isRemoteClient(options.client) ? (options.client as RemoteCosmewClient) : undefined;
  let terminalSuspended = false;
  const engine = options.themeEngine ?? new ThemeEngine({client: options.client, env: options.env});
  let renderer = prepared?.renderer;
  let rendererClosedCleanly = false;
  let currentSurface: SurfaceScreenMode = 'alternate-screen';
  let stopping = Boolean(options.signal?.aborted);
  let releaseRawMode = () => {};
  let stopKeybindings = () => {};
  let shellShutdown: (() => Promise<void>) | undefined;
  let readDraft: (() => string) | undefined;
  let stopBackend = () => {};
  let stopSelection = () => {};
  let stopNotifications = () => {};
  let stopResize = () => {};
  let stopViewport = () => {};
  let stopBackgroundProbe = () => {};
  let earlyBackground: ReturnType<typeof queryTerminalBackground> | undefined;
  let restoreStdout = () => {};
  let output: ReturnType<typeof frameOutputStream> | undefined;
  let backendFailure: BackendFailureInfo | undefined;
  let resolveClosed!: () => void;
  const closedSignal = new Promise<void>(resolve => {
    resolveClosed = resolve;
  });

  const {shutdown, isFinishing} = createRuntimeShutdown({
    client: options.client,
    detachOnExit,
    getShellShutdown: () => shellShutdown,
    getRenderer: () => renderer,
    onRendererClosedCleanly: () => {
      rendererClosedCleanly = true;
    },
    onClosed: () => resolveClosed(),
  });
  const stop = () => {
    stopping = true;
    if (renderer) void shutdown().catch(() => {});
  };
  const suspend = createRendererSuspend({
    getRenderer: () => renderer,
    isStopping: () => stopping,
    terminalNotifications,
    writeTerminal,
    setSuspended: value => {
      terminalSuspended = value;
    },
  });
  const editDraft = createExternalEditor({suspend});
  if (interactive) {
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    process.on('SIGHUP', stop);
    options.signal?.addEventListener('abort', stop, {once: true});
  }
  try {
    const testing = !runtime ? await import('@opentui/core/testing') : undefined;
    if (remote) {
      stopBackend = watchBackendExit({
        remote,
        client: options.client,
        isStopping: () => stopping,
        readDraft: () => readDraft?.(),
        onFailure: failure => {
          backendFailure = failure;
          stop();
        },
      });
    }
    if (stopping) return;
    if (runtime && interactive && !renderer) earlyBackground = queryTerminalBackground({stdin, stdout}, 16, 0);
    const {SolidApp} = await import('../shell/app');
    if (!detachOnExit || !options.client.workspaceTrusted() || !options.client.toolsEnabled())
      await callClient(options.client, 'setToolsEnabled', false);
    if (!detachOnExit) await callClient(options.client, 'setUserInputAvailable', false);
    await engine.initialize();
    if (stopping) return;
    const initialDisplayMode: DisplayMode =
      options.displayMode ?? (options.client.userPreferences?.().displayMode === 'inline' ? 'inline' : 'fullscreen');
    currentSurface = initialDisplayMode === 'inline' ? 'split-footer' : 'alternate-screen';
    const tree = () => (
      <SolidApp
        client={options.client}
        themeEngine={engine}
        displayMode={initialDisplayMode}
        onSurfaceChange={surface => {
          currentSurface = surface;
          output?.setBypass(surface !== 'alternate-screen');
        }}
        initialCommand={options.initialCommand}
        detachOnExit={detachOnExit}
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
        setTerminalTitle={
          terminalNotifications
            ? title => {
                try {
                  renderer?.setTerminalTitle(title);
                } catch {}
              }
            : undefined
        }
        writeTranscript={text => {
          stdout.write(text);
        }}
        writeTerminal={
          interactive
            ? sequence => {
                writeTerminal(sequence);
              }
            : undefined
        }
        onEditPlan={text => editDraft(text, true)}
        suspend={suspend}
        registerShutdown={fn => {
          shellShutdown = fn;
        }}
        // Keep the idle welcome surface zero-frame; live animations belong to active turn spinners.
        animateMascot={false}
        registerDraft={read => {
          readDraft = read;
        }}
        onSuspend={suspendProcess}
        initialUpdateCheck={options.initialUpdateCheck}
        checkForUpdate={options.checkForUpdate}
        runUpdate={options.runUpdate}
      />
    );
    if (!interactive) {
      const {createTestRenderer} = testing ?? (await import('@opentui/core/testing'));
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
    const background = await earlyBackground;
    if (background) engine.applyTerminalBackground(background);
    if (!runtime && !renderer) engine.applyTerminalBackground(await queryTerminalBackground({stdin, stdout}));
    if (stopping) return;
    stopKeybindings = watchKeybindings({
      path: () => keybindingsPath(),
      store: keymapStore,
      logPath: () => keybindingsLogPath(),
    });
    if (!renderer && !hostMultiplexer())
      output = frameOutputStream(stdout as NodeJS.WriteStream, {bypass: initialDisplayMode === 'inline'});
    renderer ??= await createInteractiveRenderer({
      stdin,
      stdout,
      output,
      cols: options.cols,
      rows: options.rows,
      initialDisplayMode,
      onReleaseRawMode: release => {
        releaseRawMode = release;
      },
    });
    if (stopping) return;
    if (output) {
      restoreStdout = routeExternalOutput(stdout as NodeJS.WriteStream, output);
      stopViewport = observeViewportShifts(renderer, output.viewportShifted);
    }
    const owner = renderer;
    if (runtime && !background && !prepared && terminalNotifications)
      stopBackgroundProbe = observeTerminalBackground(
        listener => owner.subscribeOsc(listener),
        writeTerminal,
        bg => {
          if (!stopping) engine.applyTerminalBackground(bg);
        },
      );
    if (terminalNotifications) {
      stopNotifications = attachTerminalNotifications({
        owner,
        client: options.client,
        remote,
        writeTerminal,
        isStopping: () => stopping,
        isSuspended: () => terminalSuspended,
      });
    }
    if (output) stopResize = watchOutputResize(owner, stdout);
    stopSelection = attachSelectionClipboard(owner, writeTerminal, isFinishing);
    if (prepared) prepared.mount(tree);
    else await render(tree, renderer);
    await Promise.race([renderer.closed, closedSignal]);
  } catch (error) {
    if (!backendFailure) throw error;
  } finally {
    await earlyBackground;
    stopBackgroundProbe();
    stopNotifications();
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
        if (interactive) {
          const leaveAlternateScreen = Boolean(
            renderer && (!rendererClosedCleanly || (backendFailure && currentSurface === 'alternate-screen')),
          );
          await restoreTerminal(stdin, stdout, {leaveAlternateScreen});
        }
      } finally {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
        process.off('SIGHUP', stop);
        options.signal?.removeEventListener('abort', stop);
      }
    }
    if (backendFailure) {
      const width = Math.max(1, renderer?.width ?? options.cols ?? stdout.columns ?? 80);
      writeBackendFailureReport(backendFailure, {width, interactive, stderr: options.stderr ?? process.stderr});
    }
    if (interactive && renderer && !backendFailure) {
      writeResumeHint(options.client.activeSession()?.id, engine.colorCapability, stdout);
    }
  }
}
