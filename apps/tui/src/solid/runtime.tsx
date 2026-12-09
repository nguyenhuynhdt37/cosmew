/** @jsxImportSource @opentui/solid */
import {createCliRenderer, type CliRenderer} from '@opentui/core';
import {render, type JSX} from '@opentui/solid';
import {frameOutputStream, observeViewportShifts, routeExternalOutput} from './output/frame-output';
import {callClient, isRemoteClient} from '../client-call';
import type {DisplayMode, RemoteCosmewClient} from '@cosmew/sdk';
import {createExternalEditor} from './editor';
import type {FutrynTuiOptions} from '../types';
import {ThemeEngine} from '../theme/theme';
import {observeTerminalBackground, queryTerminalBackground} from '../theme/terminal-background';
import {deferCookedMode, restoreTerminal, type TerminalInput} from '../input/terminal-exit';
import {keybindingsPath, keybindingsLogPath, watchKeybindings} from '../core/hooks/keymap/user-config';
import {keymapStore} from '../core/hooks/keymap/store';
import {Box} from './ui/primitives';
import {TextLine, wrapText} from './ui/text-line';
import {notifySelectionCopied} from './selection-copy';
import {copyToClipboard} from '../clipboard';
import type {Selection} from '@opentui/core';
import {BYPASS_PERMISSIONS_WARNING, readOptimizationFlags, sanitizeNotificationText} from '@cosmew/contracts';
import type {SurfaceScreenMode} from './contexts/display-mode';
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

export function formatOsc9Notification(title: string, body: string): string {
  const prefix = `\x1b]9;${sanitizeNotificationText(title, 80)} — `;
  const terminator = '\x07';
  const cleanBody = sanitizeNotificationText(body, Math.min(180, 240 - prefix.length - terminator.length));
  return prefix + cleanBody + terminator;
}

export function redactBackendDraft(raw: string, maxLen = 160): string | undefined {
  const clean = sanitizeNotificationText(raw, Infinity);
  if (!clean) return undefined;
  const redacted = clean
    .replace(
      /-----BEGIN [A-Z0-9 ]+PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]+PRIVATE KEY-----|$)/gi,
      '[REDACTED_KEY]',
    )
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[REDACTED]')
    .replace(
      /\b((?:api[_-]?key|token|secret|password|passwd|auth(?:orization)?)\s*[:=]\s*)(?:'[^']*'|"[^"]*"|[^\s,;]+)/gi,
      '$1[REDACTED]',
    )
    .replace(
      /\b(?:sk-[a-zA-Z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{16,}|xox[baprs]-[0-9A-Za-z-]{10,}|AKIA[0-9A-Z]{12,})\b/g,
      '[REDACTED]',
    );
  if (redacted.length <= maxLen) return redacted;
  const clipped = redacted
    .slice(0, Math.max(1, maxLen - 1))
    .replace(/[\ud800-\udbff]$/u, '')
    .trimEnd();
  return `${clipped}…`;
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
  let terminalFocused: boolean | undefined;
  let terminalSuspended = false;
  const engine = options.themeEngine ?? new ThemeEngine({client: options.client, env: options.env});
  let renderer = prepared?.renderer;
  let rendererClosedCleanly = false;
  let currentSurface: SurfaceScreenMode = 'alternate-screen';
  let stopping = Boolean(options.signal?.aborted);
  let releaseRawMode = () => {};
  let stopKeybindings = () => {};
  let finishing: Promise<void> | undefined;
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
  let backendFailure:
    | {exitCode: number | null; signalCode: string | null; sessionId?: string; reason: string; draft?: string}
    | undefined;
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
          if (!detachOnExit && (!shellShutdown || options.client.toolsEnabled())) {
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
          if (renderer?.closed) {
            await settleWithin(
              renderer.closed.then(() => {
                rendererClosedCleanly = true;
              }),
              RENDERER_CLOSE_TIMEOUT_MS,
            );
          }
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
    terminalSuspended = true;
    try {
      if (terminalNotifications) writeTerminal('\x1b[?1004l');
      await renderer.suspend();
      try {
        await work();
      } finally {
        if (!stopping) await renderer.resume();
      }
    } finally {
      terminalSuspended = false;
      if (terminalNotifications && !stopping) writeTerminal('\x1b[?1004h');
    }
  };
  const editDraft = createExternalEditor({suspend});
  const suspendProcess = async () => {
    if (process.platform === 'win32') return;
    await new Promise<void>(resolve => {
      process.once('SIGCONT', resolve);
      if (process.env.COSMEW_WRAPPER_PATH) {
        try {
          process.kill(0, 'SIGTSTP');
          return;
        } catch {
          // Fall back to signaling the current PID if signaling the process group is unavailable.
        }
      }
      process.kill(process.pid, 'SIGTSTP');
    });
  };
  if (interactive) {
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    process.on('SIGHUP', stop);
    options.signal?.addEventListener('abort', stop, {once: true});
  }
  try {
    const testing = !runtime ? await import('@opentui/core/testing') : undefined;
    if (remote) {
      stopBackend = remote.onBackendExited(({exitCode, signalCode, reason}) => {
        if (stopping) return;
        let capturedDraft: string | undefined;
        try {
          capturedDraft = redactBackendDraft(readDraft?.() ?? '');
        } catch {
          capturedDraft = undefined;
        }
        backendFailure = {
          exitCode,
          signalCode,
          sessionId: remote.status().activeSessionId ?? options.client.activeSession()?.id ?? undefined,
          reason: sanitizeNotificationText(reason, 200),
          draft: capturedDraft,
        };
        process.exitCode = 1;
        stop();
      });
    }
    if (stopping) return;
    if (runtime && interactive && !renderer) earlyBackground = queryTerminalBackground({stdin, stdout}, 16, 0);
    const {SolidApp} = await import('./app');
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
          interactive && (options.env?.TERM ?? process.env.TERM) !== 'dumb'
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
        registerShutdown={shutdown => {
          shellShutdown = shutdown;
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
    renderer ??= await createCliRenderer({
      stdin: stdin as NodeJS.ReadStream,
      stdout: output ?? (stdout as NodeJS.WriteStream),
      remote: output ? false : undefined,
      width: options.cols,
      height: options.rows,
      screenMode: initialDisplayMode === 'inline' ? 'split-footer' : 'alternate-screen',
      footerHeight: 7,
      externalOutputMode: initialDisplayMode === 'inline' ? 'capture-stdout' : 'passthrough',
      useMouse: initialDisplayMode !== 'inline',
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
    if (runtime && !background && !prepared && terminalNotifications)
      stopBackgroundProbe = observeTerminalBackground(
        listener => owner.subscribeOsc(listener),
        writeTerminal,
        background => {
          if (!stopping) engine.applyTerminalBackground(background);
        },
      );
    if (terminalNotifications) {
      const setFocus = (focused: boolean) => {
        if (terminalFocused === focused) return;
        terminalFocused = focused;
        remote?.reportFocus(focused);
      };
      const focus = () => setFocus(true);
      const blur = () => setFocus(false);
      owner.on('focus', focus);
      owner.on('blur', blur);
      // OpenTUI parses focus reports. Request them even when the terminal skips its capability query.
      writeTerminal('\x1b[?1004h');
      const unsubscribe = options.client.onDesktopNotification(({title, body}) => {
        if (
          !stopping &&
          !terminalSuspended &&
          terminalFocused === false &&
          options.client.userPreferences().desktopNotifications
        ) {
          writeTerminal(formatOsc9Notification(title, body));
        }
      });
      stopNotifications = () => {
        unsubscribe();
        owner.off('focus', focus);
        owner.off('blur', blur);
      };
    }
    if (output) stopResize = watchOutputResize(owner, stdout);
    const selected = (selection: Selection) => {
      const text = selection.getSelectedText();
      if (!text) return;
      void copyToClipboard(text, {
        terminal: sequence => {
          writeTerminal(sequence);
        },
      }).then(copied => {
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
      const {exitCode, signalCode, sessionId, reason, draft} = backendFailure;
      const resume = sessionId && /^[a-zA-Z0-9_-]+$/.test(sessionId) ? `cosmew --resume ${sessionId}` : undefined;
      const lines = [
        'Cosmew backend process exited.',
        `BACKEND_EXITED · exit ${exitCode ?? 'unknown'} · signal ${signalCode ?? 'none'}`,
        ...(reason ? [`Reason: ${reason}`] : []),
        ...(draft
          ? [
              `Unsent draft (redacted): ${draft}`,
              resume
                ? 'Recovery: copy the draft above if needed, then resume your session:'
                : 'Recovery: copy the draft above if needed, then run cosmew to restart.',
            ]
          : [resume ? 'Resume this session:' : 'Run cosmew to restart.']),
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
 * normal queued resize path across POSIX and Windows, including while output is backpressured. */
export function watchOutputResize(renderer: Pick<CliRenderer, 'requestResize'>, stdout: SolidRuntimeOptions['stdout']) {
  if (stdout !== process.stdout) return () => {};
  const resize = () => renderer.requestResize(process.stdout.columns, process.stdout.rows);
  if (process.stdout.isTTY) {
    process.stdout.on('resize', resize);
    return () => {
      process.stdout.off('resize', resize);
    };
  }
  if (process.platform !== 'win32') {
    process.on('SIGWINCH', resize);
    return () => {
      process.off('SIGWINCH', resize);
    };
  }
  return () => {};
}

/** OpenTUI derives host-multiplexer capabilities from process.stdout identity.
 * Keep its native sink until a public override can preserve those hints. */
function hostMultiplexer() {
  return Boolean(process.env.TMUX || process.env.STY || process.env.ZELLIJ);
}
