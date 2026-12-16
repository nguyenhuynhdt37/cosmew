import {createCliRenderer, type CliRenderer, type Selection} from '@opentui/core';
import {sanitizeNotificationText} from '@cosmew/contracts';
import type {CosmewClient, DisplayMode, RemoteCosmewClient} from '@cosmew/sdk';
import {callClient} from './client-call';
import {copyToClipboard} from './clipboard/main';
import {deferCookedMode, type TerminalInput} from './input/terminal-exit';
import type {TerminalColorCapability} from '../theme/ansi';
import type {frameOutputStream} from './frame-output';
import {notifySelectionCopied} from './selection-copy';
import {wrapText} from '../ui/primitives/text-line';

export type RuntimeStdoutStream = NodeJS.WritableStream & {isTTY?: boolean; columns?: number};

export interface BackendFailureInfo {
  exitCode: number | null;
  signalCode: string | null;
  sessionId?: string;
  reason: string;
  draft?: string;
}

export const RUNTIME_SHUTDOWN_TIMEOUT_MS = 300;
export const RENDERER_CLOSE_TIMEOUT_MS = 250;

export function settleWithin(work: Promise<unknown> | undefined, ms: number): Promise<void> {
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

export async function suspendProcess(): Promise<void> {
  if (process.platform === 'win32') return;
  await new Promise<void>(resolve => {
    process.once('SIGCONT', resolve);
    if (process.env.COSMEW_WRAPPER_PATH) {
      try {
        process.kill(0, 'SIGTSTP');
        return;
      } catch {
        // Fallback sang gửi tín hiệu cho PID hiện tại nếu không thể gửi tín hiệu cho nhóm tiến trình.
      }
    }
    process.kill(process.pid, 'SIGTSTP');
  });
}

export function createRendererSuspend(params: {
  getRenderer: () => CliRenderer | undefined;
  isStopping: () => boolean;
  terminalNotifications: boolean;
  writeTerminal: (sequence: string) => unknown;
  setSuspended: (value: boolean) => void;
}): (work: () => void | Promise<void>) => Promise<void> {
  const {getRenderer, isStopping, terminalNotifications, writeTerminal, setSuspended} = params;
  return async work => {
    const renderer = getRenderer();
    if (!renderer || isStopping()) return;
    setSuspended(true);
    try {
      if (terminalNotifications) writeTerminal('\x1b[?1004l');
      await renderer.suspend();
      try {
        await work();
      } finally {
        if (!isStopping()) await renderer.resume();
      }
    } finally {
      setSuspended(false);
      if (terminalNotifications && !isStopping()) writeTerminal('\x1b[?1004h');
    }
  };
}

export function watchBackendExit(params: {
  remote: RemoteCosmewClient;
  client: CosmewClient;
  isStopping: () => boolean;
  readDraft: () => string | undefined;
  onFailure: (failure: BackendFailureInfo) => void;
}): () => void {
  const {remote, client, isStopping, readDraft, onFailure} = params;
  return remote.onBackendExited(({exitCode, signalCode, reason}) => {
    if (isStopping()) return;
    let capturedDraft: string | undefined;
    try {
      capturedDraft = redactBackendDraft(readDraft() ?? '');
    } catch {
      capturedDraft = undefined;
    }
    process.exitCode = 1;
    onFailure({
      exitCode,
      signalCode,
      sessionId: remote.status().activeSessionId ?? client.activeSession()?.id ?? undefined,
      reason: sanitizeNotificationText(reason, 200),
      draft: capturedDraft,
    });
  });
}

export function createInteractiveRenderer(params: {
  stdin: TerminalInput;
  stdout: RuntimeStdoutStream;
  output?: ReturnType<typeof frameOutputStream>;
  cols?: number;
  rows?: number;
  initialDisplayMode: DisplayMode;
  onReleaseRawMode: (release: () => void) => void;
}): Promise<CliRenderer> {
  const {stdin, stdout, output, cols, rows, initialDisplayMode, onReleaseRawMode} = params;
  return createCliRenderer({
    stdin: stdin as NodeJS.ReadStream,
    stdout: output ?? (stdout as NodeJS.WriteStream),
    remote: output ? false : undefined,
    width: cols,
    height: rows,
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
      onReleaseRawMode(deferCookedMode(stdin));
    },
  });
}

export function attachTerminalNotifications(params: {
  owner: CliRenderer;
  client: CosmewClient;
  remote?: RemoteCosmewClient;
  writeTerminal: (sequence: string) => unknown;
  isStopping: () => boolean;
  isSuspended: () => boolean;
}): () => void {
  const {owner, client, remote, writeTerminal, isStopping, isSuspended} = params;
  let terminalFocused: boolean | undefined;
  const setFocus = (focused: boolean) => {
    if (terminalFocused === focused) return;
    terminalFocused = focused;
    remote?.reportFocus(focused);
  };
  const focus = () => setFocus(true);
  const blur = () => setFocus(false);
  owner.on('focus', focus);
  owner.on('blur', blur);
  // OpenTUI phân tích báo cáo focus. Vẫn yêu cầu chúng ngay cả khi terminal bỏ qua truy vấn năng lực.
  writeTerminal('\x1b[?1004h');
  const unsubscribe = client.onDesktopNotification(({title, body}) => {
    if (!isStopping() && !isSuspended() && terminalFocused === false && client.userPreferences().desktopNotifications) {
      writeTerminal(formatOsc9Notification(title, body));
    }
  });
  return () => {
    unsubscribe();
    owner.off('focus', focus);
    owner.off('blur', blur);
  };
}

export function attachSelectionClipboard(
  owner: CliRenderer,
  writeTerminal: (sequence: string) => unknown,
  isFinishing: () => boolean,
): () => void {
  const selected = (selection: Selection) => {
    const text = selection.getSelectedText();
    if (!text) return;
    void copyToClipboard(text, {
      terminal: sequence => {
        writeTerminal(sequence);
      },
    }).then(copied => {
      if (copied && !isFinishing()) notifySelectionCopied(owner, text);
    });
  };
  owner.on('selection', selected);
  return () => owner.off('selection', selected);
}

export function writeBackendFailureReport(
  failure: BackendFailureInfo,
  options: {width: number; interactive: boolean; stderr: NodeJS.WritableStream},
): void {
  const {exitCode, signalCode, sessionId, reason, draft} = failure;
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
    ...(resume ? (resume.length <= options.width ? [resume] : ['cosmew --resume \\', sessionId!]) : []),
    'Diagnostic logs: terminal stderr.',
  ];
  options.stderr.write(
    (options.interactive ? '\r\n' : '') + lines.flatMap(line => wrapText(line, options.width)).join('\n') + '\n',
  );
}

export function writeResumeHint(
  sessionId: string | undefined,
  colorCapability: TerminalColorCapability,
  stdout: RuntimeStdoutStream,
): void {
  if (!sessionId) return;
  const line = `Resume this session with: cosmew --resume ${sessionId}`;
  stdout.write((colorCapability === 'none' ? line : `\x1b[2m${line}\x1b[22m`) + '\n');
}

/**
 * Bọc stdout làm mất kiểm tra định danh process.stdout của OpenTUI. Giữ luồng
 * resize xếp hàng bình thường trên POSIX và Windows, kể cả khi đầu ra bị backpressure.
 */
export function watchOutputResize(
  renderer: Pick<CliRenderer, 'requestResize'>,
  stdout: RuntimeStdoutStream | undefined,
) {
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

/**
 * OpenTUI suy ra năng lực host-multiplexer từ định danh process.stdout.
 * Giữ sink gốc cho đến khi có cơ chế ghi đè công khai bảo toàn các gợi ý đó.
 */
export function hostMultiplexer(): boolean {
  return Boolean(process.env.TMUX || process.env.STY || process.env.ZELLIJ);
}

export function createRuntimeShutdown(params: {
  client: CosmewClient;
  detachOnExit: boolean;
  getShellShutdown: () => (() => Promise<void>) | undefined;
  getRenderer: () => CliRenderer | undefined;
  onRendererClosedCleanly: () => void;
  onClosed: () => void;
}): {shutdown: () => Promise<void>; isFinishing: () => boolean} {
  let finishing: Promise<void> | undefined;
  const shutdown = () => {
    finishing ??= Promise.resolve().then(async () => {
      const shellShutdown = params.getShellShutdown();
      try {
        await settleWithin(shellShutdown?.(), RUNTIME_SHUTDOWN_TIMEOUT_MS);
      } finally {
        try {
          if (!params.detachOnExit && (!shellShutdown || params.client.toolsEnabled())) {
            await settleWithin(
              Promise.allSettled([
                callClient(params.client, 'setUserInputAvailable', false),
                callClient(params.client, 'setToolsEnabled', false),
              ]),
              200,
            );
          }
        } finally {
          const renderer = params.getRenderer();
          renderer?.destroy();
          if (renderer?.closed) {
            await settleWithin(
              renderer.closed.then(() => {
                params.onRendererClosedCleanly();
              }),
              RENDERER_CLOSE_TIMEOUT_MS,
            );
          }
          params.onClosed();
        }
      }
    });
    return finishing;
  };
  return {shutdown, isFinishing: () => Boolean(finishing)};
}
