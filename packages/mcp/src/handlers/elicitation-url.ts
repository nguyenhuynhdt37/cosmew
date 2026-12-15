import {ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';

function isPrivateOrBlockedIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if ([a, b, c, d].some(n => n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hextets(raw: string): number[] | undefined {
  const cleaned = raw.replace(/^\[|\]$/g, '').toLowerCase();
  if (!cleaned || cleaned.includes('%')) return undefined;
  let working = cleaned;
  let ipv4Tail: [number, number] | undefined;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Part);
    if (!match) return undefined;
    const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
    if (octets.some(n => n < 0 || n > 255)) return undefined;
    ipv4Tail = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    working = working.slice(0, lastColon);
    if (working.endsWith(':')) working += ':';
  }
  const doubleColonParts = working.split('::');
  if (doubleColonParts.length > 2) return undefined;
  const parseGroup = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };
  const targetLen = ipv4Tail ? 6 : 8;
  let hextets: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroup(doubleColonParts[0]!);
    const right = parseGroup(doubleColonParts[1]!);
    if (!left || !right || left.length + right.length >= targetLen) return undefined;
    const missing = targetLen - left.length - right.length;
    hextets = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseGroup(doubleColonParts[0]!);
    if (!full || full.length !== targetLen) return undefined;
    hextets = full;
  }
  return ipv4Tail ? [...hextets, ipv4Tail[0], ipv4Tail[1]] : hextets;
}

function isBlockedHttpsIpv6(raw: string): boolean {
  const h = expandIpv6Hextets(raw);
  if (!h) return true;
  if (h.every(v => v === 0)) return true; // ::
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0 && h[6] === 0 && h[7] === 1) {
    return true; // ::1
  }
  // Block all IPv4-mapped (::ffff:0:0/96), IPv4-translated, NAT64-private, and IPv4-compatible (::/96) forms.
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) return true;
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) return true;
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true;
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    const dotted = `${(h[6]! >> 8) & 0xff}.${h[6]! & 0xff}.${(h[7]! >> 8) & 0xff}.${h[7]! & 0xff}`;
    return isPrivateOrBlockedIpv4(dotted);
  }
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((h[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10
  if ((h[0]! & 0xff00) === 0xff00) return true; // ff00::/8
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64
  return false;
}

function isBlockedHttpsHost(rawHost: string): boolean {
  const host = rawHost
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '')
    .toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog'
  ) {
    return true;
  }
  if (host.includes(':')) return isBlockedHttpsIpv6(host);
  return isPrivateOrBlockedIpv4(host);
}

/**
 * Validates an MCP URL-mode elicitation target: only public `https:` (blocking private, loopback,
 * link-local, and metadata addresses) or loopback `http:` without embedded credentials.
 */
export function validateElicitationUrl(rawUrl: string): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048 || /[\x00-\x1f\x7f]/.test(rawUrl)) {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL is invalid or exceeds length limit.');
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL could not be parsed.');
  }
  if (url.username || url.password) {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL must not embed credentials.');
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  if (url.protocol === 'https:') {
    if (host.length === 0 || isBlockedHttpsHost(host)) {
      throw new McpError(
        ErrorCode.InvalidParams,
        'Elicitation HTTPS URL must target a public host (private, loopback, link-local, and metadata hosts are blocked).',
      );
    }
    return url;
  }
  if (url.protocol === 'http:' && isLoopback) return url;
  throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL must use public https: or loopback http:.');
}
