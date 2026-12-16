/** @jsxImportSource @opentui/solid */
import type {CliRenderer} from '@opentui/core';
import {render, type JSX} from '@opentui/solid';
import {readOptimizationFlags} from '@cosmew/contracts';
import type {DisplayMode, RemoteCosmewClient} from '@cosmew/sdk';
import type {SurfaceScreenMode} from '../contexts/display-mode';
import {keymapStore} from '../keymap/store';
import {keybindingsLogPath, keybindingsPath, watchKeybindings} from '../keymap/user-config';
import {ThemeEngine} from '../theme/engine';
import {observeTerminalBackground, queryTerminalBackground} from '../theme/terminal-background';
import {callClient, isRemoteClient} from './client-call';
import {createExternalEditor} from './editor';
import {frameOutputStream, observeViewportShifts, routeExternalOutput} from './frame-output';
import {restoreTerminal} from './input/terminal-exit';
import {
  buildSolidAppTree,
  CleanupStack,
  probeTerminalBackground,
  renderNonTtyPreview,
  type SolidRuntimeOptions,
} from './solid-runtime-setup';
import {
  attachSelectionClipboard,
  attachTerminalNotifications,
  createInteractiveRenderer,
  createRendererSuspend,
  createRuntimeShutdown,
  formatOsc9Notification,
  hostMultiplexer,
  redactBackendDraft,
  watchBackendExit,
  watchOutputResize,
  writeBackendFailureReport,
  writeResumeHint,
  type BackendFailureInfo,
} from './solid-runtime-terminal';

export {CleanupStack, formatOsc9Notification, redactBackendDraft, watchOutputResize};
export type {SolidRuntimeOptions};

interface PreparedRuntime {
  renderer: CliRenderer;
  mount(tree: () => JSX.Element): void;
}

/** UI sở hữu vòng đời terminal của nó; CLI tiếp tục sở hữu SDK/backend. */
export async function runSolidTui(options: SolidRuntimeOptions, prepared?: PreparedRuntime): Promise<void> {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const runtime = readOptimizationFlags().runtime;
  const detachOnExit = interactive && options.detachOnExit === true;
  const terminalNotifications = interactive && (options.env?.TERM ?? process.env.TERM) !== 'dumb';
  // OSC là lệnh terminal. Ghi thẳng vào sink mà không qua lớp chặn văn bản ngoài của OpenTUI.
  const writeTerminal = stdout.write.bind(stdout);
  const remote = isRemoteClient(options.client) ? (options.client as RemoteCosmewClient) : undefined;
  const engine = options.themeEngine ?? new ThemeEngine({client: options.client, env: options.env});

  const preShutdownCleanups = new CleanupStack();
  const postShutdownCleanups = new CleanupStack();
  const signalCleanups = new CleanupStack();

  let terminalSuspended = false;
  let renderer = prepared?.renderer;
  let rendererClosedCleanly = false;
  let currentSurface: SurfaceScreenMode = 'alternate-screen';
  let stopping = Boolean(options.signal?.aborted);
  let releaseRawMode = () => {};
  let shellShutdown: (() => Promise<void>) | undefined;
  let readDraft: (() => string) | undefined;
  let earlyBackground: ReturnType<typeof queryTerminalBackground> | undefined;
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
    signalCleanups.push(() => {
      process.off('SIGTERM', stop);
      process.off('SIGINT', stop);
      process.off('SIGHUP', stop);
      options.signal?.removeEventListener('abort', stop);
    });
  }

  try {
    const testing = !runtime ? await import('@opentui/core/testing') : undefined;
    if (remote) {
      preShutdownCleanups.push(
        watchBackendExit({
          remote,
          client: options.client,
          isStopping: () => stopping,
          readDraft: () => readDraft?.(),
          onFailure: failure => {
            backendFailure = failure;
            stop();
          },
        }),
      );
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

    const tree = buildSolidAppTree({
      SolidApp,
      options,
      engine,
      initialDisplayMode,
      interactive,
      terminalNotifications,
      detachOnExit,
      stdout,
      writeTerminal,
      editDraft,
      suspend,
      getRenderer: () => renderer,
      onSurfaceChange: surface => {
        currentSurface = surface;
        output?.setBypass(surface !== 'alternate-screen');
      },
      onExit: stop,
      registerShutdown: fn => {
        shellShutdown = fn;
      },
      registerDraft: read => {
        readDraft = read;
      },
    });

    if (!interactive) {
      await renderNonTtyPreview({
        tree,
        options,
        stdout,
        testing,
        setRenderer: next => {
          renderer = next;
        },
      });
      return;
    }

    const background = await probeTerminalBackground({
      earlyBackground,
      runtime,
      hasRenderer: Boolean(renderer),
      stdin,
      stdout,
      engine,
    });
    if (stopping) return;

    preShutdownCleanups.push(
      watchKeybindings({
        path: () => keybindingsPath(),
        store: keymapStore,
        logPath: () => keybindingsLogPath(),
      }),
    );

    if (!renderer && !hostMultiplexer()) {
      output = frameOutputStream(stdout as NodeJS.WriteStream, {bypass: initialDisplayMode === 'inline'});
      const frameOut = output;
      postShutdownCleanups.push(() => frameOut.destroy());
    }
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
      postShutdownCleanups.push(routeExternalOutput(stdout as NodeJS.WriteStream, output));
      preShutdownCleanups.push(observeViewportShifts(renderer, output.viewportShifted));
    }
    const owner = renderer;
    if (runtime && !background && !prepared && terminalNotifications) {
      preShutdownCleanups.push(
        observeTerminalBackground(
          listener => owner.subscribeOsc(listener),
          writeTerminal,
          bg => {
            if (!stopping) engine.applyTerminalBackground(bg);
          },
        ),
      );
    }
    if (terminalNotifications) {
      preShutdownCleanups.push(
        attachTerminalNotifications({
          owner,
          client: options.client,
          remote,
          writeTerminal,
          isStopping: () => stopping,
          isSuspended: () => terminalSuspended,
        }),
      );
    }
    if (output) preShutdownCleanups.push(watchOutputResize(owner, stdout));
    preShutdownCleanups.push(attachSelectionClipboard(owner, writeTerminal, isFinishing));

    if (prepared) prepared.mount(tree);
    else await render(tree, renderer);
    await Promise.race([renderer.closed, closedSignal]);
  } catch (error) {
    if (!backendFailure) throw error;
  } finally {
    await earlyBackground;
    preShutdownCleanups.drain();
    try {
      await shutdown();
    } finally {
      try {
        try {
          postShutdownCleanups.drain();
        } finally {
          releaseRawMode();
        }
        if (interactive) {
          const leaveAlternateScreen = Boolean(
            renderer && (!rendererClosedCleanly || (backendFailure && currentSurface === 'alternate-screen')),
          );
          await restoreTerminal(stdin, stdout, {leaveAlternateScreen});
        }
      } finally {
        signalCleanups.drain();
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
