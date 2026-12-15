import {isAbsolute, join, relative} from 'node:path';
import type {CommandSandbox} from '@cosmew/contracts';
import {SENSITIVE_HOME_PATHS} from '@cosmew/security';
import type {NativeSandbox} from './native-sandbox';
import {
  buildSeatbeltProcessRules,
  buildSeatbeltTerminalRules,
  caseInsensitive,
  DAEMON_TMP_RUN_CI_REGEX,
  DAEMON_TMP_RUN_REGEX,
  escapeRegex,
  globToSbplRegex,
  hasProtectedSegment,
  pathContains,
  prefixOf,
  PROTECTED_STATE_NAMES,
  quote,
  realPath,
  sbplRegexLiteral,
  secretPatterns,
  subpath,
  SYSTEM_ROOTS_NEVER_DENY_XDG,
  type SeatbeltOptions,
  type SecretPatterns,
} from './seatbelt-rules';

export {globToSbplRegex, sbplRegexLiteral, secretPatterns, type SeatbeltOptions, type SecretPatterns};

/**
 * macOS Seatbelt sandbox (ADR 0035), modelled on Codex `sandboxing/src/seatbelt.rs` and its
 * `.sbpl` policies (pinned 75fc67e8). Rules are evaluated in order and the last match wins, so the
 * profile is built from broad allowances first and specific denials last.
 */
export class SeatbeltSandbox implements NativeSandbox {
  readonly name = 'macos-seatbelt' as const;
  readonly containsDescendants = false;

  constructor(private readonly options: SeatbeltOptions) {}

  wrap(argv: string[], sandbox: CommandSandbox, _cwd?: string, readOnlyScratch = false): string[] {
    return ['/usr/bin/sandbox-exec', '-p', this.profile(sandbox, readOnlyScratch), ...argv];
  }

  profile(sandbox: CommandSandbox, readOnlyScratch = false): string {
    return [
      '(version 1)',
      '(deny default)',
      ...buildSeatbeltProcessRules(sandbox),
      ...(readOnlyScratch ? [] : buildSeatbeltTerminalRules()),
      '(allow file-read*)',
      ...(readOnlyScratch ? ['(allow file-write-data (literal "/dev/null"))'] : this.writeRules(sandbox)),
      ...this.protectedPathRules(sandbox),
      ...this.networkRules(sandbox),
    ].join('\n');
  }

  /**
   * Private temp/home always; in workspace-write also the workspace and `additionalDirectories`
   * (never their `.git`). There is no other writable location (ADR 0061).
   */
  private writeRules(sandbox: CommandSandbox): string[] {
    const {workspace, scratch} = this.options;
    const rules = [
      `(allow file-write* ${subpath(join(scratch, 'tmp'))} ${subpath(join(scratch, 'home'))} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))`,
    ];
    if (sandbox.mode === 'workspace-write') {
      const roots = this.writableRoots(sandbox);
      if (roots.length > 0) {
        rules.push(`(allow file-write* ${roots.map(subpath).join(' ')})`);
        // Codex forbids only WRITING `.git`; reading it stays allowed (git status, next build).
        for (const root of roots) {
          rules.push(
            `(deny file-write* (regex ${sbplRegexLiteral(`^${escapeRegex(root)}/(.*/)?\\.[gG][iI][tT](/|$)`)}))`,
          );
        }
      }
    }
    void workspace;
    return rules;
  }

  private isProtectedWritableRoot(candidate: string, statePathsLower: readonly string[]): boolean {
    const variants = [candidate];
    const resolved = realPath(candidate);
    if (resolved && resolved !== candidate) variants.push(resolved);
    for (const path of variants) {
      if (hasProtectedSegment(path)) return true;
      const lower = path.replace(/\\/g, '/').toLowerCase();
      if (statePathsLower.some(statePath => pathContains(statePath, lower))) return true;
    }
    return false;
  }

  private writableRoots(sandbox: CommandSandbox): string[] {
    const statePathsLower = this.protectedStatePaths().map(path => path.replace(/\\/g, '/').toLowerCase());
    return [...new Set([this.options.workspace, ...(sandbox.writableRoots ?? [])])].filter(
      root => !this.isProtectedWritableRoot(root, statePathsLower),
    );
  }

  private skillRules(): string[] {
    return (this.options.skillDirectories ?? []).flatMap(directory => [
      `(allow file-read-metadata (path-ancestors ${quote(directory)}))`,
      `(allow file-read* ${subpath(directory)})`,
      ...(this.options.readOnlySkillDirectories?.includes(directory) ||
      relative(this.options.workspace, directory).startsWith('..') ||
      isAbsolute(relative(this.options.workspace, directory))
        ? [`(deny file-write* ${subpath(directory)})`]
        : []),
    ]);
  }

  /**
   * Denied last so they win: Cosmew state and settings inside any writable root, the sensitive
   * home list, secret-named files under home (and in the project when hidden), the user's deny
   * rules. `.git/config` stays readable because git cannot run without it (as in Codex); URL
   * credentials are redacted from output instead.
   */
  private protectedPathRules(sandbox: CommandSandbox): string[] {
    const {workspace, state, secrets, denied, home} = this.options;
    const ws = escapeRegex(workspace);
    const rules: string[] = [];
    const ciNames = PROTECTED_STATE_NAMES.split('|').map(caseInsensitive).join('|');
    const ciPatch = caseInsensitive('-patch-');
    for (const root of this.writableRoots(sandbox)) {
      const r = escapeRegex(root);
      rules.push(
        `(deny file-read* file-write* (regex ${sbplRegexLiteral(`^${r}/(.*/)?\\.(${PROTECTED_STATE_NAMES})(/|$)`)}) (regex ${sbplRegexLiteral(`^${r}/(.*/)?\\.(${PROTECTED_STATE_NAMES})-patch-`)}))`,
      );
      rules.push(
        `(deny file-read* file-write* (regex ${sbplRegexLiteral(`^${r}/(.*/)?\\.(${ciNames})(/|$)`)}) (regex ${sbplRegexLiteral(`^${r}/(.*/)?\\.(${ciNames})${ciPatch}`)}))`,
      );
    }
    rules.push(...this.skillRules());
    if (state) {
      const statePaths = this.protectedStatePaths();
      const skillExceptions = (this.options.skillDirectories ?? []).filter(directory =>
        statePaths.some(base => directory.startsWith(join(base, 'skills') + '/')),
      );
      if (skillExceptions.length) {
        rules.push(`(deny file-write* ${statePaths.map(subpath).join(' ')})`);
        for (const base of statePaths) {
          rules.push(
            `(deny file-read* (require-all ${subpath(base)} ${skillExceptions.map(directory => `(require-not ${subpath(directory)})`).join(' ')}))`,
          );
        }
      } else rules.push(`(deny file-read* file-write* ${statePaths.map(subpath).join(' ')})`);
    }
    // Always hide backend-daemon fallback socket directories under `/tmp/cosmew-run-*` (ADR 0189).
    rules.push(
      `(deny file-read* file-write* (regex ${sbplRegexLiteral(DAEMON_TMP_RUN_REGEX)}) (regex ${sbplRegexLiteral(DAEMON_TMP_RUN_CI_REGEX)}))`,
    );
    const xdgRuntimePaths = this.protectedXdgRuntimePaths(sandbox);
    if (xdgRuntimePaths.length > 0) {
      rules.push(`(deny file-read* file-write* ${xdgRuntimePaths.map(subpath).join(' ')})`);
    }
    // The default sensitive list. A workspace that lives inside one of these (a repository under
    // ~/.claude, say) is the user's explicit choice and stays reachable.
    const realWorkspace = realPath(workspace);
    const realHome = realPath(home);
    const isInsideWorkspace = (target: string) =>
      pathContains(target, workspace) || (realWorkspace !== undefined && pathContains(target, realWorkspace));

    const sensitiveSet = new Set<string>();
    for (const rel of SENSITIVE_HOME_PATHS) {
      const logical = join(home, rel);
      if (!isInsideWorkspace(logical)) sensitiveSet.add(logical);
      if (realHome && realHome !== home) {
        const viaRealHome = join(realHome, rel);
        if (!isInsideWorkspace(viaRealHome)) sensitiveSet.add(viaRealHome);
      }
      const resolved = realPath(logical);
      if (resolved && !isInsideWorkspace(resolved)) sensitiveSet.add(resolved);
    }
    if (sensitiveSet.size > 0) {
      rules.push(`(deny file-read* file-write* ${[...sensitiveSet].map(subpath).join(' ')})`);
    }
    if (denied?.length)
      rules.push(`(deny file-read* file-write* ${denied.map(path => `(literal ${quote(path)})`).join(' ')})`);
    // Secret-named files (.env, *.pem, id_rsa, .npmrc ...) anywhere under home except the project:
    // dev tools read the project's own `.env` themselves, so that one is hidden only on request.
    // When workspace === home, still guard direct secret files directly under $HOME so user
    // dotfiles ($HOME/.env, $HOME/.npmrc, ...) are not left wide open.
    const names = secretPatterns();
    const exceptions = names.except.map(r => `(require-not (regex ${sbplRegexLiteral(r)}))`).join(' ');
    const denyPattern = names.deny.map(r => `(regex ${sbplRegexLiteral(r)})`).join(' ');
    const homeBases = realHome && realHome !== home ? [home, realHome] : [home];
    for (const baseHome of homeBases) {
      const homeAnchor = baseHome === '/' ? '' : escapeRegex(baseHome);
      const workspaceEqualsHome = workspace === baseHome || (realWorkspace !== undefined && realWorkspace === baseHome);
      const workspaceContainsHome = baseHome.startsWith(prefixOf(workspace));
      if (workspaceEqualsHome) {
        rules.push(
          `(deny file-read* file-write* (require-all (regex ${sbplRegexLiteral(`^${homeAnchor}/[^/]+$`)}) (require-any ${denyPattern}) ${exceptions}))`,
        );
      } else if (workspaceContainsHome) {
        rules.push(
          `(deny file-read* file-write* (require-all (regex ${sbplRegexLiteral(`^${homeAnchor}/`)}) (require-any ${denyPattern}) ${exceptions}))`,
        );
      } else {
        rules.push(
          `(deny file-read* file-write* (require-all (regex ${sbplRegexLiteral(`^${homeAnchor}/`)}) (require-not ${subpath(workspace)}) (require-any ${denyPattern}) ${exceptions}))`,
        );
      }
    }
    if (secrets) {
      const projectNames = secrets.deny.map(r => `(regex ${sbplRegexLiteral(r)})`).join(' ');
      const projectExceptions = secrets.except.map(r => `(require-not (regex ${sbplRegexLiteral(r)}))`).join(' ');
      rules.push(
        `(deny file-read* file-write* (require-all (regex ${sbplRegexLiteral(`^${ws}/`)}) (require-any ${projectNames}) ${projectExceptions}))`,
      );
    }
    const denyRead = sandbox.denyRead ?? [];
    if (denyRead.length)
      rules.push(
        `(deny file-read* file-write* ${denyRead.map(glob => `(regex ${sbplRegexLiteral(globToSbplRegex(glob))})`).join(' ')})`,
      );
    const denyWrite = sandbox.denyWrite ?? [];
    if (denyWrite.length)
      rules.push(
        `(deny file-write* ${denyWrite.map(glob => `(regex ${sbplRegexLiteral(globToSbplRegex(glob))})`).join(' ')})`,
      );
    return rules;
  }

  private protectedStatePaths(): string[] {
    const {state} = this.options;
    if (!state) return [];
    const paths = new Set<string>([state]);
    const resolved = realPath(state);
    if (resolved) paths.add(resolved);
    return [...paths];
  }

  private protectedXdgRuntimePaths(sandbox: CommandSandbox): string[] {
    const raw = (this.options.xdgRuntimeDir ?? process.env.XDG_RUNTIME_DIR)?.trim();
    if (!raw || !isAbsolute(raw) || /[\x00-\x1f\x7f]/.test(raw)) return [];
    const normalized = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
    const candidates = new Set<string>([normalized]);
    const resolved = realPath(normalized);
    if (resolved) candidates.add(resolved);

    const keepPaths = new Set<string>();
    for (const root of [...this.writableRoots(sandbox), this.options.scratch, this.options.home]) {
      keepPaths.add(root);
      const canonical = realPath(root);
      if (canonical) keepPaths.add(canonical);
    }

    const out: string[] = [];
    for (const candidate of candidates) {
      if (SYSTEM_ROOTS_NEVER_DENY_XDG.has(candidate)) continue;
      let shadowsKeep = false;
      for (const keep of keepPaths) {
        if (pathContains(candidate, keep)) {
          shadowsKeep = true;
          break;
        }
      }
      if (!shadowsKeep) out.push(candidate);
    }
    return out;
  }

  private daemonUnixSocketDenyRules(sandbox: CommandSandbox): string[] {
    const predicates = [
      `(regex ${sbplRegexLiteral(DAEMON_TMP_RUN_REGEX)})`,
      `(regex ${sbplRegexLiteral(DAEMON_TMP_RUN_CI_REGEX)})`,
    ];
    for (const path of this.protectedStatePaths()) predicates.push(subpath(path));
    for (const path of this.protectedXdgRuntimePaths(sandbox)) predicates.push(subpath(path));
    return predicates.map(predicate => `(deny network-outbound (remote unix-socket ${predicate}))`);
  }

  /**
   * Only the local machine is reachable: binding any local address (a dev server listens on
   * 0.0.0.0 by default) and traffic to and from localhost, exactly the three rules Codex emits for
   * `allow_local_binding` (`sandboxing/src/seatbelt.rs`, pinned 090be4df). Inbound is limited to
   * localhost, so a bound port is not reachable from other hosts. The Cosmew proxy listens on
   * loopback, so a command reaches external hosts only through it (ADR 0061); there is no rule that
   * opens the network. Explicit `remote unix-socket` denials at the end ensure daemon sockets under
   * `state`, `/tmp/cosmew-run-*`, and `$XDG_RUNTIME_DIR` remain unreachable even if a future rule
   * opens AF_UNIX (ADR 0189).
   */
  private networkRules(sandbox: CommandSandbox): string[] {
    const unixSocketDenies = this.daemonUnixSocketDenyRules(sandbox);
    if (this.options.loopback === false) return ['(deny network*)', ...unixSocketDenies];
    return [
      '(deny network*)',
      '(allow network-bind (local ip "*:*"))',
      '(allow network-inbound (local ip "localhost:*"))',
      '(allow network-outbound (remote ip "localhost:*"))',
      ...unixSocketDenies,
    ];
  }
}
