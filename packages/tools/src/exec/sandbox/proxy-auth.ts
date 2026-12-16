import {lookup} from 'node:dns/promises';
import {BlockList, isIP} from 'node:net';
import {
  filterPublicResolvedAddresses,
  isPrivateAddress,
  isPublicAddress,
  isPublicNat64Synthesized,
  type ResolvedAddress,
} from '../../ssrf-guard';

export interface ProxyTarget {
  host: string;
  port: number;
}

export interface ProxyEvent extends ProxyTarget {
  allowed: boolean;
  reason: 'allowed' | 'denied' | 'private-address' | 'unresolved' | 'invalid-target';
}

export interface SandboxProxyOptions {
  /** Host này có được phép không? Trả về `false` để từ chối. Không được ném lỗi; nếu ném lỗi sẽ từ chối. */
  decide(target: ProxyTarget, signal: AbortSignal): Promise<boolean>;
  /** Hook audit: ghi nhận mọi quyết định. */
  onEvent?(event: ProxyEvent): void;
  /** Điểm chèn kiểm thử cho DNS. */
  resolve?(host: string): Promise<string[]>;
  /** Điểm chèn kiểm thử: viết lại đích đã ghim và đã thẩm định (production kết nối nguyên trạng). */
  dial?(address: string, port: number): {address: string; port: number};
  maxConnections?: number;
  idleTimeoutMs?: number;
}

const TEST_NET_RANGES = new BlockList();
TEST_NET_RANGES.addSubnet('192.0.2.0', 24, 'ipv4');
TEST_NET_RANGES.addSubnet('198.51.100.0', 24, 'ipv4');
TEST_NET_RANGES.addSubnet('203.0.113.0', 24, 'ipv4');
TEST_NET_RANGES.addSubnet('2001:db8::', 32, 'ipv6');

const HOST_PATTERN = /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/i;

export const defaultProxyResolve = async (host: string): Promise<string[]> =>
  (await lookup(host, {all: true, verbatim: true})).map(entry => entry.address);

function isAllowedFixtureAddress(addr: ResolvedAddress, literalIp: boolean): boolean {
  if (addr.family !== 4 && addr.family !== 6) return false;
  if (isPrivateAddress(addr.address)) return !literalIp && isPublicNat64Synthesized(addr);
  if (isPublicAddress(addr.address)) return true;
  return TEST_NET_RANGES.check(addr.address, addr.family === 6 ? 'ipv6' : 'ipv4');
}

/** `host:port` của đích CONNECT, hoặc `null` nếu không phải tên miền hay địa chỉ thuần. */
export function parseConnectTarget(text: string): ProxyTarget | null {
  const match = /^(\[[0-9a-fA-F:.]+\]|[^:\s]+):(\d{1,5})$/.exec(text.trim());
  if (!match) return null;
  const host = match[1]!
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
  const port = Number(match[2]);
  if (!host || !HOST_PATTERN.test(match[1]!) || port < 1 || port > 65535) return null;
  return {host, port};
}

/**
 * Cấp quyền, phân giải và ghim đích proxy của sandbox. Từ chối IP cục bộ/riêng dạng chữ trước
 * khi gọi `decide` và từ chối mọi bản ghi DNS phân giải sang vùng riêng tư/chuyển tiếp.
 */
export async function authorizeProxyTarget(params: {
  options: SandboxProxyOptions;
  resolve: (host: string) => Promise<string[]>;
  activeSocketCount: number;
  target: ProxyTarget | null;
  signal: AbortSignal;
}): Promise<{address: string; target: ProxyTarget} | {refusal: string; status: number}> {
  const {options, resolve, activeSocketCount, target, signal} = params;
  const report = (event: ProxyEvent) => options.onEvent?.(event);
  if (!target) return {status: 400, refusal: 'Invalid proxy target.'};
  if (activeSocketCount >= (options.maxConnections ?? 256)) {
    return {status: 503, refusal: 'Too many proxy connections.'};
  }
  // Từ chối các địa chỉ IP riêng/loopback/link-local/metadata dạng chữ trước khi gọi `decide` để
  // không bao giờ hỏi người dùng và không lưu IP riêng vào `allowedDomains`.
  const literalFamily = isIP(target.host);
  if (literalFamily !== 0) {
    const literalAddr: ResolvedAddress = {address: target.host, family: literalFamily};
    const literalAllowed = options.dial ? isAllowedFixtureAddress(literalAddr, true) : isPublicAddress(target.host);
    if (!literalAllowed) {
      report({...target, allowed: false, reason: 'private-address'});
      return {
        status: 403,
        refusal: `${target.host} resolves to a private or local address; the sandbox proxy does not reach those. Local servers are reached directly (localhost).`,
      };
    }
  }
  let allowed = false;
  try {
    allowed = await options.decide(target, signal);
  } catch {
    allowed = false;
  }
  if (!allowed) {
    report({...target, allowed: false, reason: 'denied'});
    return {status: 403, refusal: `Network access to ${target.host} was denied by the Cosmew sandbox.`};
  }
  let addresses: string[];
  try {
    addresses = isIP(target.host) ? [target.host] : await resolve(target.host);
  } catch {
    addresses = [];
  }
  if (!addresses.length) {
    report({...target, allowed: false, reason: 'unresolved'});
    return {status: 502, refusal: `Could not resolve ${target.host}.`};
  }
  const resolved: ResolvedAddress[] = addresses.map(address => ({address, family: isIP(address)}));
  const checked = filterPublicResolvedAddresses(target.host, resolved);
  let chosen: string | undefined;
  if (checked.ok) {
    chosen = checked.addresses[0]!.address;
  } else if (checked.reason === 'no-public') {
    // Mạng DNS64/NAT64 thuần chỉ trả về dải 64:ff9b::/96 bọc các địa chỉ IPv4 công cộng đã thẩm định.
    chosen = resolved[0]?.address;
  } else if (options.dial && checked.reason === 'private') {
    // Giữ lại fixture TEST-NET theo RFC 5737 / RFC 3849 khi ghép với `dial`, đồng thời từ chối kết quả riêng hoặc NAT64-private.
    const literalIp = isIP(target.host) !== 0;
    if (resolved.every(addr => isAllowedFixtureAddress(addr, literalIp))) {
      chosen = resolved.find(addr => !isPrivateAddress(addr.address))?.address ?? resolved[0]?.address;
    }
  }
  if (!chosen) {
    report({...target, allowed: false, reason: 'private-address'});
    return {
      status: 403,
      refusal: `${target.host} resolves to a private or local address; the sandbox proxy does not reach those. Local servers are reached directly (localhost).`,
    };
  }
  report({...target, allowed: true, reason: 'allowed'});
  return {address: chosen, target};
}
