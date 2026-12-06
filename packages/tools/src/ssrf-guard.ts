import {isIP} from 'node:net';

export interface ResolvedAddress {
  address: string;
  family: number;
}

const ipv4Octets = (address: string): [number, number, number, number] =>
  address.split('.').map(Number) as [number, number, number, number];

/** Parse an IPv6 address (optionally with embedded IPv4 tail) into 8 16-bit hextets. */
export function parseIpv6Hextets(address: string, options?: {rejectZone?: boolean}): number[] | null {
  const trimmed = address.trim().toLowerCase();
  if (options?.rejectZone && trimmed.includes('%')) return null;
  const raw = trimmed.split('%')[0] ?? '';
  if (!raw || raw.includes(':::')) return null;
  let normalized = raw;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon === -1) return null;
    const v4Part = normalized.slice(lastColon + 1);
    if (isIP(v4Part) !== 4) return null;
    const [a, b, c, d] = ipv4Octets(v4Part);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const parseGroup = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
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

function isNonPublicIpv4(a: number, b: number, c: number, includeTestNets: boolean): boolean {
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19))
  )
    return true;
  if (includeTestNets) {
    return (a === 192 && b === 0) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
  }
  return a === 192 && b === 0 && c === 0;
}

/**
 * Loopback, private, link-local, CGNAT, multicast, transition and reserved addresses (IPv4 and IPv6).
 * Preserves RFC 5737 TEST-NET allowance used by local sandbox proxy fixtures.
 */
export function isPrivateAddress(address: string): boolean {
  const lower = address.trim().toLowerCase();
  const bare = lower.split('%')[0] ?? '';
  if (isIP(bare) === 4) {
    const [a, b, c] = ipv4Octets(bare);
    return isNonPublicIpv4(a, b, c, false);
  }
  if (isIP(bare) === 6) {
    const hextets = parseIpv6Hextets(bare);
    if (!hextets) return true;
    const [h0, h1, h2] = hextets as [number, number, number, number, number, number, number, number];
    // Only global unicast 2000::/3 may ever be public; everything else (loopback ::1, unspecified ::,
    // IPv4-mapped ::ffff:0:0/96, IPv4-compatible, NAT64 64:ff9b::/96, ULA fc00::/7, link-local fe80::/10,
    // multicast ff00::/8, etc.) is rejected.
    if ((h0 & 0xe000) !== 0x2000) return true;
    // Reject special-purpose and transition ranges inside 2000::/3 (Teredo, BMWG, ORCHID, docs, 6to4).
    if (h0 === 0x2001 && h1 === 0x0000) return true;
    if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0x0000) return true;
    if (h0 === 0x2001 && ((h1 & 0xfff0) === 0x0010 || (h1 & 0xfff0) === 0x0020)) return true;
    if (h0 === 0x2001 && h1 === 0x0db8) return true;
    if (h0 === 0x2002) return true;
    if (h0 === 0x3fff && (h1 & 0xf000) === 0x0000) return true;
    return false;
  }
  return true;
}

/** Public destinations only. Deny ambiguous, special-purpose, documentation and IPv4-embedded IPv6 ranges. */
export function isPublicAddress(input: string): boolean {
  const ip = input.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(ip) === 4) {
    const [a, b, c] = ipv4Octets(ip);
    return !isNonPublicIpv4(a, b, c, true);
  }
  if (isIP(ip) !== 6 || ip.includes('%') || ip.includes('.')) return false;
  const hextets = parseIpv6Hextets(ip, {rejectZone: true});
  if (!hextets) return false;
  const [h0, h1] = hextets as [number, number, number, number, number, number, number, number];
  // Only native global unicast 2000::/3. Exclude 6to4, 2001:0000..01ff (Teredo/BMWG/ORCHID/special), docs.
  if ((h0 & 0xe000) !== 0x2000 || h0 === 0x2002) return false;
  if (h0 === 0x2001 && (h1 < 0x0200 || h1 === 0x0db8)) return false;
  if (h0 === 0x3fff && (h1 & 0xf000) === 0x0000) return false;
  return true;
}

/** True only for RFC 6052 Well-Known Prefix 64:ff9b::/96 wrapping a public IPv4 address. */
export function isPublicNat64Synthesized(address: ResolvedAddress): boolean {
  if (address.family !== 6 || isIP(address.address) !== 6) return false;
  const hextets = parseIpv6Hextets(address.address, {rejectZone: true});
  if (
    !hextets ||
    hextets[0] !== 0x0064 ||
    hextets[1] !== 0xff9b ||
    hextets[2] !== 0 ||
    hextets[3] !== 0 ||
    hextets[4] !== 0 ||
    hextets[5] !== 0
  )
    return false;
  const h6 = hextets[6]!;
  const h7 = hextets[7]!;
  const embeddedIpv4 = `${(h6 >> 8) & 0xff}.${h6 & 0xff}.${(h7 >> 8) & 0xff}.${h7 & 0xff}`;
  return isPublicAddress(embeddedIpv4);
}

/**
 * Validate a DNS answer set against SSRF rules before pinning a connection.
 * Every returned record must be valid and either directly public or (for hostnames) a public NAT64 synthesis;
 * returns only direct public addresses so connections never steer into private/transition space.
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

/** Create a Node `lookup` function pinned strictly to an already-vetted address. */
export function pinnedLookup(address: ResolvedAddress) {
  return ((_host: unknown, opts: unknown, callback: (error: Error | null, addr: unknown, family?: number) => void) => {
    const all = !!(opts && typeof opts === 'object' && 'all' in opts && (opts as {all: boolean}).all);
    if (all) callback(null, [{address: address.address, family: address.family}]);
    else callback(null, address.address, address.family);
  }) as never;
}
