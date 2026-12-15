import {existsSync, lstatSync, readdirSync, statSync, type Dirent} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import type {CommandSandbox} from '@cosmew/contracts';
import {evaluateRead, SENSITIVE_HOME_PATHS} from '@cosmew/security';
import {WorkspaceRoot, scanExecutionMasks, type MaskDecision} from '@cosmew/workspace';
import {
  buildDaemonTmpMaskArgs,
  buildHomeUnderTmpBind,
  buildStateOutsideRootsArgs,
  buildXdgRuntimeDirMaskArgs,
  BWRAP_PROXY_PORT,
  BWRAP_PROXY_PORT_HEX,
  BWRAP_PROXY_SOCKET_GUEST,
  BWRAP_PROXY_TRAMPOLINE,
  BWRAP_PROXY_URL,
  canonicalOrRaw,
  DAEMON_TMP_DIR_RE,
  isProtectedExtraRoot,
  isSecretHomeFileName,
  pathContains,
  resolveSandboxTargets,
  statTarget,
  type BubblewrapOptions,
} from './bubblewrap-args';
import type {NativeSandbox} from './native-sandbox';

export {BWRAP_PROXY_PORT, BWRAP_PROXY_PORT_HEX, BWRAP_PROXY_SOCKET_GUEST, BWRAP_PROXY_URL, type BubblewrapOptions};

/**
 * Linux bubblewrap sandbox (ADR 0035, ADR 0189), modelled on Codex `sandboxing/src/bwrap.rs`:
 * read-only root, isolated `/tmp` tmpfs (remounted read-only after required submounts), writable
 * workspace bind (workspace-write) plus `additionalDirectories`, read-only `.git` with an empty
 * config, default sensitive home directories hidden, read-only masked Cosmew state and
 * `$XDG_RUNTIME_DIR`, private TMPDIR, a PID namespace that dies with the command, and no network
 * (except an explicitly bridged host proxy socket when `socat` is available).
 */
export class BubblewrapSandbox implements NativeSandbox {
  readonly name = 'linux-bubblewrap' as const;
  readonly containsDescendants = true;

  constructor(private readonly options: BubblewrapOptions) {}

  wrap(argv: string[], sandbox: CommandSandbox, cwd: string, readOnlyScratch = false): string[] {
    const {bwrap, scratch, home} = this.options;
    const workspace = new WorkspaceRoot(this.options.workspace);
    const writeMode = sandbox.mode === 'workspace-write';
    const extraRoots: WorkspaceRoot[] = [];
    if (writeMode) {
      const seenRoots = new Set<string>([workspace.root]);
      for (const root of sandbox.writableRoots ?? []) {
        try {
          if (!statSync(root).isDirectory()) continue;
          const extra = new WorkspaceRoot(root);
          if (seenRoots.has(extra.root)) continue;
          if (isProtectedExtraRoot(this.options.state, root, extra.root)) continue;
          seenRoots.add(extra.root);
          extraRoots.push(extra);
        } catch {
          /* ignore missing or inaccessible roots */
        }
      }
    }

    const roots = [workspace, ...extraRoots];
    const readOnly: string[] = [];
    const readOnlyGitConfigs: string[] = [];
    const hiddenFiles: string[] = [];
    const hiddenDirectories: string[] = [];
    const seenMasked = new Set<string>();

    for (const root of roots) {
      const masks = scanExecutionMasks(root, (path, directory) => this.classify(root, path, directory));
      for (const path of masks.readOnly) {
        const abs = join(root.root, path);
        if (seenMasked.has(abs)) continue;
        seenMasked.add(abs);
        readOnly.push(abs);
        for (const file of ['config', 'config.worktree']) {
          const configFile = join(abs, file);
          if (existsSync(configFile)) readOnlyGitConfigs.push(configFile);
        }
      }
      for (const path of masks.hiddenFiles) {
        const abs = join(root.root, path);
        if (seenMasked.has(abs)) continue;
        seenMasked.add(abs);
        hiddenFiles.push(abs);
      }
      for (const path of masks.hiddenDirectories) {
        const abs = join(root.root, path);
        if (seenMasked.has(abs)) continue;
        seenMasked.add(abs);
        hiddenDirectories.push(abs);
      }
    }

    const denyReadTargets = resolveSandboxTargets(sandbox.denyRead, true);
    const denyWriteTargets = writeMode ? resolveSandboxTargets(sandbox.denyWrite) : [];

    const proxySocket =
      this.options.socat &&
      sandbox.proxySocketPath &&
      isAbsolute(sandbox.proxySocketPath) &&
      !/[\x00-\x1f\x7f]/.test(sandbox.proxySocketPath)
        ? sandbox.proxySocketPath
        : undefined;
    const finalArgv = proxySocket
      ? [
          '/bin/sh',
          '-c',
          BWRAP_PROXY_TRAMPOLINE,
          'cosmew-bwrap-proxy',
          this.options.socat!,
          BWRAP_PROXY_SOCKET_GUEST,
          String(BWRAP_PROXY_PORT),
          BWRAP_PROXY_PORT_HEX,
          ...argv,
        ]
      : argv;

    const configuredTmp = this.options.tmpRoot ?? '/tmp';
    const canonicalTmp = canonicalOrRaw(configuredTmp);
    const canonicalHome = canonicalOrRaw(home);
    const rootExposesTmp = roots.some(
      root =>
        pathContains(root.root, configuredTmp) ||
        (canonicalTmp !== configuredTmp && pathContains(root.root, canonicalTmp)),
    );
    const homeUnderTmpBind = buildHomeUnderTmpBind(canonicalHome, configuredTmp, canonicalTmp, roots);
    const maskedPaths = new Set<string>(hiddenDirectories);
    const maskedDirs: string[] = [...hiddenDirectories];
    const sensitiveHomeArgs = this.sensitiveHome(canonicalHome, roots, maskedPaths, maskedDirs);
    const stateMaskArgs = buildStateOutsideRootsArgs(this.options.state, roots, maskedPaths, maskedDirs);
    const xdgRuntimeMaskArgs = buildXdgRuntimeDirMaskArgs(
      this.options.xdgRuntimeDir,
      [
        ...roots.map(root => root.root),
        scratch,
        join(scratch, 'home'),
        join(scratch, 'tmp'),
        canonicalHome,
        ...(proxySocket ? [proxySocket] : []),
      ],
      maskedPaths,
      maskedDirs,
    );
    const daemonTmpMaskArgs = buildDaemonTmpMaskArgs(roots, configuredTmp, canonicalTmp, maskedPaths, maskedDirs);
    const deniedFileArgs = this.deniedFiles(maskedPaths, maskedDirs);
    const cargo = join(scratch, 'cargo');
    const scratchBind = readOnlyScratch ? '--ro-bind' : '--bind';
    const cargoBind = lstatSync(cargo, {throwIfNoEntry: false})?.isDirectory() ? [scratchBind, cargo, cargo] : [];
    const proxyBindArgs = proxySocket ? ['--bind', proxySocket, BWRAP_PROXY_SOCKET_GUEST] : [];

    return [
      bwrap,
      '--die-with-parent',
      '--new-session',
      '--unshare-pid',
      '--unshare-ipc',
      // Always unshare the network namespace. When the host proxy Unix socket and socat are both
      // available (ADR 0123), the socket is bind-mounted read-write and bridged to 127.0.0.1:3128
      // inside this isolated namespace; otherwise the sandbox stays completely offline.
      '--unshare-net',
      '--ro-bind',
      '/',
      '/',
      '--dev',
      '/dev',
      '--proc',
      '/proc',
      // Isolate host `/tmp` completely so host AF_UNIX sockets (including `/tmp/cosmew-run-<uid>`)
      // disappear from the sandbox mount namespace (ADR 0189). Required submounts under `/tmp` are
      // bound below, and `/tmp` itself is remounted read-only afterward unless a root is `/tmp`.
      '--tmpfs',
      configuredTmp,
      ...homeUnderTmpBind,
      scratchBind,
      join(scratch, 'home'),
      join(scratch, 'home'),
      scratchBind,
      join(scratch, 'tmp'),
      join(scratch, 'tmp'),
      ...cargoBind,
      ...(!rootExposesTmp ? proxyBindArgs : []),
      writeMode ? '--bind' : '--ro-bind',
      workspace.root,
      workspace.root,
      ...extraRoots.flatMap(root => ['--bind', root.root, root.root]),
      ...(rootExposesTmp ? proxyBindArgs : []),
      // Mount sensitive home paths AFTER workspace/extraRoots binds so workspace === home or an
      // extraRoot containing home can never expose ~/.ssh, ~/.aws, ~/.gnupg, ~/.cosmew, etc.
      ...sensitiveHomeArgs,
      ...denyWriteTargets.flatMap(target => ['--ro-bind', target.path, target.path]),
      ...readOnly.flatMap(abs => ['--ro-bind', abs, abs]),
      // Git works with an empty repository config; credentials stay hidden.
      ...readOnlyGitConfigs.flatMap(abs => ['--ro-bind', '/dev/null', abs]),
      ...hiddenFiles.flatMap(abs => ['--ro-bind', '/dev/null', abs]),
      ...hiddenDirectories.flatMap(abs => ['--tmpfs', abs, '--remount-ro', abs]),
      ...stateMaskArgs,
      ...xdgRuntimeMaskArgs,
      ...daemonTmpMaskArgs,
      ...deniedFileArgs,
      ...denyReadTargets.flatMap(target =>
        target.directory
          ? ['--tmpfs', target.path, '--remount-ro', target.path]
          : ['--ro-bind', '/dev/null', target.path],
      ),
      // Keep `/tmp` itself read-only after submounts are in place (non-recursive remount) so
      // commands can write only to their private `$TMPDIR` and workspace roots (ADR 0061, ADR 0189).
      ...(!rootExposesTmp ? ['--remount-ro', configuredTmp] : []),
      '--chdir',
      cwd,
      '--',
      ...finalArgv,
    ];
  }

  /** Credential directories and direct secret files under the real home are hidden (ADR 0061). */
  private sensitiveHome(
    canonicalHome: string,
    roots: readonly WorkspaceRoot[],
    maskedPaths: Set<string>,
    maskedDirs: string[],
  ): string[] {
    const candidates = new Set<string>();
    for (const rel of SENSITIVE_HOME_PATHS) {
      const candidate = join(canonicalHome, rel);
      if (!existsSync(candidate)) continue;
      const resolved = canonicalOrRaw(candidate);
      if (roots.some(root => pathContains(resolved, root.root))) continue;
      candidates.add(resolved);
    }
    const workspaceRoot = roots[0]!.root;
    let homeEntries: Dirent[] = [];
    try {
      homeEntries = readdirSync(canonicalHome, {withFileTypes: true});
    } catch {
      homeEntries = [];
    }
    for (const entry of homeEntries) {
      if (!isSecretHomeFileName(entry.name)) continue;
      const candidate = join(canonicalHome, entry.name);
      const target = statTarget(candidate);
      if (!target || target.directory) continue;
      if (pathContains(workspaceRoot, candidate) || pathContains(workspaceRoot, target.path)) continue;
      candidates.add(target.path);
    }
    const sorted = [...candidates].sort((a, b) => a.length - b.length);
    const out: string[] = [];
    for (const path of sorted) {
      if (maskedDirs.some(dir => pathContains(dir, path))) continue;
      if (maskedPaths.has(path)) continue;
      try {
        if (statSync(path).isDirectory()) {
          maskedDirs.push(path);
          maskedPaths.add(path);
          out.push('--tmpfs', path, '--remount-ro', path);
        } else {
          maskedPaths.add(path);
          out.push('--ro-bind', '/dev/null', path);
        }
      } catch {
        /* skip vanishing path */
      }
    }
    return out;
  }

  private deniedFiles(maskedPaths: Set<string>, maskedDirs: string[]): string[] {
    const denied = this.options.denied;
    if (!denied?.length) return [];
    const out: string[] = [];
    for (const raw of denied) {
      if (!raw || !existsSync(raw)) continue;
      const target = statTarget(raw);
      if (!target) continue;
      if (maskedDirs.some(dir => pathContains(dir, target.path))) continue;
      if (maskedPaths.has(target.path)) continue;
      maskedPaths.add(target.path);
      if (target.directory) {
        maskedDirs.push(target.path);
        out.push('--tmpfs', target.path, '--remount-ro', target.path);
      } else {
        out.push('--ro-bind', '/dev/null', target.path);
      }
    }
    return out;
  }

  private classify(workspace: WorkspaceRoot, path: string, directory: boolean): MaskDecision {
    const name = path.toLowerCase().split('/').at(-1)!;
    if (name === '.git') return path === '.git' && directory ? 'read-only' : 'hide';
    if (name === '.cosmew' || name === '.futryn' || name === '.hannes') return 'hide';
    if (name.startsWith('.cosmew-patch-') || name.startsWith('.futryn-patch-') || name.startsWith('.hannes-patch-'))
      return 'hide';
    const configuredTmp = this.options.tmpRoot ?? '/tmp';
    const canonicalTmp = canonicalOrRaw(configuredTmp);
    if (
      (workspace.root === configuredTmp || workspace.root === canonicalTmp) &&
      !path.includes('/') &&
      DAEMON_TMP_DIR_RE.test(path)
    ) {
      return 'hide';
    }

    const decision = evaluateRead(path, join(workspace.root, path), {stateDirectory: this.options.state});
    if (decision.effect === 'deny') return 'hide';
    if (this.options.hideSecrets && decision.effect === 'ask' && !directory) return 'hide';
    return 'keep';
  }
}
