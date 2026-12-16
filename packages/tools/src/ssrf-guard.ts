import {isIP} from 'node:net';
import {
  extractEmbeddedIpv4Octets,
  formatIpv4Octets,
  isNat64WellKnownPrefix,
  isNonPublicIpv4Octets,
  isPublicUnicastIpv6Hextets,
  parseIpv4Octets,
  parseIpv6Hextets as parseIpv6HextetsCore,
} from '@cosmew/contracts';

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** Phân tích địa chỉ IPv6 (tuỳ chọn kèm đuôi IPv4 nhúng) thành 8 hextet 16-bit. */
export function parseIpv6Hextets(address: string, options?: {rejectZone?: boolean}): number[] | null {
  return parseIpv6HextetsCore(address, {
    stripBrackets: false,
    rejectZone: options?.rejectZone ?? false,
  });
}

/**
 * Các địa chỉ loopback, private, link-local, CGNAT, multicast, chuyển tiếp và dành riêng (IPv4 và IPv6).
 * Giữ lại ngoại lệ RFC 5737 TEST-NET phục vụ các fixture proxy sandbox cục bộ.
 */
export function isPrivateAddress(address: string): boolean {
  const lower = address.trim().toLowerCase();
  const bare = lower.split('%')[0] ?? '';
  if (isIP(bare) === 4) {
    const octets = parseIpv4Octets(bare);
    return !octets || isNonPublicIpv4Octets(octets, {includeTestNets: false, includeSpecialUse: true});
  }
  if (isIP(bare) === 6) {
    const hextets = parseIpv6Hextets(bare);
    return !hextets || !isPublicUnicastIpv6Hextets(hextets, {rejectEntire2001LowBlock: false});
  }
  return true;
}

/** Chỉ cho phép đích công cộng. Từ chối dải mơ hồ, mục đích đặc biệt, tài liệu và IPv6 nhúng IPv4. */
export function isPublicAddress(input: string): boolean {
  const ip = input.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(ip) === 4) {
    const octets = parseIpv4Octets(ip);
    return !!octets && !isNonPublicIpv4Octets(octets, {includeTestNets: true, includeSpecialUse: true});
  }
  if (isIP(ip) !== 6 || ip.includes('%') || ip.includes('.')) return false;
  const hextets = parseIpv6Hextets(ip, {rejectZone: true});
  return !!hextets && isPublicUnicastIpv6Hextets(hextets, {rejectEntire2001LowBlock: true});
}

/** Chỉ trả về true với tiền tố chuẩn RFC 6052 64:ff9b::/96 bọc một địa chỉ IPv4 công cộng. */
export function isPublicNat64Synthesized(address: ResolvedAddress): boolean {
  if (address.family !== 6 || isIP(address.address) !== 6) return false;
  const hextets = parseIpv6Hextets(address.address, {rejectZone: true});
  if (!hextets || !isNat64WellKnownPrefix(hextets)) return false;
  return isPublicAddress(formatIpv4Octets(extractEmbeddedIpv4Octets(hextets)));
}

/**
 * Xác thực tập kết quả DNS theo quy tắc SSRF trước khi ghim kết nối.
 * Mọi bản ghi trả về phải hợp lệ và là địa chỉ công cộng trực tiếp hoặc (với hostname) tổng hợp NAT64 công cộng;
 * chỉ trả về địa chỉ công cộng trực tiếp để kết nối không bao giờ lái sang không gian private/chuyển tiếp.
 */
export function filterPublicResolvedAddresses(
  host: string,
  resolved: readonly ResolvedAddress[],
): {ok: true; addresses: ResolvedAddress[]} | {ok: false; reason: 'empty' | 'private' | 'no-public'} {
  if (!resolved.length) return {ok: false, reason: 'empty'};
  const literalIp = isIP(host) !== 0;
  const hasInvalidOrPrivate = resolved.some(
    addr =>
      isIP(addr.address) !== addr.family ||
      (!isPublicAddress(addr.address) && (literalIp || !isPublicNat64Synthesized(addr))),
  );
  if (hasInvalidOrPrivate) return {ok: false, reason: 'private'};
  const addresses = resolved.filter(addr => isPublicAddress(addr.address));
  if (!addresses.length) return {ok: false, reason: 'no-public'};
  return {ok: true, addresses};
}

/** Tạo hàm `lookup` của Node ghim chặt vào một địa chỉ đã qua thẩm định. */
export function pinnedLookup(address: ResolvedAddress) {
  return ((_host: unknown, opts: unknown, callback: (error: Error | null, addr: unknown, family?: number) => void) => {
    const all = !!(opts && typeof opts === 'object' && 'all' in opts && (opts as {all: boolean}).all);
    if (all) callback(null, [{address: address.address, family: address.family}]);
    else callback(null, address.address, address.family);
  }) as never;
}
