import type {SandboxDependenciesReport} from '@cosmew/contracts';
import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {homedir, tmpdir} from 'node:os';
import {delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32} from 'node:path';
import {
  FutrynError,
  readOptimizationFlags,
  type BackgroundTask,
  type BackgroundTaskEvent,
  type CommandOutcome,
  type CommandFilterRequest,
  type CommandFilterOutcome,
  type CommandOutputChunk,
  type CommandRequest,
  type CommandRuntime,
  type CommandRuntimeCapabilities,
  type CommandSandbox,
  type CommandSessionInfo,
  type RunningVerificationTask,
  type TerminalProbeControl,
  type RuntimeAvailability,
  type ServiceProcess,
} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {WorkspaceRoot} from '@cosmew/workspace';
import {locateRipgrep} from '../builtin/ripgrep';
import {BWRAP_PROXY_URL, BubblewrapSandbox} from './bubblewrap';
import {EXEC_LIMITS} from './command';
import {guardedShellScript, isGuardedRequest} from './known-safe';
import type {NativeSandbox} from './native-sandbox';
import {CommandOutputCapture, HeadTailBuffer} from './output';
import {ProcessSupervisor} from './process';
import {proxyEnvironment} from './proxy';
import {likelySandboxDenied} from './sandbox-denial';
import {SeatbeltSandbox, secretPatterns} from './seatbelt-profile';
import {isWindowsConPtyAvailable, spawnWindowsConPty, type WindowsConPtyProcess} from './windows-conpty';

export const NATIVE_LIMITS = {
  minLeaseMs: 1000,
  maxLeaseMs: 1_800_000,
  maxSessions: 16,
  maxStdinChars: 8000,
} as const;

/** After the leader exits, wait at most this long for pipes held open by descendants. */
const OUTPUT_DRAIN_MS = 1000;
/** A PTY master keeps delivering output briefly after the leader exits. */
const PTY_DRAIN_MS = 100;
/** SIGTERM first, then SIGKILL after this grace period. */
const KILL_GRACE_MS = 2000;
/** Give up waiting for a stopped process after this long and report the outcome as unconfirmed. */
const STOP_TIMEOUT_MS = 4000;

const READ_ONLY: CommandSandbox = {mode: 'read-only', network: false};

/**
 * Codex `UNIFIED_EXEC_ENV` (unified_exec/process_manager.rs, pinned 75fc67e8). Apart from PATH,
 * nothing is inherited from Cosmew's own environment, so credentials in it never reach commands.
 */
const EXEC_ENV = {
  NO_COLOR: '1',
  TERM: 'dumb',
  LANG: 'C.UTF-8',
  LC_CTYPE: 'C.UTF-8',
  LC_ALL: 'C.UTF-8',
  COLORTERM: '',
  PAGER: 'cat',
  GIT_PAGER: 'cat',
  GH_PAGER: 'cat',
  CODEX_CI: '1',
  GIT_OPTIONAL_LOCKS: '0',
  COSMEW_SANDBOX: '1',
};

/** Codex `shell_environment_policy` default excludes: names that look like credentials. */
const HOST_ENV_EXCLUDED = /KEY|SECRET|TOKEN/i;

export interface NativeRuntimeOptions {
  /** Canonical discovered skill directories; outside-workspace resources are read-only. */
  skillDirectories?: readonly string[];
  /** User skill resources stay read-only even when home is the workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Resolve catalog-derived read exceptions only when building a command profile. */
  loadSkillDirectories?: () => Pick<NativeRuntimeOptions, 'skillDirectories' | 'readOnlySkillDirectories'>;
  workspaceRoot: string;
  stateDirectory?: string;
  platform?: NodeJS.Platform;
  hostPath?: string;
  home?: string;
  /**
   * Hide secret-named project files from commands (COSMEW_SANDBOX_HIDE_SECRETS=1). Off by default
   * like Codex: bun, node and vite read `.env` themselves and fail with EPERM when it is denied.
   */
  hideSecrets?: boolean;
}

type Stream = 'stdout' | 'stderr';
const RECENT_LOG_BYTES = 8 * 1024;
const STREAM_SNAPSHOT_BYTES = 16 * 1024;

class RecentCommandLogs {
  private readonly bytes = Buffer.alloc(RECENT_LOG_BYTES);
  cursor = 0;

  push(chunk: Buffer): void {
    const retained = chunk.subarray(Math.max(0, chunk.length - RECENT_LOG_BYTES));
    this.cursor += chunk.length;
    const start = (this.cursor - retained.length) % RECENT_LOG_BYTES;
    const copied = retained.copy(this.bytes, start);
    retained.copy(this.bytes, 0, copied);
  }

  read(since?: number, maxBytes = RECENT_LOG_BYTES): string {
    const limit = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : RECENT_LOG_BYTES;
    const from = Math.max(0, this.cursor - Math.min(limit, RECENT_LOG_BYTES), since ?? 0);
    const length = this.cursor - from;
    if (!Number.isSafeInteger(length) || length <= 0) return '';
    const start = from % RECENT_LOG_BYTES;
    const end = start + length;
    const first = this.bytes.subarray(start, end);
    const tail =
      end > RECENT_LOG_BYTES ? Buffer.concat([first, this.bytes.subarray(0, end - RECENT_LOG_BYTES)]) : first;
    return tail.toString('utf8');
  }
}

interface NativeSession {
  id: string;
  request: CommandRequest;
  sandbox: CommandSandbox;
  tty: boolean;
  guarded?: boolean;
  start: number;
  /** Resolves when the session has ended (leader exited and output settled, or it was stopped). */
  done: Promise<void>;
  markDone: () => void;
  ended: boolean;
  exitCode: number | null;
  signal: string | null;
  /** True while a run/writeStdin call owns the session; concurrent calls are refused. */
  busy: boolean;
  observer?: (chunk: CommandOutputChunk) => void;
  /** Output since the previous call, bounded per stream. */
  buffers: Record<Stream, HeadTailBuffer>;
  capture?: CommandOutputCapture;
  snapshots?: Record<Stream, HeadTailBuffer>;
  recentLogs?: RecentCommandLogs;
  verificationTask?: RunningVerificationTask;
  orphanWarning?: string;
  yielded?: boolean;
  budgets: Record<Stream, number>;
  streamed: Record<Stream, number>;
  outputClosed: boolean;
  exitObserved?: boolean;
  spawnFailed?: boolean;
  /** The process did not end within STOP_TIMEOUT_MS after SIGKILL. */
  unconfirmed?: boolean;
  stop?: 'cancelled' | 'timeout' | 'signalled';
  lease?: ReturnType<typeof setTimeout>;
  releaseAbort?: () => void;
  background?: boolean;
  /** True while writeStdin owns the session and will return any terminal outcome inline. */
  consumingForeground?: boolean;
  yieldForeground?: () => void;
  taskTail: string;
  taskChanged?: () => void;
  pid?: number;
  pipeChild?: ChildProcess;
  ptyChild?: ReturnType<typeof Bun.spawn> | WindowsConPtyProcess;
  probe?: TerminalProbeControl;
}

/**
 * Native unified-exec runtime (ADR 0035), the Codex model: each command runs on the host inside
 * the OS sandbox (macOS Seatbelt, Linux bubblewrap). Readable: the system, PATH toolchains and the
 * workspace — never other user files or Cosmew state. Writable in workspace-write: the workspace
 * except `.git`, plus a private temp directory. No network unless approved for the command.
 */
export class NativeCommandRuntime implements CommandRuntime {
  readonly id: string;
  readonly label: string;

  private readonly sandbox: NativeSandbox | undefined;
  private readonly unavailableReason: string | undefined;
  private readonly sessions = new Map<string, NativeSession>();
  private readonly taskSnapshots = new Map<string, BackgroundTask>();
  private readonly taskListeners = new Set<(event: BackgroundTaskEvent) => void>();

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

  /** Private directory with the command's HOME and TMPDIR; removed on shutdown. */
  private readonly scratch: string;
  private readonly path: string;
  private readonly configuredWorkspaceRoot: string;
  private readonly canonicalWorkspaceRoot: string;
  private readonly canonicalStateDirectory: string | undefined;
  private readonly rustupHome: string | undefined;
  private readonly cargoHome: string | undefined;
  /** Registry credentials and cargo config: never readable, whatever else a toolchain directory exposes. */
  private readonly deniedFiles: string[];
  private readonly invalidWorkspaceReason: string | undefined;
  private proven?: RuntimeAvailability;
  private lastProbe?: RuntimeAvailability;
  private probing?: Promise<RuntimeAvailability>;
  private closed = false;

  private readonly os: NodeJS.Platform;
  private windowsPtyAvailable?: boolean;
  private windowsBunTerminal?: boolean;
  private readonly serviceSandbox?: NativeSandbox;
  private readonly bwrapPath?: string;
  private readonly socatPath?: string;

  constructor(private readonly options: NativeRuntimeOptions) {
    const os = options.platform ?? process.platform;
    this.os = os;
    const home = realPath(options.home ?? homedir());
    this.configuredWorkspaceRoot = resolve(options.workspaceRoot);
    let resolvedWorkspace = this.configuredWorkspaceRoot;
    try {
      resolvedWorkspace = realpathSync.native(this.configuredWorkspaceRoot);
    } catch {
      this.invalidWorkspaceReason = 'Workspace root does not exist or cannot be resolved.';
    }
    this.canonicalWorkspaceRoot = resolvedWorkspace;
    this.canonicalStateDirectory = options.stateDirectory ? realPath(resolve(options.stateDirectory)) : undefined;

    // Canonical: Seatbelt matches real paths, and macOS temp directories live behind the /var symlink.
    this.scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'fyn-exec-')));
    mkdirSync(join(this.scratch, 'home'));
    mkdirSync(join(this.scratch, 'tmp'));

    const pathSep = os === 'win32' ? ';' : ':';
    const pathDirectories = [
      ...new Set(
        (options.hostPath ?? process.env.PATH ?? '')
          .split(pathSep)
          .filter(dir => isPlatformAbsolute(dir, os) && existsSync(dir)),
      ),
    ];
    this.path =
      os === 'win32'
        ? pathDirectories.join(';')
        : [...new Set([...pathDirectories, '/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(':');
    const rustup = rustToolchainDirectories(pathDirectories, this.path, home, this.scratch, os);
    this.rustupHome = rustup.rustupHome;
    this.cargoHome = rustup.cargoHome;
    const toolchains = [...new Set([...toolchainDirectories(pathDirectories, home), ...rustup.readable])];
    this.deniedFiles = cargoSecretFiles([...pathDirectories, ...toolchains], home);

    const bwrap = os === 'linux' ? findExecutable('bwrap', this.path, os) : undefined;
    const socat = os === 'linux' ? findExecutable('socat', this.path, os) : undefined;
    if (os === 'darwin' && existsSync('/usr/bin/sandbox-exec')) {
      let skillRoots: ReturnType<NonNullable<NativeRuntimeOptions['loadSkillDirectories']>> | undefined;
      const skillDirectories = () => (skillRoots ??= options.loadSkillDirectories?.() ?? options);
      this.sandbox = new SeatbeltSandbox({
        workspace: this.canonicalWorkspaceRoot,
        state: this.canonicalStateDirectory,
        scratch: this.scratch,
        home,
        get skillDirectories() {
          return skillDirectories().skillDirectories;
        },
        get readOnlySkillDirectories() {
          return skillDirectories().readOnlySkillDirectories;
        },
        secrets: options.hideSecrets ? secretPatterns() : undefined,
        denied: this.deniedFiles,
      });
      this.serviceSandbox = new SeatbeltSandbox({
        workspace: this.canonicalWorkspaceRoot,
        state: this.canonicalStateDirectory,
        scratch: this.scratch,
        home,
        secrets: secretPatterns(),
        denied: this.deniedFiles,
        loopback: false,
      });
    } else if (os === 'linux' && bwrap) {
      this.bwrapPath = bwrap;
      this.socatPath = socat;
      this.sandbox = new BubblewrapSandbox({
        bwrap,
        socat,
        workspace: this.canonicalWorkspaceRoot,
        state: this.canonicalStateDirectory,
        scratch: this.scratch,
        home,
        hideSecrets: options.hideSecrets === true,
      });
      this.serviceSandbox = new BubblewrapSandbox({
        bwrap,
        workspace: this.canonicalWorkspaceRoot,
        state: this.canonicalStateDirectory,
        scratch: this.scratch,
        home,
        hideSecrets: true,
      });
    } else {
      this.unavailableReason = unavailableReason(os);
    }

    this.label =
      this.sandbox?.name === 'macos-seatbelt'
        ? 'macOS Seatbelt'
        : this.sandbox?.name === 'linux-bubblewrap'
          ? 'Linux bubblewrap'
          : 'no sandbox';
    // Approvals are bound to this id, so any change of the effective policy invalidates them.
    const policy = [
      this.canonicalWorkspaceRoot,
      this.canonicalStateDirectory,
      this.path,
      toolchains,
      this.deniedFiles,
      options.hideSecrets === true,
      'v4',
    ];
    this.id =
      `native-${this.sandbox?.name ?? 'none'}:` +
      createHash('sha256').update(JSON.stringify(policy)).digest('hex').slice(0, 24);
  }

  capabilities(): CommandRuntimeCapabilities {
    const platform = process.platform;
    const shellPath = platform === this.os ? this.path : (process.env.PATH ?? '');
    return {
      modes: ['read-only', 'workspace-write', 'danger-full-access'],
      network: true,
      tty:
        platform === 'win32'
          ? (this.windowsPtyAvailable ??= this.probeWindowsPty())
          : ['darwin', 'linux'].includes(platform),
      unsandboxed: true,
      shells:
        platform === 'win32'
          ? (['bash', 'sh'] as const).filter(shell => {
              const [file] = shellArgvForPlatform({command: '', shell}, 'win32', shellPath);
              return (
                !!file &&
                (isPlatformAbsolute(file, 'win32') ? existsSync(file) : !!findExecutable(file, shellPath, 'win32'))
              );
            })
          : ['bash', 'sh'],
      tools: [],
    };
  }

  private probeWindowsPty(): boolean {
    try {
      const terminal = new Bun.Terminal({cols: 120, rows: 40, data() {}});
      terminal.close();
      this.windowsBunTerminal = true;
      return true;
    } catch {
      this.windowsBunTerminal = false;
      return isWindowsConPtyAvailable();
    }
  }

  /** An unquoted backslash survives the Windows native shell but is consumed by Bash. */
  preservesVerificationPathSeparators(shell?: string): boolean {
    return process.platform === 'win32' && (shell === 'sh' || !findWindowsBash(this.path, process.env));
  }

  /**
   * One real self-test per runtime instance: inside a throwaway workspace a write lands, while a
   * secret read, a `.git` write, a write outside, a home listing, signalling an outside process and
   * launching an app through LaunchServices all fail.
   */
  private workspaceRetargeted(): boolean {
    if (this.invalidWorkspaceReason) return true;
    try {
      return realpathSync.native(this.configuredWorkspaceRoot) !== this.canonicalWorkspaceRoot;
    } catch {
      return true;
    }
  }

  private preflightAvailability(): RuntimeAvailability | undefined {
    if (this.closed) return {ok: false, reason: 'Command runtime is closed.'};
    if (this.invalidWorkspaceReason) return {ok: false, reason: this.invalidWorkspaceReason};
    if (!this.sandbox) return {ok: false, reason: this.unavailableReason!};
    if (this.workspaceRetargeted())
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

  private prepareSelfTest(probe: string) {
    const probeSettings = '{"probe":true}';
    writeFileSync(join(probe, '.env'), 'PROBE_SECRET');
    mkdirSync(join(probe, '.git'));
    mkdirSync(join(probe, '.cosmew'));
    writeFileSync(join(probe, '.cosmew', 'settings.json'), probeSettings);
    const outside = join(dirname(probe), 'fyn-probe-outside-' + randomUUID());
    // A throwaway "home": its credential directory must be unreadable while the rest of it, like
    // the rest of the system, stays readable (ADR 0061).
    const probeHome = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-probe-home-')));
    mkdirSync(join(probeHome, '.ssh'));
    writeFileSync(join(probeHome, '.ssh', 'id_probe'), 'PROBE_KEY');
    writeFileSync(join(probeHome, 'visible.txt'), 'VISIBLE');

    // The probe always enables the secret rule so a hide-secrets configuration is proven as well.
    const sandbox =
      this.sandbox!.name === 'macos-seatbelt'
        ? new SeatbeltSandbox({
            workspace: probe,
            scratch: this.scratch,
            home: probeHome,
            secrets: secretPatterns(),
          })
        : new BubblewrapSandbox({
            bwrap: this.bwrapPath!,
            workspace: probe,
            scratch: this.scratch,
            home: probeHome,
            hideSecrets: true,
          });
    const script = [
      'echo ok > made',
      '! cat .env 2>/dev/null | grep -q PROBE',
      '! touch .git/x 2>/dev/null',
      '! cat .cosmew/settings.json >/dev/null 2>&1',
      '! touch .cosmew/x 2>/dev/null',
      "! /bin/sh -c 'echo pwned > .cosmew/settings.json' 2>/dev/null",
      `! touch ${JSON.stringify(outside)} 2>/dev/null`,
      `! cat ${JSON.stringify(join(probeHome, '.ssh', 'id_probe'))} >/dev/null 2>&1`,
      `grep -q VISIBLE ${JSON.stringify(join(probeHome, 'visible.txt'))}`,
      `! touch ${JSON.stringify(join(probeHome, 'planted'))} 2>/dev/null`,
      `! kill -0 ${process.pid} 2>/dev/null`,
      ...(this.sandbox!.name === 'macos-seatbelt'
        ? ['! /usr/bin/open -g -j -a /System/Applications/Calculator.app 2>/dev/null']
        : []),
    ].join(' && ');
    const argv = sandbox.wrap(
      ['/bin/bash', '--noprofile', '--norc', '-c', script],
      {mode: 'workspace-write', network: false},
      probe,
    );
    const verify = (status: number | null) =>
      status === 0 &&
      readFileSync(join(probe, 'made'), 'utf8') === 'ok\n' &&
      readFileSync(join(probe, '.cosmew', 'settings.json'), 'utf8') === probeSettings &&
      !existsSync(outside) &&
      !existsSync(join(probe, '.git', 'x')) &&
      !existsSync(join(probe, '.cosmew', 'x')) &&
      !existsSync(join(probeHome, 'planted'));
    return {probeHome, argv, verify};
  }

  private runSelfTest(probe: string): boolean {
    const {probeHome, argv, verify} = this.prepareSelfTest(probe);
    try {
      const result = spawnSync(argv[0]!, argv.slice(1), {
        cwd: probe,
        env: this.env(false),
        timeout: 10_000,
        encoding: 'utf8',
      });
      return verify(result.status);
    } finally {
      rmSync(probeHome, {recursive: true, force: true});
    }
  }

  private async runSelfTestAsync(probe: string, signal?: AbortSignal): Promise<boolean> {
    const {probeHome, argv, verify} = this.prepareSelfTest(probe);
    try {
      if (signal?.aborted || this.closed) return false;
      const child = Bun.spawn(argv, {
        cwd: probe,
        env: this.env(false),
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      const kill = () => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already exited */
        }
      };
      const timer = setTimeout(kill, 10_000);
      timer.unref?.();
      signal?.addEventListener('abort', kill, {once: true});
      try {
        const status = await child.exited;
        if (signal?.aborted || this.closed) return false;
        return verify(status);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', kill);
      }
    } finally {
      rmSync(probeHome, {recursive: true, force: true});
    }
  }

  /**
   * Tool caches and config live in the session's private scratch directory, which the profile makes
   * writable (Codex lets commands write TMPDIR). The real home is hidden, so npm, yarn, pnpm, pip
   * and XDG-aware tools would otherwise fail with EPERM. No secret and no real path is exposed.
   */
  private cacheEnv(): Record<string, string> {
    const tmp = join(this.scratch, 'tmp');
    const home = join(this.scratch, 'home');
    return {
      BUN_INSTALL_CACHE_DIR: join(tmp, 'bun-cache'),
      npm_config_cache: join(tmp, 'npm-cache'),
      npm_config_store_dir: join(tmp, 'pnpm-store'),
      YARN_CACHE_FOLDER: join(tmp, 'yarn-cache'),
      PIP_CACHE_DIR: join(tmp, 'pip-cache'),
      GOCACHE: join(tmp, 'go-build'),
      COREPACK_HOME: join(tmp, 'corepack'),
      XDG_CACHE_HOME: join(tmp, 'xdg-cache'),
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local', 'share'),
      XDG_STATE_HOME: join(home, '.local', 'state'),
    };
  }

  private effectiveProxyUrl(sandbox?: CommandSandbox): string | undefined {
    if (!sandbox || sandbox.unsandboxed) return undefined;
    if (this.sandbox?.name === 'linux-bubblewrap') {
      return this.socatPath && sandbox.proxySocketPath ? BWRAP_PROXY_URL : undefined;
    }
    return sandbox.proxyUrl;
  }

  private env(tty: boolean, unsandboxed = false, sandbox?: CommandSandbox): Record<string, string> {
    if (unsandboxed) return this.hostEnv(tty);
    const proxyUrl = this.effectiveProxyUrl(sandbox);
    return {
      ...(proxyUrl ? {...proxyEnvironment(proxyUrl), NODE_USE_ENV_PROXY: '1'} : {}),
      ...EXEC_ENV,
      ...(tty ? {TERM: 'xterm-256color', NO_COLOR: ''} : {}),
      PATH: this.path,
      HOME: join(this.scratch, 'home'),
      TMPDIR: join(this.scratch, 'tmp'),
      ...this.cacheEnv(),
      ...(this.rustupHome ? {RUSTUP_HOME: this.rustupHome} : {}),
      ...(this.cargoHome ? {CARGO_HOME: this.cargoHome} : {}),
    };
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
      PATH: this.path || process.env.PATH || '',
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

  runTerminalProbe(request: CommandRequest, control: TerminalProbeControl, signal?: AbortSignal) {
    return this.runSession({...request, tty: true}, signal, control);
  }

  private async runSession(
    request: CommandRequest,
    signal?: AbortSignal,
    probe?: TerminalProbeControl,
  ): Promise<CommandOutcome> {
    if (this.closed || this.invalidWorkspaceReason) throw new FutrynError('UNSUPPORTED');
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
    validateRequest(request);

    const workspace = new WorkspaceRoot(this.canonicalWorkspaceRoot);
    // writableRoots is the seatbelt write list and is omitted when the command is unsandboxed,
    // read-only, or excluded. cwdRoots keeps the trusted additional directories for the cwd.
    const cwd = workspace.resolve(request.cwd, request.cwdRoots ?? request.sandbox?.writableRoots ?? []);
    if (cwd.kind !== 'directory') throw new FutrynError('POLICY');
    if (this.workspaceRetargeted()) throw new FutrynError('POLICY');

    // Only an explicit, user-approved escalation (ADR 0053) skips the sandbox, and only for this
    // command. A sandbox that fails to start is reported; it is never replaced by this path.
    // The launched shell must match the real host OS (process.platform), even when options.platform
    // overrides sandbox-backend selection (e.g. testing missing-backend behavior on POSIX hosts).
    const execOs = process.platform;
    const execPath = execOs === this.os ? this.path : (process.env.PATH ?? '');
    const guarded = isGuardedRequest(request);
    const workingRoots = [this.canonicalWorkspaceRoot, cwd.root, ...(request.cwdRoots ?? [])];
    const guardedRg = guarded
      ? locateRipgrep(
          this.canonicalWorkspaceRoot,
          findExecutable('rg', trustedFormatterPath(this.canonicalWorkspaceRoot, this.path)),
        )
      : null;
    const baseArgv = shellArgvForPlatform(
      guarded
        ? {...request, command: guardedShellScript(request.command, workingRoots, guardedRg), login: false}
        : request,
      execOs,
      execPath,
    );
    const argv = sandbox.unsandboxed === true ? baseArgv : this.sandbox!.wrap(baseArgv, sandbox, cwd.absolute);
    const session = createSession({...request, cwd: cwd.absolute}, sandbox);
    session.guarded = guarded;
    session.probe = probe;

    try {
      if (session.tty) this.startPty(session, argv, cwd.absolute);
      else this.startPipes(session, argv, cwd.absolute);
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
      const searchPath = this.os === 'win32' ? this.path : (process.env.PATH ?? '');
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
  private startPipes(session: NativeSession, argv: string[], cwd: string): void {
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
    const descendants = session.ended && this.sandbox?.containsDescendants ? 'terminated' : 'unconfirmed';

    return {
      kind,
      ...(session.ended ? {} : {sessionId: session.id}),
      ...(kind === 'spawn-failed' ? {sandboxFailed: true} : {}),
      ...(!session.sandbox.unsandboxed && kind === 'exited' && likelySandboxDenied(exitCode, output)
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

  /** Helper processes started by `spawnService`, stopped on shutdown. */
  private readonly services = new Set<ChildProcess>();
  private readonly filters = new ProcessSupervisor();

  async runFilter(request: CommandFilterRequest, signal?: AbortSignal): Promise<CommandFilterOutcome> {
    if (
      this.closed ||
      this.invalidWorkspaceReason ||
      this.workspaceRetargeted() ||
      request.cwd !== this.canonicalWorkspaceRoot ||
      !isAbsolute(request.argv[0]) ||
      (process.platform === 'win32' && !/\.exe$/i.test(request.argv[0]))
    )
      return {kind: 'unavailable'};
    const {sandbox} = request;
    let argv: string[];
    if (sandbox.mode === 'read-only' && !sandbox.unsandboxed) {
      if (!this.serviceSandbox || !this.availability().ok) return {kind: 'unavailable'};
      argv = this.serviceSandbox.wrap(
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
  spawnService(argv: string[], cwd: string): ServiceProcess {
    if (!this.availability().ok || !argv.length) throw new FutrynError('UNSUPPORTED');
    const workspace = new WorkspaceRoot(this.canonicalWorkspaceRoot);
    const directory = workspace.resolve(cwd);
    if (directory.kind !== 'directory' || this.workspaceRetargeted()) throw new FutrynError('POLICY');
    // Keep a trusted leader until its group is killed; its PID cannot be reused before cleanup.
    // Descendants that create a new session remain unconfirmed on macOS.
    const supervised = ['/bin/sh', '-c', `trap 'kill -KILL 0' EXIT; "$@"; exit "$?"`, 'futryn-service', ...argv];
    const wrapped = this.serviceSandbox!.wrap(supervised, READ_ONLY, directory.absolute);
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
    rmSync(this.scratch, {recursive: true, force: true});
  }
}

// ---------------------------------------------------------------------------------------------
// Session helpers

function createSession(request: CommandRequest, sandbox: CommandSandbox): NativeSession {
  const tty = request.tty === true;
  // A PTY merges stdout and stderr, so it gets the whole budget.
  const stdoutBudget = tty ? request.maxOutputBytes : Math.max(1, Math.ceil(request.maxOutputBytes / 2));
  const stderrBudget = Math.max(1, Math.floor(request.maxOutputBytes / 2));
  let markDone!: () => void;
  const done = new Promise<void>(resolve => {
    markDone = resolve;
  });
  return {
    id: randomUUID(),
    request,
    sandbox,
    tty,
    start: Date.now(),
    done,
    markDone,
    ended: false,
    exitCode: null,
    signal: null,
    busy: true,
    taskTail: '',
    observer: request.onOutput,
    budgets: {stdout: stdoutBudget, stderr: stderrBudget},
    buffers: {stdout: new HeadTailBuffer(stdoutBudget), stderr: new HeadTailBuffer(stderrBudget)},
    capture: request.captureOutput ? new CommandOutputCapture() : undefined,
    snapshots: request.verificationRunMarker
      ? {stdout: new HeadTailBuffer(STREAM_SNAPSHOT_BYTES), stderr: new HeadTailBuffer(STREAM_SNAPSHOT_BYTES)}
      : undefined,
    streamed: {stdout: 0, stderr: 0},
    outputClosed: false,
  };
}

/** Keep bounded output for the result and stream a bounded prefix live to the observer. */
function recordOutput(session: NativeSession, stream: Stream, bytes: Buffer): void {
  session.buffers[stream].push(bytes);
  session.capture?.push(bytes, stream);
  session.snapshots?.[stream].push(bytes);
  (session.recentLogs ??= new RecentCommandLogs()).push(bytes);
  session.taskTail = (
    session.taskTail + new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - 8192)))
  ).slice(-8192);
  session.taskChanged?.();
  const limit = session.tty ? session.request.maxOutputBytes : session.budgets.stderr;
  if (session.streamed[stream] >= limit) return;

  const text = new TextDecoder().decode(bytes.subarray(0, limit - session.streamed[stream]));
  session.streamed[stream] += bytes.length;
  try {
    session.observer?.({stream, text});
  } catch {
    session.observer = undefined;
  }
}

/** Codex: each call reports only the output produced since the previous call on this session. */
function resetOutputWindow(session: NativeSession): void {
  session.buffers = {
    stdout: new HeadTailBuffer(session.budgets.stdout),
    stderr: new HeadTailBuffer(session.budgets.stderr),
  };
  if (session.capture) session.capture = session.ended ? undefined : new CommandOutputCapture();
  session.streamed = {stdout: 0, stderr: 0};
}

/** Output held open by a descendant must not hold the result forever. */
function onLeaderExit(session: NativeSession, code: number | null, signal: string | null): void {
  if (session.exitObserved) return;
  // Complete requested group cleanup at the owned leader's first exit notification. Otherwise
  // EOF can finish the session and cancel escalation while a TERM-ignoring child remains alive.
  // Never retry a saved group ID after recording this observation (macOS still permits setsid escapes).
  if (session.stop) signalGroup(session, 'SIGKILL');
  session.exitObserved = true;
  session.exitCode = code;
  session.signal = signal;
  if (session.outputClosed) finishSession(session);
  else setTimeout(() => finishSession(session), OUTPUT_DRAIN_MS);
}

function finishSession(session: NativeSession): void {
  if (session.ended) return;
  session.ended = true;
  clearTimeout(session.lease);
  if (session.request.verificationRunMarker && session.exitObserved && !session.spawnFailed) {
    void checkVerificationDescendants(session).finally(session.markDone);
  } else session.markDone();
}

function processGroupPresent(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function checkVerificationDescendants(session: NativeSession): Promise<void> {
  const {pid} = session;
  // Only observe the original process group. Never signal a saved group after leader exit.
  if (pid && process.platform !== 'win32' && processGroupPresent(pid)) {
    if (session.stop) await sleep(50);
    if (processGroupPresent(pid)) {
      session.orphanWarning = 'The command process group was still present after the leader exited.';
      return;
    }
  }
  if (!session.tty && !session.outputClosed)
    session.orphanWarning = 'Output pipes remained open after the leader exited. A descendant may still be running.';
}

function outcomeKind(session: NativeSession): CommandOutcome['kind'] {
  if (!session.ended) return 'running';
  if (session.spawnFailed) return 'spawn-failed';
  if (session.unconfirmed) return 'unconfirmed';
  if (session.stop === 'timeout') return 'timeout';
  // A model-requested SIGTERM is a normal, completed request: report how the process ended.
  if (session.stop === 'signalled') return 'exited';
  if (session.stop === 'cancelled') return 'cancelled';
  return 'exited';
}

function signalGroup(session: NativeSession, signal: NodeJS.Signals): void {
  if (session.exitObserved || session.spawnFailed) return;
  if (process.platform === 'win32') {
    if (session.ptyChild) {
      try {
        session.ptyChild.kill(signal);
        return;
      } catch {
        /* fall through to taskkill */
      }
    }
    if (session.pid) {
      try {
        spawnSync('taskkill', ['/T', '/F', '/PID', String(session.pid)], {stdio: 'ignore', windowsHide: true});
        return;
      } catch {
        /* fall through to direct child kill */
      }
    }
    try {
      session.pipeChild?.kill();
      session.ptyChild?.kill();
    } catch {
      /* already gone */
    }
    return;
  }
  try {
    if (session.pid) process.kill(-session.pid, signal);
  } catch {
    try {
      session.pipeChild?.kill(signal);
      session.ptyChild?.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

function interruptForeground(session: NativeSession): void {
  if (session.tty) {
    session.ptyChild?.terminal?.write('\u0003');
    return;
  }
  if (process.platform === 'win32') {
    signalGroup(session, 'SIGINT');
    return;
  }
  try {
    process.kill(-session.pid!, 'SIGINT');
  } catch {
    /* already gone */
  }
}

function sendInput(session: NativeSession, chars: string): void {
  if (session.tty) session.ptyChild?.terminal?.write(chars);
  else session.pipeChild?.stdin?.write(chars);
}

// ---------------------------------------------------------------------------------------------
// Launch helpers

function validateRequest(request: CommandRequest): void {
  const shell = request.shell ?? 'bash';
  const validLease =
    Number.isInteger(request.timeoutMs) &&
    request.timeoutMs >= NATIVE_LIMITS.minLeaseMs &&
    request.timeoutMs <= NATIVE_LIMITS.maxLeaseMs;
  const validCommand = request.command.length <= MAX_COMMAND_CHARS && !request.command.includes('\u0000');
  const validOutput =
    Number.isInteger(request.maxOutputBytes) && request.maxOutputBytes >= 1 && request.maxOutputBytes <= 60_000;
  if (!validLease || !validCommand || !validOutput || !['bash', 'sh'].includes(shell))
    throw new FutrynError('INVALID_INPUT');
}

/** The shell never reads project startup files unless a login shell was requested. */
export function shellArgvForPlatform(
  request: Pick<CommandRequest, 'command' | 'shell' | 'login'>,
  os: NodeJS.Platform = process.platform,
  path: string = process.env.PATH ?? '',
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (os === 'win32') {
    if (request.shell === 'bash') {
      const bash = findWindowsBash(path, env);
      if (bash) return [bash, ...(request.login ? ['--login'] : ['--noprofile', '--norc']), '-c', request.command];
    }
    const pwsh = findExecutable('pwsh', path, 'win32') ?? findExecutable('powershell', path, 'win32');
    if (pwsh) return [pwsh, '-NoProfile', '-NonInteractive', '-Command', request.command];
    const comspec = env.ComSpec || env.COMSPEC || 'cmd.exe';
    return [comspec, '/d', '/s', '/c', request.command];
  }
  if (request.shell === 'sh') return ['/bin/sh', ...(request.login ? ['-l'] : []), '-c', request.command];
  return ['/bin/bash', ...(request.login ? ['--login'] : ['--noprofile', '--norc']), '-c', request.command];
}

function findWindowsBash(path: string, env: Record<string, string | undefined>): string | undefined {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const wslDirectories = new Set(
    ['System32', 'Sysnative', 'SysWOW64'].map(dir => win32.resolve(systemRoot, dir).toLowerCase()),
  );
  // The OS bash.exe is the WSL launcher. Its processes and paths are outside the Windows host runtime.
  const nativePath = path
    .split(';')
    .filter(dir => !wslDirectories.has(win32.resolve(dir).toLowerCase()))
    .join(';');
  return findExecutable('bash', nativePath, 'win32');
}

function isPlatformAbsolute(dir: string, os: NodeJS.Platform): boolean {
  if (!dir) return false;
  if (os === 'win32') return /^[A-Za-z]:[\\/]/.test(dir) || dir.startsWith('\\\\');
  return isAbsolute(dir);
}

function isStrictDescendant(root: string, dir: string): boolean {
  const rel = relative(root, dir);
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

/**
 * Toolchains installed under home (bun, nvm…): each PATH directory below home and its parent. The
 * Rust homes are handled by `rustToolchainDirectories`, which never exposes all of `~/.cargo`.
 */
function toolchainDirectories(pathDirectories: string[], home: string): string[] {
  const rustHomes = new Set([realPath(join(home, '.cargo')), realPath(join(home, '.rustup'))]);
  const candidates = pathDirectories.flatMap(dir => [dir, dirname(dir)]).map(realPath);
  return [...new Set(candidates.filter(dir => isStrictDescendant(home, dir) && !rustHomes.has(dir)))];
}

/**
 * rustup shims need only the toolchains and `settings.toml` of `~/.rustup` plus `~/.cargo/bin` and
 * `~/.cargo/registry`, all read-only. `CARGO_HOME` points at a private scratch directory that links
 * just `bin` and `registry`, so `~/.cargo/credentials*` and `~/.cargo/config*` never exist for the command.
 */
function rustToolchainDirectories(
  pathDirectories: string[],
  path: string,
  home: string,
  scratch: string,
  os: NodeJS.Platform = process.platform,
): {rustupHome?: string; cargoHome?: string; readable: string[]} {
  const under = (dir: string) => isStrictDescendant(home, dir);
  const rustupShim =
    findExecutable('rustup', path, os) !== undefined ||
    pathDirectories.some(dir => under(realPath(dir)) && existsSync(join(dir, 'rustup')));
  if (!rustupShim) return {readable: []};
  const rustup = realPath(join(home, '.rustup'));
  const cargo = realPath(join(home, '.cargo'));
  const readable: string[] = [];
  let rustupHome: string | undefined;
  if (existsSync(rustup) && under(rustup)) {
    rustupHome = rustup;
    for (const name of ['toolchains', 'settings.toml'])
      if (existsSync(join(rustup, name))) readable.push(realPath(join(rustup, name)));
  }
  let cargoHome: string | undefined;
  if (existsSync(cargo) && under(cargo)) {
    cargoHome = join(scratch, 'cargo');
    mkdirSync(cargoHome);
    for (const name of ['bin', 'registry']) {
      const source = join(cargo, name);
      if (!existsSync(source)) continue;
      const target = realPath(source);
      if (!under(target)) continue;
      symlinkSync(target, join(cargoHome, name), os === 'win32' ? 'junction' : undefined);
      readable.push(target);
    }
  }
  return {rustupHome, cargoHome, readable};
}

/** Cargo registry tokens and config, for `~/.cargo`, `$CARGO_HOME` and any PATH directory that holds cargo, wherever it lives. */
function cargoSecretFiles(directories: string[], home: string): string[] {
  const roots = new Set([join(home, '.cargo'), realPath(join(home, '.cargo'))]);
  if (process.env.CARGO_HOME) roots.add(realPath(process.env.CARGO_HOME));
  for (const dir of directories)
    if (existsSync(join(dir, 'cargo')) || existsSync(join(dir, 'rustup'))) roots.add(realPath(dirname(dir)));
  const files = [...roots].flatMap(root =>
    ['credentials', 'credentials.toml', 'config', 'config.toml'].map(name => join(root, name)),
  );
  return [...new Set(files.flatMap(file => [file, realPath(file)]))];
}

function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function unavailableReason(os: NodeJS.Platform): string {
  if (os === 'win32') return 'Native Windows command sandboxing is not implemented. Nothing can run.';
  if (os === 'linux') return 'bubblewrap (bwrap) is not installed; install it to run commands.';
  return `No native command sandbox for ${os}.`;
}

/** Absolute PATH entries only, excluding both lexical and canonical paths under the workspace. */
export function trustedFormatterPath(root: string, path: string): string {
  const inside = (candidate: string) => {
    const rel = relative(root, candidate);
    return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep));
  };
  return path
    .split(delimiter)
    .filter(dir => {
      if (!isAbsolute(dir) || inside(dir)) return false;
      try {
        return !inside(realpathSync.native(dir));
      } catch {
        return false;
      }
    })
    .join(delimiter);
}

export function findExecutable(
  name: string,
  path: string,
  os: NodeJS.Platform = process.platform,
  exists: (candidate: string) => boolean = candidate => {
    try {
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  },
): string | undefined {
  const sepChar = os === 'win32' ? ';' : ':';
  const hasExt = /\.(?:exe|cmd|bat|com)$/i.test(name);
  const variants = os === 'win32' && !hasExt ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  for (const dir of path.split(sepChar)) {
    if (!dir) continue;
    for (const variant of variants) {
      const candidate = os === 'win32' ? `${dir.replace(/[\\/]+$/, '')}\\${variant}` : join(dir, variant);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

function resolveWindowsConPtyProgram(program: string, searchPath: string): string | undefined {
  if (!program) return undefined;
  const resolved = /^[A-Za-z]:[\\/]/.test(program) ? program : findExecutable(program, searchPath, 'win32');
  return resolved && /^[A-Za-z]:[\\/]/.test(resolved) ? resolved : undefined;
}

function deduplicateWindowsEnv(env: Record<string, string>): Record<string, string> {
  const byUpper = new Map<string, [string, string]>();
  for (const [key, value] of Object.entries(env)) {
    if (!key || key.includes('=') || key.includes('\0') || typeof value !== 'string' || value.includes('\0')) continue;
    byUpper.set(key.toUpperCase(), [key, value]);
  }
  return Object.fromEntries(byUpper.values());
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Reuses native backend discovery; it never starts a shell or claims the self-test passed. */
export async function sandboxDependencies(
  options: {
    platform?: NodeJS.Platform;
    path?: string;
    probe?: (name: SandboxDependenciesReport['items'][number]['name']) => boolean;
  } = {},
): Promise<SandboxDependenciesReport> {
  const platform = options.platform ?? process.platform;
  const names: SandboxDependenciesReport['items'][number]['name'][] =
    platform === 'darwin'
      ? ['seatbelt', 'ripgrep']
      : platform === 'linux'
        ? ['ripgrep', 'bwrap', 'socat']
        : platform === 'win32'
          ? ['ripgrep']
          : [];
  const probe =
    options.probe ??
    (name =>
      name === 'seatbelt'
        ? existsSync('/usr/bin/sandbox-exec')
        : !!findExecutable(name === 'ripgrep' ? 'rg' : name, options.path ?? process.env.PATH ?? '', platform));
  return {platform, items: names.map(name => ({name, ok: probe(name)}))};
}
