import {realpathSync} from 'node:fs';
import type {CommandSandbox} from '@cosmew/contracts';
import {SECRET_FILE_EXCEPTIONS, SECRET_FILE_RULES} from '@cosmew/security';

export const PROTECTED_STATE_NAMES = 'cosmew|futryn|hannes';

/** Các mảnh regex khớp bảng tên tệp bí mật của tool đọc, không phân biệt hoa/thường. */
export interface SecretPatterns {
  deny: string[];
  except: string[];
}

export interface SeatbeltOptions {
  /** Chỉ các thư mục skill đã phát hiện. Tài nguyên ngoài workspace chỉ được đọc. */
  skillDirectories?: readonly string[];
  /** Tài nguyên skill của người dùng luôn chỉ đọc ngay cả khi home là workspace. */
  readOnlySkillDirectories?: readonly string[];
  /** Thư mục gốc workspace chuẩn hóa. */
  workspace: string;
  /** Thư mục state của Cosmew; không bao giờ được đọc hay ghi. */
  state?: string;
  /** Thư mục riêng theo từng runtime chứa HOME và TMPDIR của lệnh. */
  scratch: string;
  /** Thư mục home thật: các thư mục xác thực và tệp mang tên bí mật bên trong đều bị ẩn (ADR 0061). */
  home: string;
  /** Khi bật, các tệp dự án có tên bí mật cũng bị ẩn. */
  secrets?: SecretPatterns;
  /** Các tệp cụ thể không bao giờ được đọc hay ghi, ngay cả trong thư mục toolchain được lộ ra. */
  denied?: string[];
  /** Cho phép bind/kết nối localhost (mặc định true); các dịch vụ helper sẽ tắt tùy chọn này. */
  loopback?: boolean;
  /** Giá trị ghi đè tùy chọn cho bảo vệ `$XDG_RUNTIME_DIR`; mặc định là `process.env.XDG_RUNTIME_DIR`. */
  xdgRuntimeDir?: string;
}

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Regex không phân biệt hoa/thường cho chuỗi nguyên văn, vd: `.env` → `[.][eE][nN][vV]`. */
export const caseInsensitive = (text: string) =>
  [...text].map(ch => (/[a-z]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : escapeRegex(ch))).join('');

/** Regex SBPL cho glob tuyệt đối (`*` = trong một phân đoạn, `**` = xuyên phân đoạn); khớp đường dẫn và mọi thứ bên dưới. */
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
 * Xuất regex literal SBPL. Token regex thô `#"..."` trong TinyScheme trên macOS không thể biểu diễn
 * `"` (kể cả `\"` cũng đóng literal) hoặc byte điều khiển; khi xuất hiện, xuất chuỗi Scheme đã escape
 * `"..."`, vốn được `(regex ...)` hỗ trợ gốc và giải escape trước khi biên dịch POSIX ERE.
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
 * Thư mục Unix socket fallback do `backend-daemon` dùng khi `<stateDir>/run/backend-*.sock` vượt
 * giới hạn `sun_path` (ADR 0189). Cả dạng chuẩn hóa lẫn dạng không phân biệt hoa/thường trên APFS đều bị chặn.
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

/** Danh sách sysctl được phép theo `seatbelt_base_policy.sbpl` của Codex. */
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
 * Các dịch vụ Mach mọi lệnh được phép dùng (policy cơ sở + preferences của Codex, thêm dirhelper cho
 * thư mục tạm). `com.apple.FSEvents` không có trong policy ghim của Codex; các bộ theo dõi tệp (Turbopack,
 * Vite, watchman) sẽ chết với lỗi "unable to start FSEvent stream" nếu thiếu nó. Dịch vụ chỉ báo sự kiện
 * hệ thống tệp của các đường dẫn tiến trình vốn đã được đọc; tự nó không cấp quyền đọc hay ghi (ADR 0053).
 */
const BASE_MACH_SERVICES = [
  'com.apple.FSEvents',
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.bsd.dirhelper',
  'com.apple.PowerManagement.control',
  'com.apple.cfprefsd.daemon',
  'com.apple.cfprefsd.agent',
];

/** Các dịch vụ Mach cần cho kết nối mạng (`seatbelt_network_policy.sbpl` của Codex); chỉ bật khi được duyệt. */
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
 * Tiến trình, tín hiệu và dịch vụ hệ thống. Không cấp `mach-lookup` tràn lan: nếu không, LaunchServices,
 * AppleEvents và pasteboard (vd: `open -a`) có thể khởi chạy chương trình bên ngoài sandbox.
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
    // Xác thực TLS và cấu hình proxy cần các dịch vụ Mach này; tự chúng không cung cấp quyền truy cập mạng.
    `(allow mach-lookup ${globalNames(sandbox.proxyUrl ? [...BASE_MACH_SERVICES, ...NETWORK_MACH_SERVICES] : BASE_MACH_SERVICES)} (local-name "com.apple.cfprefsd.agent"))`,
    '(allow ipc-posix-sem)',
    '(allow ipc-posix-shm-read-data ipc-posix-shm-write-create ipc-posix-shm-write-unlink (ipc-posix-name-regex #"^/__KMP_REGISTERED_LIB_[0-9]+$"))',
    '(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))',
    '(allow user-preference-read)',
  ];
}

/** Chỉ PTY riêng của session (sandbox extension) và /dev/tty; ioctl hoạt động trên các fd kế thừa. */
export function buildSeatbeltTerminalRules(): string[] {
  return [
    '(allow pseudo-tty)',
    '(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))',
    '(allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+") (extension "com.apple.sandbox.pty")))',
    '(allow file-ioctl (regex #"^/dev/ttys[0-9]+"))',
  ];
}
