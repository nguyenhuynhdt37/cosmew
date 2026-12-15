import {existsSync, readdirSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {SECRET_FILE_EXCEPTIONS, SECRET_FILE_RULES} from '@cosmew/security';
import type {WorkspaceRoot} from '@cosmew/workspace';

export const BWRAP_PROXY_PORT = 3128;
export const BWRAP_PROXY_PORT_HEX = BWRAP_PROXY_PORT.toString(16).toUpperCase().padStart(4, '0');
export const BWRAP_PROXY_URL = `http://127.0.0.1:${BWRAP_PROXY_PORT}`;
export const BWRAP_PROXY_SOCKET_GUEST = '/tmp/cosmew-proxy.sock';

/**
 * Fixed shell trampoline run inside `bwrap --unshare-net` when a host proxy Unix socket and
 * `socat` are both available (ADR 0123). All dynamic values pass via positional parameters
 * (`$1..$4` and `"$@"`) — never interpolated into shell syntax. Because `bwrap` runs with
 * `--unshare-pid --die-with-parent`, the background `socat` terminates cleanly with the command.
 */
export const BWRAP_PROXY_TRAMPOLINE = [
  'socat="$1"; sock="$2"; port="$3"; hex="$4"; shift 4',
  '"$socat" "TCP-LISTEN:${port},bind=127.0.0.1,fork,reuseaddr" "UNIX-CONNECT:${sock}" >/dev/null 2>&1 &',
  'i=0',
  'while [ "$i" -lt 50 ]; do',
  '  if [ -r /proc/net/tcp ] && grep -q ":${hex} " /proc/net/tcp 2>/dev/null; then break; fi',
  '  i=$((i + 1))',
  '  sleep 0.01 2>/dev/null || break',
  'done',
  'exec "$@"',
].join('\n');

export interface BubblewrapOptions {
  /** Absolute path of the `bwrap` executable. */
  bwrap: string;
  /** Optional absolute path of `socat` used to bridge the host Unix proxy socket into `--unshare-net`. */
  socat?: string;
  workspace: string;
  state?: string;
  /** Private per-runtime directory holding the command's HOME and TMPDIR. */
  scratch: string;
  home: string;
  hideSecrets: boolean;
  /** Exact files that are never readable or writable, even inside an exposed toolchain directory. */
  denied?: readonly string[];
  /** Optional override for `$XDG_RUNTIME_DIR` masking; defaults to `process.env.XDG_RUNTIME_DIR`. */
  xdgRuntimeDir?: string;
  /** Optional override for host `/tmp` path (defaults to `'/tmp'`; used to test root-exposes-tmp deterministically). */
  tmpRoot?: string;
}

export interface ResolvedTarget {
  path: string;
  directory: boolean;
}

const GLOB_META = /[*?]/;
const MAX_GLOB_ENTRIES = 10_000;
export const DAEMON_TMP_DIR_RE = /^cosmew-run-/i;
const SYSTEM_ROOTS_NEVER_MASK = new Set(['/', '/tmp', '/var', '/run', '/private', '/private/tmp', '/private/var']);
const PROTECTED_ROOT_SEGMENTS = new Set(['.git', '.cosmew', '.futryn', '.hannes']);
const PROTECTED_ROOT_PREFIXES = ['.cosmew-patch-', '.futryn-patch-', '.hannes-patch-'];

export function hasProtectedSegment(path: string): boolean {
  const segments = path.replace(/\\/g, '/').toLowerCase().split('/');
  return segments.some(
    seg => PROTECTED_ROOT_SEGMENTS.has(seg) || PROTECTED_ROOT_PREFIXES.some(prefix => seg.startsWith(prefix)),
  );
}

export function isSecretHomeFileName(name: string): boolean {
  const lower = name.toLowerCase();
  if (SECRET_FILE_EXCEPTIONS.some(ex => lower === ex.toLowerCase())) return false;
  return SECRET_FILE_RULES.some(rule => {
    const value = rule.value.toLowerCase();
    if (rule.match === 'exact') return lower === value;
    if (rule.match === 'prefix')
      return value.endsWith('.') ? lower.startsWith(value) && lower.length > value.length : lower.startsWith(value);
    return lower.endsWith(value);
  });
}

export function pathContains(parent: string, child: string): boolean {
  if (parent === '/') return child.startsWith('/');
  return child === parent || child.startsWith(parent + '/');
}

export function canonicalOrRaw(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

export function statTarget(path: string): ResolvedTarget | null {
  try {
    const canonical = realpathSync.native(path);
    return {path: canonical, directory: statSync(canonical).isDirectory()};
  } catch {
    return null;
  }
}

function globToRegex(glob: string): RegExp {
  const body = glob
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map(part =>
      part === '**/'
        ? '(.*/)?'
        : part === '**'
          ? '.*'
          : part === '*'
            ? '[^/]*'
            : part === '?'
              ? '[^/]'
              : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${body}(/.*)?$`);
}

function collectGlobMatches(pattern: string, out: Map<string, ResolvedTarget>): void {
  const segments = pattern.split('/');
  const globIdx = segments.findIndex(segment => GLOB_META.test(segment));
  if (globIdx <= 0) return;
  const base = segments.slice(0, globIdx).join('/') || '/';
  if (base === '/') return;
  const baseTarget = statTarget(base);
  if (!baseTarget?.directory) return;

  const canonicalPattern = join(baseTarget.path, ...segments.slice(globIdx)).replace(/\/+$/, '');
  const regex = globToRegex(canonicalPattern);
  let visited = 0;
  const visit = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++visited > MAX_GLOB_ENTRIES) {
        throw new Error(
          `Sandbox deny pattern exceeded ${MAX_GLOB_ENTRIES} scanned entries; refusing fail-open launch.`,
        );
      }
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      const directory = entry.isDirectory();
      if (regex.test(full)) {
        out.set(full, {path: full, directory});
        continue;
      }
      if (directory) visit(full);
    }
  };
  visit(baseTarget.path);
}

export function resolveSandboxTargets(
  patterns: readonly string[] | undefined,
  pruneNestedUnderDirs = false,
): ResolvedTarget[] {
  if (!patterns?.length) return [];
  const targets = new Map<string, ResolvedTarget>();
  for (const raw of patterns) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = trimmed.length > 1 ? trimmed.replace(/\/+$/, '') : trimmed;
    const basePattern = normalized.replace(/\/\*\*?$/, '') || '/';
    if (basePattern === '/') continue;
    if (!GLOB_META.test(basePattern)) {
      const target = statTarget(basePattern);
      if (target) targets.set(target.path, target);
      continue;
    }
    collectGlobMatches(normalized, targets);
  }
  const sorted = [...targets.values()].sort((a, b) => a.path.length - b.path.length);
  if (!pruneNestedUnderDirs) return sorted;
  const maskedDirs: string[] = [];
  const pruned: ResolvedTarget[] = [];
  for (const target of sorted) {
    if (maskedDirs.some(dir => target.path.startsWith(dir + '/'))) continue;
    pruned.push(target);
    if (target.directory) maskedDirs.push(target.path);
  }
  return pruned;
}

/**
 * When `home` lives under `/tmp/` (for example the Linux self-test's throwaway `probeHome`) and
 * is not already covered by a workspace root, expose it read-only after `--tmpfs /tmp` so normal
 * non-sensitive home reads keep working while `sensitiveHome` still masks credential subdirs.
 */
export function buildHomeUnderTmpBind(
  canonicalHome: string,
  configuredTmp: string,
  canonicalTmp: string,
  roots: readonly WorkspaceRoot[],
): string[] {
  const tmpPrefixes =
    canonicalTmp === configuredTmp ? [configuredTmp + '/'] : [configuredTmp + '/', canonicalTmp + '/'];
  const matchedPrefix = tmpPrefixes.find(prefix => canonicalHome.startsWith(prefix));
  if (!matchedPrefix) return [];
  const firstSegment = canonicalHome.slice(matchedPrefix.length).split('/')[0] ?? '';
  if (!firstSegment || DAEMON_TMP_DIR_RE.test(firstSegment)) return [];
  if (roots.some(root => pathContains(root.root, canonicalHome))) return [];
  if (!existsSync(canonicalHome)) return [];
  return ['--ro-bind', canonicalHome, canonicalHome];
}

export function isProtectedExtraRoot(state: string | undefined, rawRoot: string, canonicalRoot: string): boolean {
  const statePathsLower = state
    ? [...new Set([state, canonicalOrRaw(state)])].map(p => p.replace(/\\/g, '/').toLowerCase())
    : [];
  for (const candidate of new Set([rawRoot, canonicalRoot])) {
    if (hasProtectedSegment(candidate)) return true;
    const lower = candidate.replace(/\\/g, '/').toLowerCase();
    if (statePathsLower.some(statePath => pathContains(statePath, lower))) return true;
  }
  return false;
}

export function buildStateOutsideRootsArgs(
  state: string | undefined,
  roots: readonly WorkspaceRoot[],
  maskedPaths: Set<string>,
  maskedDirs: string[],
): string[] {
  if (!state) return [];
  const resolvedState = canonicalOrRaw(state);
  const insideRoot = roots.some(root => pathContains(root.root, state) || pathContains(root.root, resolvedState));
  if (insideRoot) return [];
  const target = existsSync(state) ? resolvedState : state;
  if (!existsSync(target)) return [];
  if (maskedDirs.some(dir => pathContains(dir, target))) return [];
  if (maskedPaths.has(target)) return [];
  try {
    const isDir = statSync(target).isDirectory();
    maskedPaths.add(target);
    if (isDir) {
      maskedDirs.push(target);
      return ['--tmpfs', target, '--remount-ro', target];
    }
    return ['--ro-bind', '/dev/null', target];
  } catch {
    return [];
  }
}

/**
 * Mask `$XDG_RUNTIME_DIR` with a read-only tmpfs when it points to an existing directory outside
 * workspace/extraRoots/scratch/home/proxySocket, preventing AF_UNIX socket access there (ADR 0189).
 */
export function buildXdgRuntimeDirMaskArgs(
  configuredXdg: string | undefined,
  protectedPaths: readonly string[],
  maskedPaths: Set<string>,
  maskedDirs: string[],
): string[] {
  const raw = (configuredXdg ?? process.env.XDG_RUNTIME_DIR)?.trim();
  if (!raw || !isAbsolute(raw) || /[\x00-\x1f\x7f]/.test(raw)) return [];
  const target = statTarget(raw);
  if (!target?.directory) return [];
  if (SYSTEM_ROOTS_NEVER_MASK.has(target.path)) return [];
  if (maskedPaths.has(target.path)) return [];
  for (const keep of protectedPaths) {
    if (!keep) continue;
    const canonicalKeep = canonicalOrRaw(keep);
    if (pathContains(target.path, keep) || pathContains(target.path, canonicalKeep)) return [];
  }
  maskedPaths.add(target.path);
  maskedDirs.push(target.path);
  return ['--tmpfs', target.path, '--remount-ro', target.path];
}

/**
 * Defense-in-depth when `workspace` or an `extraRoot` exposes host `/tmp` directly (e.g. root is
 * `/tmp` or `/`): explicitly mask every existing `cosmew-run-*` entry under `/tmp` (including
 * `cosmew-run-<uid>` even if `/tmp` listing is restricted) after the root bind.
 */
export function buildDaemonTmpMaskArgs(
  roots: readonly WorkspaceRoot[],
  configuredTmp: string,
  canonicalTmp: string,
  maskedPaths: Set<string>,
  maskedDirs: string[],
): string[] {
  const exposedTmpDirs = new Set<string>();
  for (const candidate of new Set([configuredTmp, canonicalTmp])) {
    if (roots.some(root => pathContains(root.root, candidate))) {
      exposedTmpDirs.add(candidate);
    }
  }
  if (exposedTmpDirs.size === 0) return [];

  const targets = new Map<string, ResolvedTarget>();
  const uidEntry = `cosmew-run-${process.getuid?.() ?? 'user'}`;
  for (const tmpDir of exposedTmpDirs) {
    for (const directName of new Set([uidEntry, 'cosmew-run-user'])) {
      const direct = join(tmpDir, directName);
      const resolved = statTarget(direct);
      if (resolved) targets.set(direct, {path: direct, directory: resolved.directory});
    }
    let entries;
    try {
      entries = readdirSync(tmpDir, {withFileTypes: true});
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!DAEMON_TMP_DIR_RE.test(entry.name)) continue;
      const full = join(tmpDir, entry.name);
      if (entry.isSymbolicLink()) {
        const resolved = statTarget(full);
        targets.set(full, {path: full, directory: resolved?.directory ?? false});
      } else {
        targets.set(full, {path: full, directory: entry.isDirectory()});
      }
    }
  }

  const out: string[] = [];
  for (const target of [...targets.values()].sort((a, b) => a.path.localeCompare(b.path))) {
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
