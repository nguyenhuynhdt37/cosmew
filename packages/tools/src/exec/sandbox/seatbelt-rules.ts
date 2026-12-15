import {realpathSync} from 'node:fs';
import type {CommandSandbox} from '@cosmew/contracts';
import {SECRET_FILE_EXCEPTIONS, SECRET_FILE_RULES} from '@cosmew/security';

export const PROTECTED_STATE_NAMES = 'cosmew|futryn|hannes';

/** Regex fragments that match the secret-file name table of the read tool, ignoring case. */
export interface SecretPatterns {
  deny: string[];
  except: string[];
}

export interface SeatbeltOptions {
  /** Only discovered skill directories. Outside-workspace resources are read-only. */
  skillDirectories?: readonly string[];
  /** User skill resources stay read-only even when home is the workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Canonical workspace root. */
  workspace: string;
  /** Cosmew's state directory; never readable or writable. */
  state?: string;
  /** Private per-runtime directory holding the command's HOME and TMPDIR. */
  scratch: string;
  /** The real home directory: its credential directories and secret-named files are hidden (ADR 0061). */
  home: string;
  /** When set, secret-named project files are hidden too. */
  secrets?: SecretPatterns;
  /** Exact files that are never readable or writable, even inside an exposed toolchain directory. */
  denied?: string[];
  /** Localhost bind/connect (default true); helper services turn it off. */
  loopback?: boolean;
  /** Optional override for `$XDG_RUNTIME_DIR` protection; defaults to `process.env.XDG_RUNTIME_DIR`. */
  xdgRuntimeDir?: string;
}

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Case-insensitive regex for a literal text, e.g. `.env` → `[.][eE][nN][vV]`. */
export const caseInsensitive = (text: string) =>
  [...text].map(ch => (/[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : escapeRegex(ch))).join('');

/** SBPL regex for an absolute glob (`*` = within a segment, `**` = across segments); matches the path and everything below it. */
export function globToSbplRegex(glob: string): string {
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
              : escapeRegex(part),
    )
    .join('');
  return `^${body}(/.*)?$`;
}

function encodeSbplString(text: string): string {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const code = text.charCodeAt(i);
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0d) out += '\\r';
    else if (code === 0x09) out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += ch;
  }
  return out + '"';
}

export const quote = (text: string) => encodeSbplString(text);
export const subpath = (path: string) => `(subpath ${quote(path)})`;

/**
 * Emit an SBPL regex literal. Raw `#"..."` regex tokens in macOS TinyScheme cannot represent `"`
 * (even `\"` closes the literal) or control bytes; when present, emit an escaped Scheme string
 * literal `"..."`, which `(regex ...)` accepts natively and unescapes before POSIX ERE compile.
 */
export function sbplRegexLiteral(regex: string): string {
  if (!/["\x00-\x1f\x7f]/.test(regex)) return `#"${regex}"`;
  return encodeSbplString(regex);
}

const PROTECTED_ROOT_SEGMENTS = new Set(['.git', '.cosmew', '.futryn', '.hannes']);
const PROTECTED_ROOT_PREFIXES = ['.cosmew-patch-', '.futryn-patch-', '.hannes-patch-'];

export function hasProtectedSegment(path: string): boolean {
  const segments = path.replace(/\\/g, '/').toLowerCase().split('/');
  return segments.some(
    seg => PROTECTED_ROOT_SEGMENTS.has(seg) || PROTECTED_ROOT_PREFIXES.some(prefix => seg.startsWith(prefix)),
  );
}

/**
 * Fallback Unix socket directory used by `backend-daemon` when `<stateDir>/run/backend-*.sock`
 * exceeds `sun_path` limits (ADR 0189). Both canonical and case-insensitive APFS forms are denied.
 */
export const DAEMON_TMP_RUN_REGEX = '^(/private)?/tmp/cosmew-run-[0-9]+(/|$)';
export const DAEMON_TMP_RUN_CI_REGEX = `^(${caseInsensitive('/private')})?${caseInsensitive('/tmp/cosmew-run-')}([0-9]+|${caseInsensitive('user')})(/|$)`;

export const SYSTEM_ROOTS_NEVER_DENY_XDG = new Set([
  '/',
  '/tmp',
  '/private',
  '/private/tmp',
  '/var',
  '/private/var',
  '/Users',
  '/home',
]);

export function realPath(path: string): string | undefined {
  try {
    return typeof realpathSync.native === 'function' ? realpathSync.native(path) : realpathSync(path);
  } catch {
    return undefined;
  }
}

export function prefixOf(target: string): string {
  return target === '/' ? '/' : target + '/';
}

export function pathContains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(prefixOf(parent));
}

export function secretPatterns(): SecretPatterns {
  const deny = SECRET_FILE_RULES.map(rule => {
    const name = caseInsensitive(rule.value);
    if (rule.match === 'exact') return `/${name}$`;
    if (rule.match === 'prefix') return `/${name}[^/]${rule.value.endsWith('.') ? '+' : '*'}$`;
    return `${name}$`;
  });
  const except = SECRET_FILE_EXCEPTIONS.map(name => `/${caseInsensitive(name)}$`);
  return {deny, except};
}

/** Codex `seatbelt_base_policy.sbpl` sysctl allow-list. */
const SYSCTL_NAMES = [
  'hw.activecpu',
  'hw.busfrequency_compat',
  'hw.byteorder',
  'hw.cacheconfig',
  'hw.cachelinesize_compat',
  'hw.cpufamily',
  'hw.cpufrequency_compat',
  'hw.cputype',
  'hw.l1dcachesize_compat',
  'hw.l1icachesize_compat',
  'hw.l2cachesize_compat',
  'hw.l3cachesize_compat',
  'hw.logicalcpu_max',
  'hw.machine',
  'hw.model',
  'hw.memsize',
  'hw.ncpu',
  'hw.nperflevels',
  'hw.packages',
  'hw.pagesize_compat',
  'hw.pagesize',
  'hw.physicalcpu',
  'hw.physicalcpu_max',
  'hw.logicalcpu',
  'hw.cpufrequency',
  'hw.tbfrequency_compat',
  'hw.vectorunit',
  'machdep.cpu.brand_string',
  'kern.argmax',
  'kern.hostname',
  'kern.maxfilesperproc',
  'kern.maxproc',
  'kern.osproductversion',
  'kern.osrelease',
  'kern.ostype',
  'kern.osvariant_status',
  'kern.osversion',
  'kern.secure_kernel',
  'kern.sysv.semmns',
  'kern.usrstack64',
  'kern.version',
  'sysctl.proc_cputype',
  'vm.loadavg',
];
const SYSCTL_PREFIXES = [
  'hw.optional.arm.',
  'hw.optional.armv8_',
  'hw.perflevel',
  'kern.proc.pgrp.',
  'kern.proc.pid.',
  'net.routetable.',
];

/**
 * Mach services every command may use (Codex base + preferences policy, plus dirhelper for temp
 * dirs). `com.apple.FSEvents` is not in Codex's pinned policy; file watchers (Turbopack, Vite,
 * watchman) die with "unable to start FSEvent stream" without it. The service reports file-system
 * events of paths the process may already read; it grants no read or write itself (ADR 0053).
 */
const BASE_MACH_SERVICES = [
  'com.apple.FSEvents',
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.bsd.dirhelper',
  'com.apple.PowerManagement.control',
  'com.apple.cfprefsd.daemon',
  'com.apple.cfprefsd.agent',
];

/** Mach services needed for networking (Codex `seatbelt_network_policy.sbpl`); only with approval. */
const NETWORK_MACH_SERVICES = [
  'com.apple.bsd.dirhelper',
  'com.apple.system.opendirectoryd.membership',
  'com.apple.SecurityServer',
  'com.apple.networkd',
  'com.apple.ocspd',
  'com.apple.trustd.agent',
  'com.apple.SystemConfiguration.DNSConfiguration',
  'com.apple.SystemConfiguration.configd',
  'com.apple.dnssd.service',
];

const globalNames = (services: string[]) => services.map(name => `(global-name ${quote(name)})`).join(' ');

/**
 * Processes, signals and system services. There is no blanket `mach-lookup`: LaunchServices,
 * AppleEvents and the pasteboard (e.g. `open -a`) could otherwise start programs outside the sandbox.
 */
export function buildSeatbeltProcessRules(sandbox: CommandSandbox): string[] {
  const sysctls = [
    ...SYSCTL_NAMES.map(name => `(sysctl-name ${quote(name)})`),
    ...SYSCTL_PREFIXES.map(prefix => `(sysctl-name-prefix ${quote(prefix)})`),
  ].join(' ');
  return [
    '(allow process-exec process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    `(allow sysctl-read ${sysctls})`,
    '(allow sysctl-write (sysctl-name "kern.grade_cputype"))',
    '(allow iokit-open (iokit-registry-entry-class "RootDomainUserClient"))',
    // TLS trust and proxy configuration need these Mach services; they carry no network access of their own.
    `(allow mach-lookup ${globalNames(sandbox.proxyUrl ? [...BASE_MACH_SERVICES, ...NETWORK_MACH_SERVICES] : BASE_MACH_SERVICES)} (local-name "com.apple.cfprefsd.agent"))`,
    '(allow ipc-posix-sem)',
    '(allow ipc-posix-shm-read-data ipc-posix-shm-write-create ipc-posix-shm-write-unlink (ipc-posix-name-regex #"^/__KMP_REGISTERED_LIB_[0-9]+$"))',
    '(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))',
    '(allow user-preference-read)',
  ];
}

/** Only the session's own PTY (sandbox extension) and /dev/tty; ioctl works on inherited fds. */
export function buildSeatbeltTerminalRules(): string[] {
  return [
    '(allow pseudo-tty)',
    '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
    '(allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+") (extension "com.apple.sandbox.pty")))',
    '(allow file-ioctl (regex #"^/dev/ttys[0-9]+"))',
  ];
}
