import {ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';
import {
  isBlockedHttpsIpv6Hextets,
  isDottedQuadLike,
  isNonPublicIpv4Octets,
  parseIpv4Octets,
  parseIpv6Hextets,
} from '@cosmew/contracts';

function isPrivateOrBlockedIpv4(host: string): boolean {
  if (!isDottedQuadLike(host)) return false;
  const octets = parseIpv4Octets(host);
  return !octets || isNonPublicIpv4Octets(octets, {includeTestNets: false, includeSpecialUse: false});
}

function isBlockedHttpsIpv6(raw: string): boolean {
  const hextets = parseIpv6Hextets(raw);
  if (!hextets) return true;
  return isBlockedHttpsIpv6Hextets(hextets, {blockAllIpv4Mapped: true, blockDocumentation: false});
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
 * Kiểm tra đích elicitation chế độ URL của MCP: chỉ cho phép `https:` công khai (chặn địa chỉ private,
 * loopback, link-local và metadata) hoặc `http:` loopback không nhúng thông tin đăng nhập.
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
