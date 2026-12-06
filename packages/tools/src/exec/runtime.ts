import {NativeCommandRuntime, type NativeRuntimeOptions} from './native';
import {createHash} from 'node:crypto';
import {existsSync, realpathSync, statSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {SECRET_FILE_EXCEPTIONS, SECRET_FILE_RULES} from '@cosmew/security';
import {ProcessSupervisor} from './process';
import {CommandOutputCapture} from './output';
import {
  readOptimizationFlags,
  type CommandRequest,
  type CommandOutcome,
  type CommandRuntime,
  type RuntimeAvailability,
} from '@cosmew/contracts';

/** Used on platforms without a tested sandbox: the tool is never offered and nothing runs. */
export class UnsupportedRuntime implements CommandRuntime {
  readonly id = 'unsupported';
  readonly label = 'no sandbox available';
  constructor(private readonly reason: string) {}
  availability(): RuntimeAvailability {
    return {ok: false, reason: this.reason};
  }
  async run(): Promise<CommandOutcome> {
    throw new Error('UnsupportedRuntime.run must not be called');
  }
}

/** Case-insensitive SBPL regex fragment for a literal file-name piece. */
const ci = (text: string) =>
  [...text]
    .map(ch =>
      /[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : /[.*+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch,
    )
    .join('');

/** SBPL regexes over absolute paths for every secret-looking file name of the read policy. */
export function secretPathRegexes(): {deny: string[]; except: string[]} {
  const deny = SECRET_FILE_RULES.map(rule =>
    rule.match === 'exact'
      ? `/${ci(rule.value)}$`
      : rule.match === 'prefix'
        ? `/${ci(rule.value)}[^/]${rule.value.endsWith('.') ? '+' : '*'}$`
        : `${ci(rule.value)}$`,
  );
  return {deny, except: SECRET_FILE_EXCEPTIONS.map(name => `/${ci(name)}$`)};
}

const SYSTEM_READ = ['/usr', '/bin', '/sbin', '/System', '/Library/Apple', '/private/etc', '/private/var/db/timezone'];
const SYSTEM_EXEC_MAPS = ['/usr/lib', '/System/Library', '/Library/Apple'];
const MAX_EXTRA_DYLIBS = 32;

function isSystemExecPath(candidate: string): boolean {
  return SYSTEM_EXEC_MAPS.some(prefix => candidate === prefix || candidate.startsWith(`${prefix}/`));
}

/** Resolve non-system Mach-O shared libraries loaded by whitelisted `extraExecutables`. */
function collectExtraDylibs(
  executables: readonly {link: string; real: string}[],
  platform: NodeJS.Platform,
): {link: string; real: string}[] {
  if (platform !== 'darwin' || executables.length === 0 || !existsSync('/usr/bin/otool')) return [];
  const queue = executables.map(exe => exe.real);
  const visitedTargets = new Set(queue);
  const seenPairs = new Set<string>();
  const results: {link: string; real: string}[] = [];

  while (queue.length > 0 && results.length < MAX_EXTRA_DYLIBS) {
    const target = queue.shift()!;
    const out = spawnSync('/usr/bin/otool', ['-L', target], {encoding: 'utf8', timeout: 2000});
    if (out.status !== 0 || !out.stdout) continue;
    const lines = out.stdout.split('\n').slice(1);
    for (const line of lines) {
      if (results.length >= MAX_EXTRA_DYLIBS) break;
      const trimmed = line.trimStart();
      const idx = trimmed.indexOf(' (');
      const candidate = idx > 0 ? trimmed.slice(0, idx) : trimmed.trim();
      if (!candidate.startsWith('/') || isSystemExecPath(candidate)) continue;
      try {
        if (!statSync(candidate).isFile()) continue;
        const real = realpathSync.native(candidate);
        const pairKey = `${candidate}\0${real}`;
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          results.push({link: candidate, real});
        }
        if (!visitedTargets.has(real)) {
          visitedTargets.add(real);
          queue.push(real);
        }
      } catch {
        /* ignore unreadable or missing dylib paths */
      }
    }
  }
  return results;
}

export interface SeatbeltOptions {
  skillDirectories?: readonly string[];
  /** User skill resources stay read-only even when home is the workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Canonical workspace root; the only user tree the command may read. */
  workspaceRoot: string;
  /** Cosmew's state directory; always denied, even if it lies inside the workspace. */
  stateDirectory?: string;
  /** Extra programs (by name, looked up on the host PATH) the sandbox may execute, e.g. `rg`. */
  extraExecutables?: string[];
  /** Override for tests; production always uses the system binary, never PATH. */
  sandboxExec?: string;
  platform?: NodeJS.Platform;
  hostPath?: string;
}

/**
 * macOS Seatbelt runtime (ADR 0022), modelled on Codex's `sandbox-exec` launcher: deny by default,
 * read-only, no network, reads limited to system locations, the workspace and named executables;
 * Cosmew state, `.git` internals and secret-looking files are denied. The shell is
 * `bash --noprofile --norc` with a fixed environment, so project files cannot inject startup code.
 */
export class SeatbeltRuntime implements CommandRuntime {
  private readonly supervisor = new ProcessSupervisor();
  readonly id: string;
  readonly label = 'macOS Seatbelt · read-only · no network';
  private readonly profile: string;
  private readonly params: string[];
  private readonly path: string;
  private readonly sandboxExec: string;
  private probed: RuntimeAvailability | undefined;

  constructor(private readonly options: SeatbeltOptions) {
    this.sandboxExec = options.sandboxExec ?? '/usr/bin/sandbox-exec';
    const executables = (options.extraExecutables ?? []).flatMap(name => {
      for (const dir of (options.hostPath ?? process.env.PATH ?? '').split(delimiter)) {
        const candidate = join(dir, name);
        try {
          if (dir && statSync(candidate).isFile()) return [{link: candidate, real: realpathSync.native(candidate)}];
        } catch {
          /* next */
        }
      }
      return [];
    });
    const sharedLibraries = collectExtraDylibs(executables, options.platform ?? process.platform);
    const {deny, except} = secretPathRegexes();
    const lines = [
      '(version 1)',
      '(deny default)',
      '(allow process-exec process-fork)',
      '(allow signal (target same-sandbox))',
      '(allow process-info* (target same-sandbox))',
      '(allow sysctl-read)',
      `(allow file-read* file-test-existence (literal "/") ${SYSTEM_READ.map(p => `(subpath "${p}")`).join(' ')})`,
      `(allow file-map-executable ${SYSTEM_EXEC_MAPS.map(p => `(subpath "${p}")`).join(' ')})`,
      '(allow file-read-metadata file-test-existence (literal "/etc") (literal "/var") (literal "/tmp") (literal "/private") (literal "/private/var") (literal "/dev"))',
      '(allow file-read* file-test-existence (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (subpath "/dev/fd"))',
      '(allow file-write-data (require-all (path "/dev/null") (vnode-type CHARACTER-DEVICE)))',
      '(allow file-read* file-test-existence (subpath (param "WORKSPACE")))',
      '(allow file-read-metadata file-test-existence (path-ancestors (param "WORKSPACE")))',
      ...executables.flatMap((_exe, i) => [
        `(allow file-read-metadata file-test-existence (path-ancestors (param "EXE${i}")) (path-ancestors (param "EXELINK${i}")))`,
        `(allow file-read* file-test-existence file-map-executable (literal (param "EXE${i}")) (literal (param "EXELINK${i}")))`,
      ]),
      ...sharedLibraries.flatMap((_lib, i) => [
        `(allow file-read-metadata file-test-existence (path-ancestors (param "LIB${i}")) (path-ancestors (param "LIBLINK${i}")))`,
        `(allow file-read* file-test-existence file-map-executable (literal (param "LIB${i}")) (literal (param "LIBLINK${i}")))`,
      ]),
      // Denials come last so they win over the allowances above.
      ...(options.stateDirectory
        ? ['(deny file-read* file-write* file-test-existence (subpath (param "STATE")))']
        : []),
      '(deny file-read* (regex #"/\\.[gG][iI][tT](/|$)"))',
      `(deny file-read* (require-all (require-any ${deny.map(r => `(regex #"${r}")`).join(' ')}) ${except.map(r => `(require-not (regex #"${r}"))`).join(' ')}))`,
    ];
    this.profile = lines.join('\n');
    this.params = [
      `-DWORKSPACE=${options.workspaceRoot}`,
      ...(options.stateDirectory ? [`-DSTATE=${options.stateDirectory}`] : []),
      ...executables.flatMap((exe, i) => [`-DEXE${i}=${exe.real}`, `-DEXELINK${i}=${exe.link}`]),
      ...sharedLibraries.flatMap((lib, i) => [`-DLIB${i}=${lib.real}`, `-DLIBLINK${i}=${lib.link}`]),
    ];
    this.path = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', ...new Set(executables.map(exe => dirname(exe.link)))].join(
      ':',
    );
    this.id =
      'macos-seatbelt-readonly-v1:' +
      createHash('sha256')
        .update(JSON.stringify([this.profile, this.params, this.path]))
        .digest('hex')
        .slice(0, 16);
  }

  /** The exact profile text, for audit and tests. */
  policyText(): string {
    return this.profile;
  }

  private env(): Record<string, string> {
    return {
      PATH: this.path,
      HOME: '/var/empty',
      LANG: 'en_US.UTF-8',
      TERM: 'dumb',
      NO_COLOR: '1',
      PAGER: 'cat',
      GIT_PAGER: 'cat',
    };
  }

  private argv(command: string): [string, ...string[]] {
    return [this.sandboxExec, '-p', this.profile, ...this.params, '/bin/bash', '--noprofile', '--norc', '-c', command];
  }

  /**
   * Production stays closed even when the isolation-only probe passes: process-group cleanup
   * cannot contain a detached/reparented descendant. ADR 0022 records the real OS reproducer.
   */
  availability(): RuntimeAvailability {
    return {
      ok: false,
      reason:
        'Task 03B security gate closed: no enforceable descendant lifetime boundary has been verified. No production commands are enabled.',
    };
  }

  /** Isolation research only. This probe does not certify descendant cleanup or enable the tool. */
  probeIsolation(): RuntimeAvailability {
    if (this.probed) return this.probed;
    if ((this.options.platform ?? process.platform) !== 'darwin')
      return (this.probed = {ok: false, reason: 'Seatbelt is only available on macOS.'});
    if (!existsSync(this.sandboxExec)) return (this.probed = {ok: false, reason: `${this.sandboxExec} is missing.`});
    const [file, ...args] = this.argv('/bin/test -r /bin/ls && ! /bin/ls "$0" >/dev/null 2>&1');
    const probe = spawnSync(file, [...args, homedir()], {
      cwd: this.options.workspaceRoot,
      env: this.env(),
      timeout: 5000,
      encoding: 'utf8',
    });
    if (probe.status !== 0)
      return (this.probed = {
        ok: false,
        reason: probe.stderr?.startsWith('sandbox-exec:')
          ? 'The sandbox profile was rejected.'
          : 'The sandbox self-test failed.',
      });
    return (this.probed = {ok: true});
  }

  async run(request: CommandRequest, signal?: AbortSignal): Promise<CommandOutcome> {
    const capture = request.captureOutput ? new CommandOutputCapture() : undefined;
    const outcome = await this.supervisor.run(
      {
        argv: this.argv(request.command),
        cwd: request.cwd,
        env: this.env(),
        timeoutMs: request.timeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        capture,
      },
      signal,
    );
    const {stdout: _filterOutput, ...commandOutcome} = outcome;
    const omittedBytes = outcome.output.omittedBytes;
    const result = {
      ...commandOutcome,
      kind: outcome.kind === 'oversized' ? ('spawn-failed' as const) : outcome.kind,
      output: outcome.output.text(),
      omittedBytes,
      ...(capture &&
      (omittedBytes ||
        ((outcome.kind === 'timeout' || outcome.kind === 'cancelled') && readOptimizationFlags().outputFolding))
        ? {capturedOutput: capture.result()}
        : {}),
    };
    // sandbox-exec reports its own failures (e.g. a rejected profile) on stderr with status 65.
    if (outcome.kind === 'exited' && outcome.exitCode === 65 && outcome.output.text().startsWith('sandbox-exec:'))
      return {...result, sandboxFailed: true};
    if (outcome.kind === 'spawn-failed') return {...result, sandboxFailed: true};
    return result;
  }

  async shutdown(): Promise<void> {
    await this.supervisor.shutdown();
  }
}

/**
 * The runtime for this host (ADR 0035, 0062): the OS sandbox (macOS Seatbelt, Linux bubblewrap).
 * Windows is not implemented. `backend: 'none'` disables commands.
 */
export function platformCommandRuntime(
  options: SeatbeltOptions &
    Pick<NativeRuntimeOptions, 'hideSecrets' | 'loadSkillDirectories'> & {backend?: 'native' | 'none'},
): CommandRuntime {
  if (options.backend === 'none') return new UnsupportedRuntime('Commands are disabled (COSMEW_COMMAND_BACKEND).');
  return new NativeCommandRuntime({
    workspaceRoot: options.workspaceRoot,
    stateDirectory: options.stateDirectory,
    platform: options.platform ?? process.platform,
    hostPath: options.hostPath,
    hideSecrets: options.hideSecrets,
    skillDirectories: options.skillDirectories,
    readOnlySkillDirectories: options.readOnlySkillDirectories,
    loadSkillDirectories: options.loadSkillDirectories,
  });
}

/** `COSMEW_COMMAND_BACKEND`: `native` (default, also `auto`) or `none`. Any other value, including removed `docker`, disables commands. */
export function commandBackendFromEnv(value: string | undefined): 'native' | 'none' {
  if (value === undefined || value === '' || value === 'auto' || value === 'native') return 'native';
  return 'none';
}
