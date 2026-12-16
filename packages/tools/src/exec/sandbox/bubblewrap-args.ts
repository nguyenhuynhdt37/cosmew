import {existsSync, readdirSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {SECRET_FILE_EXCEPTIONS, SECRET_FILE_RULES} from '@cosmew/security';
import type {WorkspaceRoot} from '@cosmew/workspace';

export const BWRAP_PROXY_PORT = 3128;
export const BWRAP_PROXY_PORT_HEX = BWRAP_PROXY_PORT.toString(16).toUpperCase().padStart(4, '0');
export const BWRAP_PROXY_URL = `http://127.0.0.1:${BWRAP_PROXY_PORT}`;
export const BWRAP_PROXY_SOCKET_GUEST = '/tmp/cosmew-proxy.sock';

/**
 * Lớp đệm shell cố định chạy trong `bwrap --unshare-net` khi có cả Unix socket proxy của host
 * và `socat` (ADR 0123). Mọi giá trị động truyền qua tham số vị trí (`$1..$4` và `"$@"`) —
 * không bao giờ nội suy vào cú pháp shell. Do `bwrap` chạy với `--unshare-pid --die-with-parent`,
 * tiến trình `socat` chạy nền tự chấm dứt gọn gàng cùng với lệnh.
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
  /** Đường dẫn tuyệt đối tới tệp thực thi `bwrap`. */
  bwrap: string;
  /** Đường dẫn tuyệt đối tùy chọn của `socat` để bắc cầu Unix proxy socket của host vào `--unshare-net`. */
  socat?: string;
  workspace: string;
  state?: string;
  /** Thư mục riêng theo từng runtime chứa HOME và TMPDIR của lệnh. */
  scratch: string;
  home: string;
  hideSecrets: boolean;
  /** Các tệp cụ thể không bao giờ được đọc hay ghi, ngay cả trong thư mục toolchain được lộ ra. */
  denied?: readonly string[];
  /** Giá trị ghi đè tùy chọn để che `$XDG_RUNTIME_DIR`; mặc định là `process.env.XDG_RUNTIME_DIR`. */
  xdgRuntimeDir?: string;
  /** Ghi đè tùy chọn cho đường dẫn `/tmp` của host (mặc định `'/tmp'`; dùng để test root-exposes-tmp tất định). */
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
 * Khi `home` nằm dưới `/tmp/` (vd: `probeHome` dùng một lần của self-test Linux) và chưa nằm
 * trong gốc workspace, lộ nó chỉ đọc sau `--tmpfs /tmp` để các thao tác đọc home thông thường
 * vẫn chạy trong khi `sensitiveHome` vẫn che các thư mục con chứa bí mật.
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
 * Che `$XDG_RUNTIME_DIR` bằng tmpfs chỉ đọc khi nó trỏ tới thư mục tồn tại ngoài
 * workspace/extraRoots/scratch/home/proxySocket, ngăn truy cập AF_UNIX socket tại đó (ADR 0189).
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
 * Phòng thủ nhiều lớp khi `workspace` hoặc `extraRoot` lộ trực tiếp `/tmp` của host (vd: gốc là
 * `/tmp` hoặc `/`): chủ động che mọi mục `cosmew-run-*` hiện có dưới `/tmp` (gồm cả
 * `cosmew-run-<uid>` ngay cả khi liệt kê `/tmp` bị hạn chế) sau khi bind thư mục gốc.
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
