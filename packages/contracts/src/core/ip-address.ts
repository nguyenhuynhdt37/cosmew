/**
 * Các hàm thuần JS/TS để phân tích địa chỉ IPv4/IPv6 và phân loại SSRF dùng chung giữa
 * `@cosmew/contracts`, `@cosmew/mcp`, `@cosmew/tools` và `@cosmew/cli`.
 *
 * Cố ý không dùng `node:net` để `@cosmew/contracts` giữ tính độc lập với runtime.
 */

export type Ipv4Octets = readonly [number, number, number, number];

export interface Ipv4ClassificationOptions {
  /** Chặn các dải TEST-NET theo RFC 5737 (192.0.0.0/16, 198.51.100.0/24, 203.0.113.0/24). Mặc định: `true`. */
  includeTestNets?: boolean;
  /** Chặn các dải dùng đặc biệt theo RFC 6890 (192.0.0.0/24, 192.88.99.0/24, 198.18.0.0/15). Mặc định: `true`. */
  includeSpecialUse?: boolean;
}

export interface Ipv6ParseOptions {
  /** Từ chối mã định danh vùng IPv6 (vd `fe80::1%en0`). Mặc định: `true`. */
  rejectZone?: boolean;
  /** Lược bỏ cặp ngoặc vuông `[...]` bao ngoài trước khi phân tích. Mặc định: `true`. */
  stripBrackets?: boolean;
}

export interface Ipv6PublicOptions {
  /**
   * Khi `true` (mặc định), từ chối toàn bộ dải cấp phát `2001:0000::/23` (`h1 < 0x0200`) cùng với
   * `2001:db8::/32`, `2002::/16` và `3fff::/20`. Khi `false`, chỉ từ chối các dải đặc biệt cụ thể
   * trong `2001::/16` (Teredo `2001::/32`, BMWG `2001:2::/48`, ORCHID `2001:10::/28` & `2001:20::/28`,
   * tài liệu `2001:db8::/32`), khớp ngữ nghĩa của `isPrivateAddress`.
   */
  rejectEntire2001LowBlock?: boolean;
}

export interface BlockedIpv6Options {
  /** Chặn mọi địa chỉ `::ffff:0:0/96` và `::ffff:0:0:0/96` ngay cả khi IPv4 nhúng bên trong là địa chỉ công khai. */
  blockAllIpv4Mapped?: boolean;
  /** Chặn dải địa chỉ tài liệu `2001:db8::/32`. Mặc định: `true`. */
  blockDocumentation?: boolean;
  /** Bộ phân loại tùy chỉnh cho phần đuôi IPv4 nhúng; mặc định chặn các dải IPv4 riêng/dành riêng cơ bản. */
  isBlockedEmbeddedIpv4?: (octets: Ipv4Octets) => boolean;
}

const DOTTED_QUAD_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEXTET_RE = /^[0-9a-f]{1,4}$/;

/** Bằng true khi `host` có cú pháp giống chuỗi IPv4 bốn octet ngăn cách dấu chấm (kể cả khi octet vượt 255). */
export function isDottedQuadLike(host: string): boolean {
  return DOTTED_QUAD_RE.test(host);
}

/** Phân tích địa chỉ IPv4 bốn octet chuẩn thành mảng 4 octet (`0..255`), hoặc `null` nếu không hợp lệ. */
export function parseIpv4Octets(raw: string): Ipv4Octets | null {
  const match = DOTTED_QUAD_RE.exec(raw);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return null;
  return [a, b, c, d];
}

/** Định dạng 4 octet IPv4 thành chuỗi bốn phần ngăn cách bằng dấu chấm chuẩn. */
export function formatIpv4Octets(octets: Ipv4Octets): string {
  return `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]}`;
}

/** Trích xuất 4 octet IPv4 32-bit ở cuối từ địa chỉ IPv6 gồm 8 hextet. */
export function extractEmbeddedIpv4Octets(hextets: readonly number[]): Ipv4Octets {
  const h6 = hextets[6]!;
  const h7 = hextets[7]!;
  return [(h6 >> 8) & 0xff, h6 & 0xff, (h7 >> 8) & 0xff, h7 & 0xff];
}

/** Bằng true đối với tiền tố chuẩn RFC 6052 `64:ff9b::/96`. */
export function isNat64WellKnownPrefix(hextets: readonly number[]): boolean {
  return (
    hextets.length === 8 &&
    hextets[0] === 0x0064 &&
    hextets[1] === 0xff9b &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0
  );
}

/** Phân tích địa chỉ IPv6 (có thể kèm đuôi IPv4 nhúng) thành 8 hextet 16-bit, hoặc `null`. */
export function parseIpv6Hextets(address: string, options?: Ipv6ParseOptions): number[] | null {
  const rejectZone = options?.rejectZone ?? true;
  const stripBrackets = options?.stripBrackets ?? true;
  let trimmed = address.trim().toLowerCase();
  if (stripBrackets) trimmed = trimmed.replace(/^\[|\]$/g, '');
  if (!trimmed) return null;
  if (rejectZone && trimmed.includes('%')) return null;
  const raw = trimmed.split('%')[0] ?? '';
  if (!raw || raw.includes(':::')) return null;

  let normalized = raw;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) return null;

  const parseGroup = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const group of groups) {
      if (!HEXTET_RE.test(group)) return null;
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };

  const left = parseGroup(halves[0]!);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;

  const right = parseGroup(halves[1]!);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/** Bằng true khi các octet IPv4 thuộc dải loopback, private, link-local, CGNAT, multicast, dùng đặc biệt hoặc TEST-NET. */
export function isNonPublicIpv4Octets(octets: Ipv4Octets, options?: Ipv4ClassificationOptions): boolean {
  const [a, b, c] = octets;
  const includeTestNets = options?.includeTestNets ?? true;
  const includeSpecialUse = options?.includeSpecialUse ?? true;

  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  ) {
    return true;
  }

  if (includeSpecialUse) {
    if ((a === 192 && b === 88 && c === 99) || (a === 198 && (b === 18 || b === 19))) return true;
  }

  if (includeTestNets) {
    return (a === 192 && b === 0) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }

  return includeSpecialUse && a === 192 && b === 0 && c === 0;
}

/** Chỉ bằng true cho IPv6 global unicast thuần (`2000::/3`) nằm ngoài các tiền tố dành riêng, chuyển tiếp và tài liệu. */
export function isPublicUnicastIpv6Hextets(hextets: readonly number[], options?: Ipv6PublicOptions): boolean {
  if (hextets.length !== 8) return false;
  const [h0, h1, h2] = hextets as [number, number, number, number, number, number, number, number];
  if ((h0 & 0xe000) !== 0x2000 || h0 === 0x2002) return false;
  if (options?.rejectEntire2001LowBlock ?? true) {
    if (h0 === 0x2001 && (h1 < 0x0200 || h1 === 0x0db8)) return false;
  } else if (h0 === 0x2001) {
    if (h1 === 0x0000) return false;
    if (h1 === 0x0002 && h2 === 0x0000) return false;
    if ((h1 & 0xfff0) === 0x0010 || (h1 & 0xfff0) === 0x0020) return false;
    if (h1 === 0x0db8) return false;
  }
  if (h0 === 0x3fff && (h1 & 0xf000) === 0x0000) return false;
  return true;
}

/**
 * Phân loại địa chỉ IPv6 (theo hextet) là bị chặn đối với endpoint HTTPS công khai (loopback, chưa chỉ định,
 * ULA, link-local, site-local, multicast, discard, tương thích IPv4, NAT64-private và tùy chọn
 * mọi địa chỉ ánh xạ/chuyển đổi IPv4 cùng dải tài liệu RFC 3849).
 */
export function isBlockedHttpsIpv6Hextets(hextets: readonly number[], options?: BlockedIpv6Options): boolean {
  if (hextets.length !== 8) return true;
  if (hextets.every(v => v === 0)) return true; // ::
  if (
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0 &&
    hextets[6] === 0 &&
    hextets[7] === 1
  ) {
    return true; // ::1
  }

  const isBlockedV4 =
    options?.isBlockedEmbeddedIpv4 ??
    ((octets: Ipv4Octets) => isNonPublicIpv4Octets(octets, {includeTestNets: false, includeSpecialUse: false}));
  const isIpv4Mapped =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0xffff;
  const isIpv4Translated =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0xffff &&
    hextets[5] === 0;
  const isIpv4Compatible =
    hextets[0] === 0 &&
    hextets[1] === 0 &&
    hextets[2] === 0 &&
    hextets[3] === 0 &&
    hextets[4] === 0 &&
    hextets[5] === 0;

  if (isIpv4Mapped || isIpv4Translated) {
    return options?.blockAllIpv4Mapped ? true : isBlockedV4(extractEmbeddedIpv4Octets(hextets));
  }
  if (isIpv4Compatible) return true;
  if (isNat64WellKnownPrefix(hextets)) {
    return isBlockedV4(extractEmbeddedIpv4Octets(hextets));
  }

  const h0 = hextets[0]!;
  const h1 = hextets[1]!;
  if ((h0 & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((h0 & 0xffc0) === 0xfe80) return true; // Dải link-local fe80::/10
  if ((h0 & 0xffc0) === 0xfec0) return true; // Dải site-local đã lỗi thời fec0::/10
  if ((h0 & 0xff00) === 0xff00) return true; // Multicast ff00::/8
  if (h0 === 0x0100 && h1 === 0 && hextets[2] === 0 && hextets[3] === 0) return true; // Dải discard 100::/64
  if ((options?.blockDocumentation ?? true) && h0 === 0x2001 && h1 === 0x0db8) return true; // 2001:db8::/32
  return false;
}
