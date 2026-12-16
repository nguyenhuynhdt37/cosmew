import {lookup} from 'node:dns/promises';
import {BlockList, isIP} from 'node:net';

export type McpOAuthLookup = (hostname: string) => Promise<readonly {address: string; family: number}[]>;
export interface ResolvedOAuthAddress {
  address: string;
  family: number;
}

export const OAUTH_FETCH_TIMEOUT_MS = 30_000;

const privateAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  privateAddresses.addSubnet(network, prefix, 'ipv4');

const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
privateAddresses.addSubnet('2001::', 23, 'ipv6');
privateAddresses.addSubnet('2001:2::', 48, 'ipv6');
privateAddresses.addSubnet('2001:10::', 28, 'ipv6');
privateAddresses.addSubnet('2001:20::', 28, 'ipv6');
privateAddresses.addSubnet('2001:db8::', 32, 'ipv6');
privateAddresses.addSubnet('2002::', 16, 'ipv6');
privateAddresses.addSubnet('3fff::', 20, 'ipv6');

function parseIpv6Hextets(raw: string): number[] | undefined {
  const input = raw.trim().toLowerCase();
  if (!input || input.includes('%') || input.includes(':::') || isIP(input) !== 6) return undefined;
  let normalized = input;
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon < 0) return undefined;
    const v4Part = normalized.slice(lastColon + 1);
    if (isIP(v4Part) !== 4) return undefined;
    const [a, b, c, d] = v4Part.split('.').map(Number) as [number, number, number, number];
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return undefined;
  const parseGroup = (part: string): number[] | undefined => {
    if (!part) return [];
    const groups = part.split(':');
    const out: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return undefined;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const left = parseGroup(halves[0]!);
  if (!left) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const right = parseGroup(halves[1]!);
  if (!right) return undefined;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return undefined;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isDirectPublicAddress(address: string, family: number): boolean {
  if (family === 4) return isIP(address) === 4 && !privateAddresses.check(address, 'ipv4');
  if (family === 6) {
    return (
      isIP(address) === 6 &&
      !address.includes('%') &&
      globalV6.check(address, 'ipv6') &&
      !privateAddresses.check(address, 'ipv6')
    );
  }
  return false;
}

/** True only for RFC 6052 Well-Known Prefix 64:ff9b::/96 wrapping a public IPv4 address. */
function isPublicNat64Synthesized(address: string, family: number): boolean {
  if (family !== 6 || isIP(address) !== 6) return false;
  const hextets = parseIpv6Hextets(address);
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
  return isIP(embeddedIpv4) === 4 && !privateAddresses.check(embeddedIpv4, 'ipv4');
}

export function isMcpLoopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

function orderValidatedAddresses(addresses: readonly ResolvedOAuthAddress[]): ResolvedOAuthAddress[] {
  const seen = new Set<string>();
  const direct: ResolvedOAuthAddress[] = [];
  const nat64: ResolvedOAuthAddress[] = [];
  for (const item of addresses) {
    if (seen.has(item.address)) continue;
    seen.add(item.address);
    if (isDirectPublicAddress(item.address, item.family)) direct.push(item);
    else nat64.push(item);
  }
  if (direct.length <= 1) return [...direct, ...nat64];
  const primaryFamily = direct[0]!.family;
  const primary = direct.filter(item => item.family === primaryFamily);
  const secondary = direct.filter(item => item.family !== primaryFamily);
  const interleaved: ResolvedOAuthAddress[] = [];
  for (let i = 0; i < Math.max(primary.length, secondary.length); i++) {
    if (i < primary.length) interleaved.push(primary[i]!);
    if (i < secondary.length) interleaved.push(secondary[i]!);
  }
  return [...interleaved, ...nat64];
}

export async function validateMcpOAuthFetchTargets(
  root: URL,
  target: URL,
  resolve: McpOAuthLookup = hostname => lookup(hostname, {all: true, verbatim: true}),
  cancellation?: AbortSignal | null,
): Promise<readonly ResolvedOAuthAddress[]> {
  const reject = () => {
    throw new Error('MCP_OAUTH_NETWORK_DENIED');
  };
  const signal = cancellation
    ? AbortSignal.any([cancellation, AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS)])
    : AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS);
  if (signal.aborted) reject();
  if (target.username || target.password || target.hash) reject();
  if (isMcpLoopback(target)) {
    if (!isMcpLoopback(root) || !['http:', 'https:'].includes(target.protocol)) reject();
    if (target.hostname === 'localhost') {
      return [
        {address: '127.0.0.1', family: 4},
        {address: '::1', family: 6},
      ];
    }
    return [{address: target.hostname === '[::1]' ? '::1' : '127.0.0.1', family: target.hostname === '[::1]' ? 6 : 4}];
  }
  if (target.protocol !== 'https:') reject();
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host)
    ? [{address: host, family: isIP(host)}]
    : await new Promise<readonly ResolvedOAuthAddress[]>((accept, rejectLookup) => {
        const aborted = () => rejectLookup(new Error('MCP_OAUTH_NETWORK_DENIED'));
        signal.addEventListener('abort', aborted, {once: true});
        Promise.resolve()
          .then(() => {
            if (signal.aborted) throw new Error('MCP_OAUTH_NETWORK_DENIED');
            return resolve(host);
          })
          .then(accept, rejectLookup)
          .finally(() => signal.removeEventListener('abort', aborted));
      });
  if (signal.aborted) reject();
  if (!addresses.length) reject();
  const literalIp = isIP(host) !== 0;
  for (const {address, family} of addresses) {
    if (!isDirectPublicAddress(address, family) && (literalIp || !isPublicNat64Synthesized(address, family))) {
      reject();
    }
  }
  return orderValidatedAddresses(addresses);
}
