import {type ChildProcess} from 'node:child_process';
import {rmSync} from 'node:fs';
import {
  FutrynError,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type CommandFilterOutcome,
  type CommandFilterRequest,
  type CommandOutcome,
  type CommandOutputChunk,
  type CommandRequest,
  type CommandRuntime,
  type CommandRuntimeCapabilities,
  type CommandSessionInfo,
  type RuntimeAvailability,
  type ServiceProcess,
} from '@cosmew/contracts';
import {EXEC_LIMITS} from '../command';
import {initNativeSandboxEnvironment, workspaceRetargeted, type NativeSandboxEnvironment} from '../sandbox/env-init';
import {
  findExecutable,
  READ_ONLY,
  sandboxDependencies,
  shellArgvForPlatform,
  trustedFormatterPath,
  validateCommandRequest,
  type NativeRuntimeOptions,
} from '../sandbox/env-paths';
import {
  probeSandboxAvailability,
  probeSandboxAvailabilityAsync,
  runSandboxSelfTest,
  runSandboxSelfTestAsync,
} from '../sandbox/env-selftest';
import {
  buildCommandEnv,
  buildSessionEnv,
  collectNativeSession,
  startPipeProcess,
  startPtyProcess,
  stopNativeSession,
} from './native-pty';
import {
  computeNativeCapabilities,
  probeWindowsPty,
  runSandboxedFilter,
  spawnSandboxedService,
  type FilterServiceContext,
} from './native-service';
import {createSession, interruptForeground, NATIVE_LIMITS, sendInput, type NativeSession} from './native-session';
import {NativeTaskTracker, resolveCommandLaunch} from './native-tasks';
import {ProcessSupervisor} from './process';

export {
  findExecutable,
  NATIVE_LIMITS,
  sandboxDependencies,
  shellArgvForPlatform,
  trustedFormatterPath,
  type NativeRuntimeOptions,
};

/**
 * Native unified-exec runtime (ADR 0035), the Codex model: each command runs on the host inside
 * the OS sandbox (macOS Seatbelt, Linux bubblewrap). Readable: the system, PATH toolchains and the
 * workspace — never other user files or Cosmew state. Writable in workspace-write: the workspace
 * except `.git`, plus a private temp directory. No network unless approved for the command.
 */
export class NativeCommandRuntime implements CommandRuntime {
  readonly id: string;
  readonly label: string;

  private readonly sandboxEnv: NativeSandboxEnvironment;
  private readonly sessions = new Map<string, NativeSession>();
  private readonly tasks = new NativeTaskTracker();
  private proven?: RuntimeAvailability;
  private lastProbe?: RuntimeAvailability;
  private probing?: Promise<RuntimeAvailability>;
  private closed = false;
  private windowsPtyAvailable?: boolean;
  private windowsBunTerminal?: boolean;

  /** Helper processes started by `spawnService`, stopped on shutdown. */
  private readonly services = new Set<ChildProcess>();
  private readonly filters = new ProcessSupervisor();
  private readonly serviceCtx: FilterServiceContext;

  constructor(
    private readonly options: NativeRuntimeOptions & {
      additionalDirectories?: readonly string[] | (() => readonly string[]);
    },
  ) {
    this.sandboxEnv = initNativeSandboxEnvironment(options);
    this.id = this.sandboxEnv.id;
    this.label = this.sandboxEnv.label;
    this.serviceCtx = {
      sandboxEnv: this.sandboxEnv,
      homeOverride: options.home,
      additionalDirectories: options.additionalDirectories,
      services: this.services,
      filters: this.filters,
      isClosed: () => this.closed,
      availability: () => this.availability(),
      sandboxedEnv: () => buildCommandEnv(this.sandboxEnv, this.options.home, false),
    };
  }

  backgroundTasks(): BackgroundTask[] {
    return this.tasks.list();
  }

  observeBackgroundTasks(listener: (event: BackgroundTaskEvent) => void): () => void {
    return this.tasks.observe(listener);
  }

  backgroundCurrentTask(sessionId?: string): BackgroundTask | undefined {
    return this.tasks.backgroundCurrent(this.sessions.values(), sessionId);
  }

  async stopBackgroundTask(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session?.background || session.ended || session.stop) return false;
    await stopNativeSession(session, 'signalled');
    return true;
  }

  capabilities(): CommandRuntimeCapabilities {
    return computeNativeCapabilities(this.sandboxEnv.os, this.sandboxEnv.path, () => {
      if (this.windowsPtyAvailable !== undefined) return this.windowsPtyAvailable;
      const probed = probeWindowsPty();
      this.windowsBunTerminal = probed.bunTerminal;
      return (this.windowsPtyAvailable = probed.available);
    });
  }

  private preflightAvailability(): RuntimeAvailability | undefined {
    if (this.closed) return {ok: false, reason: 'Command runtime is closed.'};
    if (this.sandboxEnv.invalidWorkspaceReason) return {ok: false, reason: this.sandboxEnv.invalidWorkspaceReason};
    if (!this.sandboxEnv.sandbox) return {ok: false, reason: this.sandboxEnv.unavailableReason!};
    if (workspaceRetargeted(this.sandboxEnv))
      return {ok: false, reason: 'The configured workspace path changed after runtime initialization.'};
    return this.proven;
  }

  /** Advisory status only. A failed probe can still be retried at launch. */
  knownAvailability(): RuntimeAvailability | undefined {
    return this.preflightAvailability() ?? this.lastProbe;
  }

  private runSelfTest(probe: string): boolean {
    return runSandboxSelfTest(this.sandboxEnv, probe, buildCommandEnv(this.sandboxEnv, this.options.home, false));
  }

  private runSelfTestAsync(probe: string, signal?: AbortSignal): Promise<boolean> {
    return runSandboxSelfTestAsync(
      this.sandboxEnv,
      probe,
      buildCommandEnv(this.sandboxEnv, this.options.home, false),
      () => this.closed,
      signal,
    );
  }

  availability(): RuntimeAvailability {
    const known = this.preflightAvailability();
    if (known) return known;
    const result = probeSandboxAvailability(probe => this.runSelfTest(probe));
    return result.ok ? (this.proven = result) : (this.lastProbe = result);
  }

  /** Nonblocking variant of `availability()` for background warmup so IPC/UI stays responsive. */
  warmAvailability(signal?: AbortSignal): Promise<RuntimeAvailability> {
    const known = this.preflightAvailability();
    if (known) return Promise.resolve(known);
    if (this.probing) return this.probing;

    const task = probeSandboxAvailabilityAsync((probe, s) => this.runSelfTestAsync(probe, s), signal).then(result =>
      result.ok ? (this.proven = result) : result,
    );
    this.probing = task;
    const clear = () => {
      if (this.probing === task) this.probing = undefined;
    };
    void task.then(result => {
      if (!signal?.aborted && !this.closed) this.lastProbe = result;
      clear();
    }, clear);
    return task;
  }

  run(request: CommandRequest, signal?: AbortSignal): Promise<CommandOutcome> {
    return this.runSession(request, signal);
  }

  runWithStdin(request: CommandRequest, stdin: string, signal?: AbortSignal): Promise<CommandOutcome> {
    return this.runSession({...request, tty: false}, signal, stdin);
  }

  private async runSession(
    request: CommandRequest,
    signal?: AbortSignal,
    initialStdin?: string,
  ): Promise<CommandOutcome> {
    if (this.closed || this.sandboxEnv.invalidWorkspaceReason) throw new FutrynError('UNSUPPORTED');
    if (initialStdin?.includes('\u0000')) throw new FutrynError('INVALID_INPUT');
    const sandbox = request.sandbox ?? READ_ONLY;
    if (!sandbox.unsandboxed && !this.availability().ok) throw new FutrynError('UNSUPPORTED');
    signal?.throwIfAborted();
    if (request.tty && process.platform === 'win32' && !this.capabilities().tty) throw new FutrynError('UNSUPPORTED');
    // Completed background tasks already have bounded snapshots; reclaim their terminal slots
    // when admission needs one, without consuming any live session's pending output.
    if (this.sessions.size >= NATIVE_LIMITS.maxSessions) {
      for (const [id, session] of this.sessions) {
        if (this.sessions.size < NATIVE_LIMITS.maxSessions) break;
        if (session.background && session.ended && !session.busy) this.sessions.delete(id);
      }
    }
    if (this.sessions.size >= NATIVE_LIMITS.maxSessions) throw new FutrynError('BUDGET');
    validateCommandRequest(request, NATIVE_LIMITS);

    const {argv, cwdAbsolute, guarded} = resolveCommandLaunch(this.sandboxEnv, request, sandbox);
    const session = createSession({...request, cwd: cwdAbsolute}, sandbox);
    session.guarded = guarded;

    try {
      const env = buildSessionEnv(this.sandboxEnv, this.options.home, session);
      if (session.tty) startPtyProcess(this.sandboxEnv, session, argv, cwdAbsolute, env, this.windowsBunTerminal);
      else startPipeProcess(session, argv, cwdAbsolute, env, initialStdin);
    } catch {
      if (session.tty && process.platform === 'win32') this.windowsPtyAvailable = false;
      throw new FutrynError('UNSUPPORTED');
    }

    // The lease is the hard deadline for the command and everything it started.
    session.lease = setTimeout(() => {
      void stopNativeSession(session, 'timeout');
    }, request.timeoutMs);
    session.lease.unref?.();
    this.sessions.set(session.id, session);
    session.taskChanged = () => this.tasks.publish(session);
    void session.done.then(() => {
      session.releaseAbort?.();
      this.tasks.publish(session);
    });

    const abort = () => {
      if (!session.background) void stopNativeSession(session, 'cancelled');
    };
    signal?.addEventListener('abort', abort, {once: true});
    session.releaseAbort = () => signal?.removeEventListener('abort', abort);

    try {
      return await collectNativeSession(
        this.sandboxEnv,
        this.sessions,
        target => this.tasks.moveToBackground(target),
        session,
        request.yieldTimeMs ?? request.timeoutMs + 2500,
        signal,
      );
    } finally {
      session.busy = false;
    }
  }

  session(id: string): (CommandSessionInfo & {ownerSessionId: string | undefined; ended: boolean}) | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    return {
      cwd: session.request.cwd,
      ownerSessionId: session.request.taskSessionId,
      command: session.request.command,
      tty: session.tty,
      sandbox: {...session.sandbox},
      ended: session.ended,
    };
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id);
    const validSize =
      Number.isInteger(cols) && cols >= 10 && cols <= 1000 && Number.isInteger(rows) && rows >= 5 && rows <= 500;
    if (!session || !session.tty || session.ended || !validSize) throw new FutrynError('POLICY');
    session.ptyChild?.terminal?.resize(cols, rows);
  }

  /**
   * Codex write_stdin: empty input polls; other input goes to the session's pipe or PTY. SIGINT (or
   * `\x03` on a pipe session) interrupts the foreground job, which may survive it; SIGTERM ends the
   * whole session. The original lease never extends.
   */
  async writeStdin(
    id: string,
    chars: string,
    yieldTimeMs: number,
    signal?: AbortSignal,
    interrupt?: 'SIGINT' | 'SIGTERM',
    onOutput?: (chunk: CommandOutputChunk) => void,
  ): Promise<CommandOutcome> {
    const session = this.sessions.get(id);
    const validInput = chars.length <= NATIVE_LIMITS.maxStdinChars && !chars.includes('\u0000');
    const validYield = Number.isInteger(yieldTimeMs) && yieldTimeMs >= 0 && yieldTimeMs <= EXEC_LIMITS.maxYieldMs;
    if (!session || session.busy || this.closed || !validInput || !validYield) throw new FutrynError('POLICY');
    if (session.ended && (chars || interrupt)) throw new FutrynError('POLICY');

    session.busy = true;
    session.observer = onOutput;
    session.consumingForeground = true;
    try {
      signal?.throwIfAborted();
      if (interrupt === 'SIGTERM') await stopNativeSession(session, 'signalled');
      else if (interrupt === 'SIGINT' || (!session.tty && chars === '\u0003')) interruptForeground(session);
      else if (chars && !session.ended) sendInput(session, chars);
      return await collectNativeSession(
        this.sandboxEnv,
        this.sessions,
        target => this.tasks.moveToBackground(target),
        session,
        yieldTimeMs,
        signal,
      );
    } finally {
      session.consumingForeground = false;
      session.busy = false;
    }
  }

  runFilter(request: CommandFilterRequest, signal?: AbortSignal): Promise<CommandFilterOutcome> {
    return runSandboxedFilter(this.serviceCtx, request, signal);
  }

  spawnService(argv: string[], cwd: string, additionalDirectories: readonly string[] = []): ServiceProcess {
    return spawnSandboxedService(this.serviceCtx, argv, cwd, additionalDirectories);
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    for (const child of this.services) {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    this.services.clear();
    await Promise.all([
      this.filters.shutdown(),
      ...[...this.sessions.values()].map(session => stopNativeSession(session, 'cancelled')),
    ]);
    this.sessions.clear();
    rmSync(this.sandboxEnv.scratch, {recursive: true, force: true});
  }
}
