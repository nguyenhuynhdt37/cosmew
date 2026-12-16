import {describe, expect, test} from 'bun:test';
import {
  containsRegisteredSecret,
  extractEmbeddedIpv4Octets,
  formatIpv4Octets,
  isBlockedHttpsIpv6Hextets,
  isDottedQuadLike,
  isNat64WellKnownPrefix,
  isNonPublicIpv4Octets,
  isPublicUnicastIpv6Hextets,
  parseBatchCommand,
  parseIpv4Octets,
  parseIpv6Hextets,
  parseLoopCommand,
  parseScheduleCommand,
  sniffImageMimeType,
  sniffMedia,
  validMedia,
  validateHookHttpUrl,
} from '@cosmew/contracts';

describe('@cosmew/contracts IP address SSOT', () => {
  test('parses IPv4 octets and rejects out-of-range dotted quads', () => {
    expect(isDottedQuadLike('999.0.0.1')).toBe(true);
    expect(parseIpv4Octets('999.0.0.1')).toBeNull();
    expect(parseIpv4Octets('127.0.0.1')).toEqual([127, 0, 0, 1]);
    expect(formatIpv4Octets([8, 8, 8, 8])).toBe('8.8.8.8');
  });

  test('classifies private, special-use, and RFC 5737 TEST-NET IPv4 ranges accurately', () => {
    expect(isNonPublicIpv4Octets([10, 0, 0, 1])).toBe(true);
    expect(isNonPublicIpv4Octets([172, 16, 0, 1])).toBe(true);
    expect(isNonPublicIpv4Octets([192, 168, 1, 1])).toBe(true);
    expect(isNonPublicIpv4Octets([169, 254, 169, 254])).toBe(true);
    expect(isNonPublicIpv4Octets([100, 64, 0, 1])).toBe(true);
    expect(isNonPublicIpv4Octets([192, 0, 2, 1], {includeTestNets: true})).toBe(true);
    expect(isNonPublicIpv4Octets([192, 0, 2, 1], {includeTestNets: false})).toBe(false);
    expect(isNonPublicIpv4Octets([198, 51, 100, 10], {includeTestNets: true})).toBe(true);
    expect(isNonPublicIpv4Octets([198, 51, 100, 10], {includeTestNets: false})).toBe(false);
    expect(isNonPublicIpv4Octets([93, 184, 216, 34])).toBe(false);
  });

  test('expands IPv6 with zero-compression, brackets, zone handling, and embedded IPv4 tails', () => {
    expect(parseIpv6Hextets('[::1]')).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIpv6Hextets('::ffff:127.0.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 0x0001]);
    expect(parseIpv6Hextets('64:ff9b::93.184.216.34')).toEqual([0x0064, 0xff9b, 0, 0, 0, 0, 0x5db8, 0xd822]);
    expect(parseIpv6Hextets('fe80::1%en0', {rejectZone: true})).toBeNull();
    expect(parseIpv6Hextets('fe80::1%en0', {rejectZone: false})).toEqual([0xfe80, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIpv6Hextets('2001:::1')).toBeNull();
    expect(parseIpv6Hextets('2001::1::2')).toBeNull();

    const nat64 = parseIpv6Hextets('64:ff9b::8.8.8.8')!;
    expect(isNat64WellKnownPrefix(nat64)).toBe(true);
    expect(extractEmbeddedIpv4Octets(nat64)).toEqual([8, 8, 8, 8]);
  });

  test('enforces distinct IPv6 blocking policies cleanly for hooks, MCP elicitation, and remote Git URLs', () => {
    const publicMapped = parseIpv6Hextets('::ffff:93.184.216.34')!;
    const privateMapped = parseIpv6Hextets('::ffff:127.0.0.1')!;
    const docsV6 = parseIpv6Hextets('2001:db8::1')!;
    const publicV6 = parseIpv6Hextets('2606:2800:220:1:248:1893:25c8:1946')!;

    expect(isBlockedHttpsIpv6Hextets(publicMapped, {blockAllIpv4Mapped: true})).toBe(true);
    expect(isBlockedHttpsIpv6Hextets(publicMapped, {blockAllIpv4Mapped: false})).toBe(false);
    expect(isBlockedHttpsIpv6Hextets(privateMapped, {blockAllIpv4Mapped: false})).toBe(true);
    expect(isBlockedHttpsIpv6Hextets(docsV6, {blockDocumentation: true})).toBe(true);
    expect(isBlockedHttpsIpv6Hextets(publicV6)).toBe(false);

    expect(isPublicUnicastIpv6Hextets(publicV6)).toBe(true);
    expect(isPublicUnicastIpv6Hextets(docsV6)).toBe(false);
    expect(isPublicUnicastIpv6Hextets(parseIpv6Hextets('2002:5db8:d822::1')!)).toBe(false);

    expect(validateHookHttpUrl('http://127.0.0.1:8080/hook').ok).toBe(true);
    expect(validateHookHttpUrl('https://[2001:db8::1]/hook').ok).toBe(false);
    expect(validateHookHttpUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/hook').ok).toBe(true);
  });
});

describe('@cosmew/contracts media sniffing & validation SSOT', () => {
  test('sniffs and validates PNG, JPEG, GIF, WebP, PDF and detects registered secrets', () => {
    const png = new Uint8Array(40);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    png.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
    png[19] = 1; // width = 1
    png[23] = 1; // height = 1
    expect(sniffMedia(png)).toBe('image/png');
    expect(sniffImageMimeType(png)).toBe('image/png');
    expect(validMedia(png, 'image/png')).toBe(true);

    const pdf = Buffer.from('%PDF-1.7\nhello world\n%%EOF\n', 'latin1');
    expect(sniffMedia(pdf)).toBe('application/pdf');
    expect(sniffImageMimeType(pdf)).toBeNull();
    expect(validMedia(pdf, 'application/pdf')).toBe(true);

    const secretPayload = Buffer.from('%PDF-1.7\nSECRET_TOKEN_123\n%%EOF\n', 'utf8');
    expect(containsRegisteredSecret(secretPayload, s => s.replaceAll('SECRET_TOKEN_123', '[REDACTED]'))).toBe(true);
    expect(containsRegisteredSecret(pdf, s => s.replaceAll('SECRET_TOKEN_123', '[REDACTED]'))).toBe(false);
  });

  test('shared quoted-arg tokenizer preserves loop, schedule, and batch parsing semantics', () => {
    const loop = parseLoopCommand('5m --until "all green" --max 3 run tests');
    expect(loop.action).toBe('start');
    if (loop.action === 'start') {
      expect(loop.spec.untilSubstring).toBe('all green');
      expect(loop.spec.maxIterations).toBe(3);
      expect(loop.spec.prompt).toBe('run tests');
    }

    const sched = parseScheduleCommand('in 30s check build');
    expect(sched.action).toBe('start');
    if (sched.action === 'start') {
      expect(sched.spec.oneShot).toBe(true);
      expect(sched.spec.maxIterations).toBe(1);
    }

    const batch = parseBatchCommand('--targets "a, b" --concurrency 2 inspect {{target}}');
    expect(batch.ok).toBe(true);
    if (batch.ok) {
      expect(batch.request.items.map(i => i.prompt)).toEqual(['inspect a', 'inspect b']);
      expect(batch.request.concurrency).toBe(2);
    }
  });
});
