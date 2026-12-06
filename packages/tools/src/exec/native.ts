import {
  FutrynError,
  readOptimizationFlags,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type CommandFilterOutcome,
  type CommandFilterRequest,
  type CommandOutcome,
  type CommandOutputChunk,
  type CommandRequest,
  type CommandRuntime,
  type CommandRuntimeCapabilities,
  type CommandSandbox,
  type CommandSessionInfo,
  type RunningVerificationTask,
  type RuntimeAvailability,
  type ServiceProcess,
  type TerminalProbeControl,
} from '@cosmew/contracts';
import {WorkspaceDenied, WorkspaceRoot} from '@cosmew/workspace';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {homedir, tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {locateRipgrep} from '../builtin/ripgrep';
import {EXEC_LIMITS} from './command';
import {guardedShellScript, isGuardedRequest} from './known-safe';
import {
  buildSandboxedEnv,
  computeNativeCapabilities,
  deduplicateWindowsEnv,
  EXEC_ENV,
  findExecutable,
  initNativeSandboxEnvironment,
  preservesVerificationPathSeparators as preservesPathSeparatorsForPath,
  probeWindowsPty,
  READ_ONLY,
  resolveWindowsConPtyProgram,
  runSandboxSelfTest,
  runSandboxSelfTestAsync,
  sandboxDependencies,
  shellArgvForPlatform,
  trustedFormatterPath,
  validateCommandRequest,
  workspaceRetargeted,
  type NativeRuntimeOptions,
  type NativeSandboxEnvironment,
} from './native-sandbox-env';
import {
  createSession,
  finishSession,
  interruptForeground,
  KILL_GRACE_MS,
  NATIVE_LIMITS,
  onLeaderExit,
  outcomeKind,
  PTY_DRAIN_MS,
  recordOutput,
  resetOutputWindow,
  sendInput,
  signalGroup,
  sleep,
  STOP_TIMEOUT_MS,
  type NativeSession,
} from './native-session';
import {ProcessSupervisor} from './process';
import {likelySandboxDenied} from './sandbox-denial';
import {spawnWindowsConPty, type WindowsConPtyProcess} from './windows-conpty';

export {
  findExecutable,
  NATIVE_LIMITS,
  sandboxDependencies,
  shellArgvForPlatform,
  trustedFormatterPath,
  type NativeRuntimeOptions,
};

/** Codex `shell_environment_policy` default excludes: names that look like credentials. */
const HOST_ENV_EXCLUDED = /KEY|SECRET|TOKEN/i;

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
  private readonly taskSnapshots = new Map<string, BackgroundTask>();
  private readonly taskListeners = new Set<(event: BackgroundTaskEvent) => void>();
  private proven?: RuntimeAvailability;
  private lastProbe?: RuntimeAvailability;
  private probing?: Promise<RuntimeAvailability>;
  private closed = false;
  private windowsPtyAvailable?: boolean;
  private windowsBunTerminal?: boolean;

  /** Helper processes started by `spawnService`, stopped on shutdown. */
  private readonly services = new Set<ChildProcess>();
  private readonly filters = new ProcessSupervisor();

  constructor(
    private readonly options: NativeRuntimeOptions & {
      additionalDirectories?: readonly string[] | (() => readonly string[]);
    },
  ) {
    this.sandboxEnv = initNativeSandboxEnvironment(options);
    this.id = this.sandboxEnv.id;
    this.label = this.sandboxEnv.label;
  }

  backgroundTasks(): BackgroundTask[] {
    return [...this.taskSnapshots.values()].map(task => ({...task}));
  }

  observeBackgroundTasks(listener: (event: BackgroundTaskEvent) => void): () => void {
    this.taskListeners.add(listener);
    return () => this.taskListeners.delete(listener);
  }

  private publishTask(session: NativeSession): void {
    if (!session.background) return;
    const previous = this.taskSnapshots.get(session.id);
    const task: BackgroundTask = {
      id: session.id,
      kind: 'shell',
      description: session.request.command,
      status: !session.ended
        ? 'running'
        : session.stop === 'cancelled' || session.stop === 'signalled'
          ? 'stopped'
          : session.exitCode === 0 && !session.stop && !session.spawnFailed
            ? 'done'
            : 'failed',
      startedAt: new Date(session.start).toISOString(),
      ...(session.tty ? {tty: true} : {}),
      ...(session.ended && session.exitCode !== null ? {exitCode: session.exitCode} : {}),
      outputTail: session.taskTail,
    };
    this.taskSnapshots.set(task.id, task);
    // Keep live executions and a bounded recent completion history.
    for (const [id, value] of this.taskSnapshots) {
      if (this.taskSnapshots.size <= 200) break;
      if (value.status !== 'running') this.taskSnapshots.delete(id);
    }
    const type = !previous ? 'task.started' : task.status !== 'running' ? 'task.finished' : 'task.updated';
    if (previous && previous.status !== 'running') return;
    for (const listener of [...this.taskListeners]) {
      try {
        listener({
          type,
          task: {...task},
          parentSessionId: session.request.taskSessionId,
          ...(type === 'task.finished' && session.consumingForeground ? {foregroundConsumed: true as const} : {}),
        });
      } catch {
        /* observers never affect execution */
      }
    }
  }

  private moveToBackground(session: NativeSession): void {
    if (session.background || session.ended) return;
    session.background = true;
    session.releaseAbort?.();
    session.yieldForeground?.();
    this.publishTask(session);
  }

  backgroundCurrentTask(sessionId?: string): BackgroundTask | undefined {
    const session = [...this.sessions.values()].find(
      value =>
        value.busy &&
        !value.ended &&
        !value.background &&
        !value.probe &&
        (!sessionId || value.request.taskSessionId === sessionId),
    );
    if (!session) return undefined;
    this.moveToBackground(session);
    return {...this.taskSnapshots.get(session.id)!};
  }

  async stopBackgroundTask(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session?.background || session.ended || session.stop) return false;
    await this.stop(session, 'signalled');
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

  /** An unquoted backslash survives the Windows native shell but is consumed by Bash. */
  preservesVerificationPathSeparators(shell?: string): boolean {
    return preservesPathSeparatorsForPath(this.sandboxEnv.path, shell);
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

  availability(): RuntimeAvailability {
    const known = this.preflightAvailability();
    if (known) return known;
    const probe = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-')));
    try {
      const result = this.runSelfTest(probe);
      if (result) return (this.proven = {ok: true});
      return (this.lastProbe = {ok: false, reason: 'The native sandbox self-test failed.'});
    } catch (error) {
      return (this.lastProbe = {
        ok: false,
        reason: 'The native sandbox self-test failed: ' + (error instanceof Error ? error.message : 'unknown'),
      });
    } finally {
      rmSync(probe, {recursive: true, force: true});
    }
  }

  /** Nonblocking variant of `availability()` for background warmup so IPC/UI stays responsive. */
  warmAvailability(signal?: AbortSignal): Promise<RuntimeAvailability> {
    const known = this.preflightAvailability();
    if (known) return Promise.resolve(known);
    if (this.probing) return this.probing;

    const task = (async (): Promise<RuntimeAvailability> => {
      const probe = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-')));
      try {
        const result = await this.runSelfTestAsync(probe, signal);
        if (result) return (this.proven = {ok: true});
        return {ok: false, reason: 'The native sandbox self-test failed.'};
      } catch (error) {
        return {
          ok: false,
          reason: 'The native sandbox self-test failed: ' + (error instanceof Error ? error.message : 'unknown'),
        };
      } finally {
        rmSync(probe, {recursive: true, force: true});
      }
    })();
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

  private runSelfTest(probe: string): boolean {
    return runSandboxSelfTest(this.sandboxEnv, probe, this.env(false));
  }

  private runSelfTestAsync(probe: string, signal?: AbortSignal): Promise<boolean> {
    return runSandboxSelfTestAsync(this.sandboxEnv, probe, this.env(false), () => this.closed, signal);
  }

  private env(tty: boolean, unsandboxed = false, sandbox?: CommandSandbox): Record<string, string> {
    if (unsandboxed) return this.hostEnv(tty);
    return buildSandboxedEnv(this.sandboxEnv, tty, sandbox);
  }

  /**
   * Environment of a command the user approved to run WITHOUT the sandbox (an escalation or Full
   * Access, F12): the user's real environment and HOME, as Codex's `shell_environment_policy`
   * (inherit all, default excludes `*KEY*`, `*SECRET*`, `*TOKEN*`) followed by Codex's unified-exec
   * overlay. Cosmew's own state and configuration variables never pass, and neither does the
   * sandbox scratch directory (no scratch HOME, XDG_* or cache redirects).
   */
  private hostEnv(tty: boolean): Record<string, string> {
    const inherited: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined || HOST_ENV_EXCLUDED.test(key) || /^(COSMEW|FUTRYN|HANNES)_/i.test(key)) continue;
      inherited[key] = value;
    }
    const {COSMEW_SANDBOX: _marker, ...overlay} = EXEC_ENV;
    const resolvedHome = this.options.home ?? process.env.HOME ?? process.env.USERPROFILE ?? homedir();
    return {
      ...inherited,
      ...overlay,
      ...(tty ? {TERM: 'xterm-256color', NO_COLOR: ''} : {}),
      PATH: this.sandboxEnv.path || process.env.PATH || '',
      HOME: resolvedHome,
      ...(process.platform === 'win32' ? {USERPROFILE: resolvedHome} : {}),
    };
  }

  verificationTask(id: string, ownerSessionId: string): RunningVerificationTask | undefined {
    const session = this.sessions.get(id);
    if (
      !session?.background ||
      session.ended ||
      session.exitObserved ||
      session.stop ||
      !session.pid ||
      session.request.taskSessionId !== ownerSessionId
    )
      return;
    // A network namespace with its own loopback cannot be reached by a host-side probe.
    if (process.platform === 'linux' && !session.sandbox.unsandboxed) return;
    return (session.verificationTask ??= Object.freeze({
      cwd: session.request.cwd,
      processId: session.pid,
      startedAt: session.start,
      runMarker: session.request.verificationRunMarker,
      logCursor: () => session.recentLogs?.cursor ?? 0,
      readLogs: (sinceCursor?: number, maxBytes?: number) => session.recentLogs?.read(sinceCursor, maxBytes) ?? '',
    }));
  }

  run(request: CommandRequest, signal?: AbortSignal): Promise<CommandOutcome> {
    return this.runSession(request, signal);
  }

  runWithStdin(request: CommandRequest, stdin: string, signal?: AbortSignal): Promise<CommandOutcome> {
    return this.runSession({...request, tty: false}, signal, undefined, stdin);
  }

  runTerminalProbe(request: CommandRequest, control: TerminalProbeControl, signal?: AbortSignal) {
    return this.runSession({...request, tty: true}, signal, control);
  }

  private async runSession(
    request: CommandRequest,
    signal?: AbortSignal,
    probe?: TerminalProbeControl,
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

    const workspace = new WorkspaceRoot(this.sandboxEnv.canonicalWorkspaceRoot);
    // writableRoots is the seatbelt write list and is omitted when the command is unsandboxed,
    // read-only, or excluded. cwdRoots keeps the trusted additional directories for the cwd.
    const cwd = workspace.resolve(request.cwd, request.cwdRoots ?? request.sandbox?.writableRoots ?? []);
    if (cwd.kind !== 'directory') throw new FutrynError('POLICY');
    if (workspaceRetargeted(this.sandboxEnv)) throw new FutrynError('POLICY');

    // Only an explicit, user-approved escalation (ADR 0053) skips the sandbox, and only for this
    // command. A sandbox that fails to start is reported; it is never replaced by this path.
    // The launched shell must match the real host OS (process.platform), even when options.platform
    // overrides sandbox-backend selection (e.g. testing missing-backend behavior on POSIX hosts).
    const execOs = process.platform;
    const execPath = execOs === this.sandboxEnv.os ? this.sandboxEnv.path : (process.env.PATH ?? '');
    const guarded = isGuardedRequest(request);
    const workingRoots = [this.sandboxEnv.canonicalWorkspaceRoot, cwd.root, ...(request.cwdRoots ?? [])];
    const guardedRg = guarded
      ? locateRipgrep(
          this.sandboxEnv.canonicalWorkspaceRoot,
          findExecutable('rg', trustedFormatterPath(this.sandboxEnv.canonicalWorkspaceRoot, this.sandboxEnv.path)),
        )
      : null;
    const baseArgv = shellArgvForPlatform(
      guarded
        ? {...request, command: guardedShellScript(request.command, workingRoots, guardedRg), login: false}
        : request,
      execOs,
      execPath,
    );
    const argv =
      sandbox.unsandboxed === true ? baseArgv : this.sandboxEnv.sandbox!.wrap(baseArgv, sandbox, cwd.absolute);
    const session = createSession({...request, cwd: cwd.absolute}, sandbox);
    session.guarded = guarded;
    session.probe = probe;

    try {
      if (session.tty) this.startPty(session, argv, cwd.absolute);
      else this.startPipes(session, argv, cwd.absolute, initialStdin);
    } catch {
      if (session.tty && process.platform === 'win32') this.windowsPtyAvailable = false;
      throw new FutrynError('UNSUPPORTED');
    }

    // The lease is the hard deadline for the command and everything it started.
    session.lease = setTimeout(() => {
      void this.stop(session, 'timeout');
    }, request.timeoutMs);
    this.sessions.set(session.id, session);
    session.taskChanged = () => this.publishTask(session);
    void session.done.then(() => {
      session.releaseAbort?.();
      this.publishTask(session);
    });

    const abort = () => {
      if (!session.background) void this.stop(session, 'cancelled');
    };
    signal?.addEventListener('abort', abort, {once: true});
    session.releaseAbort = () => signal?.removeEventListener('abort', abort);

    if (probe) {
      let outcome: CommandOutcome;
      const deadline = AbortSignal.timeout(request.timeoutMs);
      const controlSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      try {
        await probe.run(
          {
            alive: () => !session.ended && !session.exitObserved && !session.stop,
            write: keys => {
              if (!session.ended && !session.stop) sendInput(session, keys);
            },
            resize: (cols, rows) => this.resize(session.id, cols, rows),
          },
          controlSignal,
        );
        outcome = this.outcome(session);
      } finally {
        try {
          await this.stop(session, deadline.aborted ? 'timeout' : 'cancelled');
          const terminal = session.ptyChild?.terminal;
          if (terminal && !terminal.closed) terminal.close();
        } finally {
          session.releaseAbort?.();
          this.sessions.delete(session.id);
        }
      }
      signal?.throwIfAborted();
      if (session.unconfirmed || session.stop === 'timeout') outcome = this.outcome(session);
      return {
        ...outcome,
        sessionId: undefined,
        ...(session.orphanWarning ? {orphanWarning: session.orphanWarning} : {}),
      };
    }
    try {
      return await this.collect(session, request.yieldTimeMs ?? request.timeoutMs + 2500, signal);
    } finally {
      session.busy = false;
    }
  }

  /** PTY session: Bun allocates the terminal on POSIX; Windows falls back to native ConPTY (ADR 0153). */
  private startPty(session: NativeSession, argv: string[], cwd: string): void {
    const onData = (data: Uint8Array) => {
      session.probe?.onData(data);
      recordOutput(session, 'stdout', Buffer.from(data));
    };
    let child: ReturnType<typeof Bun.spawn> | WindowsConPtyProcess;
    if (process.platform === 'win32' && this.windowsBunTerminal !== true) {
      const searchPath = this.sandboxEnv.os === 'win32' ? this.sandboxEnv.path : (process.env.PATH ?? '');
      const program = resolveWindowsConPtyProgram(argv[0] ?? '', searchPath);
      if (!program) throw new FutrynError('UNSUPPORTED');
      child = spawnWindowsConPty([program, ...argv.slice(1)], {
        cwd,
        env: deduplicateWindowsEnv(this.sessionEnv(session)),
        cols: 120,
        rows: 40,
        onData,
      });
    } else {
      const spawned = Bun.spawn(argv, {
        cwd,
        env: this.sessionEnv(session),
        terminal: {
          cols: 120,
          rows: 40,
          data: (_terminal, data) => onData(data),
        },
      });
      if (!spawned.terminal) {
        void spawned.exited.catch(() => {});
        spawned.kill();
        throw new FutrynError('UNSUPPORTED');
      }
      child = spawned;
    }
    session.ptyChild = child;
    session.pid = child.pid;
    void child.exited.then(() => {
      setTimeout(() => {
        session.outputClosed = true;
        const signal = typeof child.signalCode === 'string' ? child.signalCode : null;
        onLeaderExit(session, child.exitCode, signal);
      }, PTY_DRAIN_MS);
    });
  }

  private sessionEnv(session: NativeSession) {
    const env = this.env(session.tty, !session.guarded && session.sandbox.unsandboxed === true, session.sandbox);
    if (session.guarded) env.PATH = '/usr/bin:/bin';
    const marker = session.request.verificationRunMarker;
    return marker ? {...env, COSMEW_VERIFY_RUN: marker} : env;
  }

  /** Pipe session: a detached process group on POSIX (hidden console on Windows) so the whole tree can be stopped. */
  private startPipes(session: NativeSession, argv: string[], cwd: string, initialStdin?: string): void {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      env: this.sessionEnv(session),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      ...(process.platform === 'win32' ? {windowsHide: true} : {}),
    });
    session.pipeChild = child;
    session.pid = child.pid;

    child.stdin!.on('error', () => {});
    if (initialStdin !== undefined) child.stdin!.end(initialStdin);
    child.stdout!.on('data', bytes => recordOutput(session, 'stdout', bytes));
    child.stderr!.on('data', bytes => recordOutput(session, 'stderr', bytes));
    child.once('error', () => {
      session.spawnFailed = true;
      session.outputClosed = true;
      onLeaderExit(session, null, null);
    });
    child.once('exit', (code, signal) => onLeaderExit(session, code, signal));
    child.once('close', () => {
      session.outputClosed = true;
      if (session.exitObserved) finishSession(session);
    });
  }

  /** Stop the whole process group (pipes: detached group; PTY: its session), escalating to SIGKILL. */
  private async stop(session: NativeSession, reason: 'cancelled' | 'timeout' | 'signalled'): Promise<void> {
    if (session.ended || session.stop) return session.done;
    session.stop = reason;

    signalGroup(session, 'SIGTERM');
    const escalate = setTimeout(() => signalGroup(session, 'SIGKILL'), KILL_GRACE_MS);
    await Promise.race([session.done, sleep(STOP_TIMEOUT_MS)]);
    clearTimeout(escalate);

    if (!session.ended) {
      signalGroup(session, 'SIGKILL');
      session.unconfirmed = true;
      finishSession(session);
    }
    return session.done;
  }

  /** Wait up to `yieldMs`, then report the session's state and the output since the previous call. */
  private async collect(session: NativeSession, yieldMs: number, signal?: AbortSignal): Promise<CommandOutcome> {
    let resolveBackgroundAbort: (() => void) | undefined;
    const abort = () => {
      if (!session.background) void this.stop(session, 'cancelled');
      else {
        // An aborted write_stdin never returns the exit outcome, so background exit must notify.
        session.consumingForeground = false;
        resolveBackgroundAbort?.();
      }
    };
    if (signal?.aborted) {
      if (!session.background) await this.stop(session, 'cancelled');
      else {
        session.consumingForeground = false;
        throw new FutrynError('CANCELLED');
      }
    } else {
      signal?.addEventListener('abort', abort, {once: true});
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!session.ended) {
        const waiters: Promise<void>[] = [
          session.done,
          new Promise<void>(resolve => {
            session.yieldForeground = resolve;
          }),
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, yieldMs);
          }),
        ];
        if (session.background && signal) {
          waiters.push(
            new Promise<void>(resolve => {
              resolveBackgroundAbort = resolve;
              if (signal.aborted) resolve();
            }),
          );
        }
        await Promise.race(waiters);
      }
      if (signal?.aborted) {
        if (!session.background) await this.stop(session, 'cancelled');
        else {
          session.consumingForeground = false;
          throw new FutrynError('CANCELLED');
        }
      }

      if (session.ended) await session.done;
      else this.moveToBackground(session);
      const result = this.outcome(session);
      if (!session.ended) session.yielded = true;
      resetOutputWindow(session);
      if (session.ended) {
        session.releaseAbort?.();
        this.sessions.delete(session.id);
      }
      return result;
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolveBackgroundAbort = undefined;
      session.observer = undefined;
      session.yieldForeground = undefined;
    }
  }

  private outcome(session: NativeSession): CommandOutcome {
    const kind = outcomeKind(session);
    const stdout = session.buffers.stdout,
      stderr = session.buffers.stderr;
    const output = stdout.text() + (stderr.totalBytes ? '\n[stderr]\n' + stderr.text() : '');
    const omittedBytes = stdout.omittedBytes + stderr.omittedBytes;
    const exitCode = kind === 'exited' ? session.exitCode : null;
    // Seatbelt cannot prove that a setsid descendant died; bubblewrap's PID namespace can.
    const descendants = session.ended && this.sandboxEnv.sandbox?.containsDescendants ? 'terminated' : 'unconfirmed';

    return {
      kind,
      ...(session.ended ? {} : {sessionId: session.id}),
      ...(kind === 'spawn-failed' ? {sandboxFailed: true} : {}),
      ...(!session.sandbox.unsandboxed &&
      kind === 'exited' &&
      (likelySandboxDenied(exitCode, output) ||
        (session.recentLogs ? likelySandboxDenied(exitCode, session.recentLogs.read()) : false))
        ? {sandboxDenied: true}
        : {}),
      exitCode,
      signal: kind === 'exited' ? session.signal : session.stop ? 'SIGTERM' : null,
      output,
      ...(session.snapshots
        ? {
            stdout: session.snapshots.stdout.text(),
            stderr: session.snapshots.stderr.text(),
          }
        : {}),
      ...(session.orphanWarning ? {orphanWarning: session.orphanWarning} : {}),
      omittedBytes,
      // Once a shell yields, even a short or empty window participates in archive redaction.
      ...(session.capture &&
      (omittedBytes ||
        !session.ended ||
        session.yielded ||
        ((kind === 'timeout' || kind === 'cancelled') && readOptimizationFlags().outputFolding))
        ? {capturedOutput: session.capture.result()}
        : {}),
      ...(session.request.verificationRunMarker || session.probe
        ? {
            verificationIdentity: {
              processSessionId: session.id,
              processId: session.pid,
              startedAt: session.start,
              runMarker: session.request.verificationRunMarker,
            },
          }
        : {}),
      durationMs: Date.now() - session.start,
      lifecycle: {
        leader: session.spawnFailed ? 'not-started' : session.exitObserved ? 'exited' : 'unconfirmed',
        stopRequested: !!session.stop,
        output: session.outputClosed ? 'closed' : 'cut-off',
        descendants: session.spawnFailed ? 'not-started' : descendants,
      },
    };
  }

  session(id: string): (CommandSessionInfo & {ownerSessionId: string | undefined}) | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    return {
      cwd: session.request.cwd,
      ownerSessionId: session.request.taskSessionId,
      command: session.request.command,
      tty: session.tty,
      sandbox: {...session.sandbox},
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
      if (interrupt === 'SIGTERM') await this.stop(session, 'signalled');
      else if (interrupt === 'SIGINT' || (!session.tty && chars === '\u0003')) interruptForeground(session);
      else if (chars && !session.ended) sendInput(session, chars);
      return await this.collect(session, yieldTimeMs, signal);
    } finally {
      session.consumingForeground = false;
      session.busy = false;
    }
  }

  async runFilter(request: CommandFilterRequest, signal?: AbortSignal): Promise<CommandFilterOutcome> {
    if (
      this.closed ||
      this.sandboxEnv.invalidWorkspaceReason ||
      workspaceRetargeted(this.sandboxEnv) ||
      request.cwd !== this.sandboxEnv.canonicalWorkspaceRoot ||
      !isAbsolute(request.argv[0]) ||
      (process.platform === 'win32' && !/\.exe$/i.test(request.argv[0]))
    )
      return {kind: 'unavailable'};
    const {sandbox} = request;
    let argv: string[];
    if (sandbox.mode === 'read-only' && !sandbox.unsandboxed) {
      if (!this.sandboxEnv.serviceSandbox || !this.availability().ok) return {kind: 'unavailable'};
      argv = this.sandboxEnv.serviceSandbox.wrap(
        request.argv,
        {
          ...READ_ONLY,
          denyRead: sandbox.denyRead,
          denyWrite: sandbox.denyWrite,
        },
        request.cwd,
        true,
      );
    } else if (sandbox.mode === 'danger-full-access' && sandbox.unsandboxed) {
      argv = request.argv;
    } else {
      return {kind: 'unavailable'};
    }
    let env = this.env(false);
    const path = trustedFormatterPath(request.cwd, env.PATH ?? '');
    if (sandbox.unsandboxed) {
      const {COSMEW_SANDBOX: _marker, ...base} = EXEC_ENV;
      env = {...base, HOME: this.options.home ?? process.env.HOME ?? homedir()};
    }
    env.PATH = path;
    const outcome = await this.filters.run(
      {
        argv: [argv[0]!, ...argv.slice(1)],
        cwd: request.cwd,
        env,
        timeoutMs: 10000,
        maxOutputBytes: 2 * 1024 * 1024,
        filterInput: request.stdin,
      },
      signal,
    );
    signal?.throwIfAborted();
    if (outcome.kind === 'timeout' || outcome.kind === 'oversized') return {kind: outcome.kind};
    if (outcome.kind !== 'exited') return {kind: 'unavailable'};
    if (outcome.exitCode !== 0) return {kind: 'exited', exitCode: outcome.exitCode};
    return outcome.stdout ? {kind: 'ok', stdout: outcome.stdout} : {kind: 'unavailable'};
  }

  /**
   * A language server or similar helper (ADR 0043) inside the same OS sandbox as commands, fixed to
   * read-only and no network; the repository's own binaries may be launched only this way. Refused
   * when the sandbox is unavailable — there is no unsandboxed fallback.
   */
  spawnService(argv: string[], cwd: string, additionalDirectories: readonly string[] = []): ServiceProcess {
    if (!this.availability().ok || !argv.length) throw new FutrynError('UNSUPPORTED');
    const workspace = new WorkspaceRoot(this.sandboxEnv.canonicalWorkspaceRoot);
    const configuredAdditional =
      typeof this.options.additionalDirectories === 'function'
        ? this.options.additionalDirectories()
        : (this.options.additionalDirectories ?? []);
    let directory;
    try {
      directory = workspace.resolve(cwd, [...configuredAdditional, ...additionalDirectories]);
    } catch (error) {
      if (error instanceof WorkspaceDenied) throw new FutrynError('POLICY');
      throw error;
    }
    if (directory.kind !== 'directory' || workspaceRetargeted(this.sandboxEnv)) throw new FutrynError('POLICY');
    // Keep a trusted leader until its group is killed; its PID cannot be reused before cleanup.
    // Descendants that create a new session remain unconfirmed on macOS.
    const supervised = ['/bin/sh', '-c', `trap 'kill -KILL 0' EXIT; "$@"; exit "$?"`, 'futryn-service', ...argv];
    const serviceSandbox =
      directory.root !== this.sandboxEnv.canonicalWorkspaceRoot
        ? {...READ_ONLY, writableRoots: [directory.root]}
        : READ_ONLY;
    const wrapped = this.sandboxEnv.serviceSandbox!.wrap(supervised, serviceSandbox, directory.absolute);
    const child = spawn(wrapped[0]!, wrapped.slice(1), {
      cwd: directory.absolute,
      env: this.env(false),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    this.services.add(child);
    child.stdin!.on('error', () => {});
    child.stderr!.on('data', () => {});
    child.once('exit', () => this.services.delete(child));
    child.once('error', () => this.services.delete(child));
    const kill = () => {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
      setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid!, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }, 2000).unref?.();
    };
    return {
      pid: child.pid,
      write: data => {
        if (child.stdin!.writable) child.stdin!.write(data);
      },
      onData: listener => {
        child.stdout!.on('data', (chunk: Buffer) => listener(new Uint8Array(chunk)));
      },
      onExit: listener => {
        child.once('exit', code => listener(code));
        child.once('error', () => listener(null));
      },
      kill,
    };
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
      ...[...this.sessions.values()].map(session => this.stop(session, 'cancelled')),
    ]);
    this.sessions.clear();
    rmSync(this.sandboxEnv.scratch, {recursive: true, force: true});
  }
}
