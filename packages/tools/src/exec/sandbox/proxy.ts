import {randomBytes} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {chmodSync, mkdirSync, rmSync, unlinkSync} from 'node:fs';
import {createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse} from 'node:http';
import {BlockList, connect, isIP, type Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {
  filterPublicResolvedAddresses,
  isPrivateAddress,
  isPublicAddress,
  isPublicNat64Synthesized,
  type ResolvedAddress,
} from '../../ssrf-guard';

const TEST_NET_RANGES = new BlockList();
TEST_NET_RANGES.addSubnet('192.0.2.0', 24, 'ipv4');
TEST_NET_RANGES.addSubnet('198.51.100.0', 24, 'ipv4');
TEST_NET_RANGES.addSubnet('203.0.113.0', 24, 'ipv4');
TEST_NET_RANGES.addSubnet('2001:db8::', 32, 'ipv6');

function isAllowedFixtureAddress(addr: ResolvedAddress, literalIp: boolean): boolean {
  if (addr.family !== 4 && addr.family !== 6) return false;
  if (isPrivateAddress(addr.address)) return !literalIp && isPublicNat64Synthesized(addr);
  if (isPublicAddress(addr.address)) return true;
  return TEST_NET_RANGES.check(addr.address, addr.family === 6 ? 'ipv6' : 'ipv4');
}

export {isPrivateAddress};

/**
 * The sandbox network gate (ADR 0061, Claude Code's sandbox proxy). Commands in the OS sandbox have
 * no direct network: Seatbelt lets them reach only loopback, which includes this proxy. HTTPS goes
 * through `CONNECT host:port` (a tunnel, no TLS interception), plain HTTP through absolute-URI
 * requests. Every new host asks `decide`; an allowed one is resolved HERE and the connection is
 * pinned to the answer, so a hostname that resolves to a private, loopback or link-local address is
 * refused (no DNS rebinding into the LAN or a metadata service). Pure Node built-ins.
 */

export interface ProxyTarget {
  host: string;
  port: number;
}

export interface ProxyEvent extends ProxyTarget {
  allowed: boolean;
  reason: 'allowed' | 'denied' | 'private-address' | 'unresolved' | 'invalid-target';
}

export interface SandboxProxyOptions {
  /** Is this host allowed? Resolve `false` for deny. Must never throw; a throw denies. */
  decide(target: ProxyTarget, signal: AbortSignal): Promise<boolean>;
  /** Audit hook: every decision. */
  onEvent?(event: ProxyEvent): void;
  /** Test seam for DNS. */
  resolve?(host: string): Promise<string[]>;
  /** Test seam: rewrite the pinned, already vetted destination (production connects to it as is). */
  dial?(address: string, port: number): {address: string; port: number};
  maxConnections?: number;
  idleTimeoutMs?: number;
}

const defaultResolve = async (host: string): Promise<string[]> =>
  (await lookup(host, {all: true, verbatim: true})).map(entry => entry.address);

const HOST_PATTERN = /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/i;

/** `host:port` of a CONNECT target, or `null` when it is not a plain name or address. */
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

export class SandboxProxy {
  private server: Server | undefined;
  private starting: Promise<string> | undefined;
  private unixServer: Server | undefined;
  private unixStarting: Promise<string> | undefined;
  private unixSocketPath: string | undefined;
  private unixSocketOwnedDir: string | undefined;
  private readonly sockets = new Set<Socket>();
  private readonly resolve: (host: string) => Promise<string[]>;

  constructor(private readonly options: SandboxProxyOptions) {
    this.resolve = options.resolve ?? defaultResolve;
  }

  private createProxyHttpServer(): Server {
    const server = createServer((req, res) => void this.forward(req, res));
    server.on('connect', (req, socket, head) => void this.tunnel(req, socket as Socket, head));
    server.on('clientError', (_error, socket) => socket.destroy());
    return server;
  }

  /** Start once; resolves the loopback URL commands use as their proxy. */
  start(): Promise<string> {
    this.starting ??= new Promise<string>((resolve, reject) => {
      const server = this.createProxyHttpServer();
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        this.server = server;
        const address = server.address();
        if (address && typeof address === 'object') resolve(`http://127.0.0.1:${address.port}`);
        else reject(new Error('proxy did not bind'));
      });
    }).catch(error => {
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  /**
   * Start a Unix domain socket listener sharing the exact same domain policy, DNS pinning,
   * and connection accounting as `start()`, for bridging into Linux `bwrap --unshare-net` (ADR 0123).
   */
  startUnix(socketPath?: string): Promise<string> {
    this.unixStarting ??= new Promise<string>((resolve, reject) => {
      let targetPath = socketPath;
      let ownedDir: string | undefined;
      if (!targetPath) {
        const tag = `cmw-px-${randomBytes(4).toString('hex')}`;
        const preferred = join(tmpdir(), tag, 'p.sock');
        // Keep well under Linux UNIX_PATH_MAX (108 bytes) and macOS sun_path (104 bytes).
        const candidate = Buffer.byteLength(preferred) <= 96 ? preferred : join('/tmp', tag, 'p.sock');
        ownedDir = dirname(candidate);
        mkdirSync(ownedDir, {recursive: true, mode: 0o700});
        chmodSync(ownedDir, 0o700);
        targetPath = candidate;
      } else {
        if (Buffer.byteLength(targetPath) > 100) {
          reject(new Error('Unix socket path exceeds platform limit'));
          return;
        }
        mkdirSync(dirname(targetPath), {recursive: true, mode: 0o700});
        try {
          unlinkSync(targetPath);
        } catch {
          /* ignore absent socket */
        }
      }
      const server = this.createProxyHttpServer();
      server.once('error', error => {
        if (ownedDir) rmSync(ownedDir, {recursive: true, force: true});
        reject(error);
      });
      server.listen(targetPath, () => {
        try {
          chmodSync(targetPath!, 0o600);
        } catch {
          /* best effort on non-POSIX filesystems */
        }
        this.unixServer = server;
        this.unixSocketPath = targetPath;
        this.unixSocketOwnedDir = ownedDir;
        resolve(targetPath!);
      });
    }).catch(error => {
      this.unixStarting = undefined;
      throw error;
    });
    return this.unixStarting;
  }

  async stop(): Promise<void> {
    const server = this.server;
    const unixServer = this.unixServer;
    const unixPath = this.unixSocketPath;
    const unixDir = this.unixSocketOwnedDir;
    this.server = undefined;
    this.starting = undefined;
    this.unixServer = undefined;
    this.unixStarting = undefined;
    this.unixSocketPath = undefined;
    this.unixSocketOwnedDir = undefined;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    const closes: Promise<void>[] = [];
    if (server) closes.push(new Promise<void>(resolve => server.close(() => resolve())));
    if (unixServer) closes.push(new Promise<void>(resolve => unixServer.close(() => resolve())));
    await Promise.all(closes);
    if (unixPath) {
      try {
        unlinkSync(unixPath);
      } catch {
        /* already removed */
      }
    }
    if (unixDir) rmSync(unixDir, {recursive: true, force: true});
  }

  private track(socket: Socket): void {
    if (this.sockets.has(socket)) return;
    this.sockets.add(socket);
    socket.setTimeout(this.options.idleTimeoutMs ?? 300_000, () => socket.destroy());
    socket.once('close', () => this.sockets.delete(socket));
  }

  /** Allow, resolve and pin: the address to connect to, or the refusal. */
  private async authorize(
    target: ProxyTarget | null,
    signal: AbortSignal,
  ): Promise<{address: string; target: ProxyTarget} | {refusal: string; status: number}> {
    const report = (event: ProxyEvent) => this.options.onEvent?.(event);
    if (!target) return {status: 400, refusal: 'Invalid proxy target.'};
    if (this.sockets.size >= (this.options.maxConnections ?? 256))
      return {status: 503, refusal: 'Too many proxy connections.'};
    // Reject literal private/loopback/link-local/metadata IP addresses before invoking `decide` so
    // the user is never prompted and private IPs are never persisted into `allowedDomains`.
    const literalFamily = isIP(target.host);
    if (literalFamily !== 0) {
      const literalAddr: ResolvedAddress = {address: target.host, family: literalFamily};
      const literalAllowed = this.options.dial
        ? isAllowedFixtureAddress(literalAddr, true)
        : isPublicAddress(target.host);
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
      allowed = await this.options.decide(target, signal);
    } catch {
      allowed = false;
    }
    if (!allowed) {
      report({...target, allowed: false, reason: 'denied'});
      return {status: 403, refusal: `Network access to ${target.host} was denied by the Cosmew sandbox.`};
    }
    let addresses: string[];
    try {
      addresses = isIP(target.host) ? [target.host] : await this.resolve(target.host);
    } catch {
      addresses = [];
    }
    if (!addresses.length) {
      report({...target, allowed: false, reason: 'unresolved'});
      return {status: 502, refusal: `Could not resolve ${target.host}.`};
    }
    const resolved: ResolvedAddress[] = addresses.map(address => ({
      address,
      family: isIP(address),
    }));
    const checked = filterPublicResolvedAddresses(target.host, resolved);
    let chosen: string | undefined;
    if (checked.ok) {
      chosen = checked.addresses[0]!.address;
    } else if (checked.reason === 'no-public') {
      // Pure DNS64/NAT64 networks return only 64:ff9b::/96 wrapping vetted public IPv4 addresses.
      chosen = resolved[0]?.address;
    } else if (this.options.dial && checked.reason === 'private') {
      // Preserve RFC 5737 / RFC 3849 TEST-NET fixtures paired with `dial`, while rejecting private or NAT64-private answers.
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

  private async tunnel(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
    this.track(client);
    client.on('error', () => client.destroy());
    const controller = new AbortController();
    client.once('close', () => controller.abort());
    const result = await this.authorize(parseConnectTarget(req.url ?? ''), controller.signal);
    if ('refusal' in result) {
      if (!client.destroyed)
        client.end(
          `HTTP/1.1 ${result.status} Refused\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${result.refusal}\n`,
        );
      return;
    }
    if (client.destroyed) return;
    const dest = this.options.dial?.(result.address, result.target.port) ?? {
      address: result.address,
      port: result.target.port,
    };
    const upstream = connect({host: dest.address, port: dest.port});
    this.track(upstream);
    let connected = false;
    upstream.once('connect', () => {
      connected = true;
      if (client.destroyed) {
        upstream.destroy();
        return;
      }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => {
      if (!connected) {
        if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      } else {
        client.destroy();
      }
      upstream.destroy();
    });
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
  }

  private async forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.socket) this.track(req.socket);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    let url: URL | undefined;
    try {
      url = new URL(req.url ?? '');
    } catch {
      /* origin-form request: not a proxy request */
    }
    const fail = (status: number, text: string) => {
      if (res.destroyed) return;
      if (!res.headersSent) {
        res.writeHead(status, {'Content-Type': 'text/plain', Connection: 'close'});
        res.end(text + '\n');
      } else {
        res.destroy();
      }
    };
    if (!url || url.protocol !== 'http:' || url.username || url.password)
      return fail(400, 'The Cosmew sandbox proxy forwards http:// URLs and CONNECT tunnels only.');
    const port = url.port ? Number(url.port) : 80;
    const host = url.hostname
      .replace(/^\[|\]$/g, '')
      .toLowerCase()
      .replace(/\.$/, '');
    const result = await this.authorize(
      parseConnectTarget(`${host.includes(':') ? `[${host}]` : host}:${port}`),
      controller.signal,
    );
    if (req.destroyed || res.destroyed) return;
    if ('refusal' in result) return fail(result.status, result.refusal);
    const dest = this.options.dial?.(result.address, port) ?? {address: result.address, port};
    const headers = {...req.headers};
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    headers.host = url.host;
    const upstream = httpRequest(
      {host: dest.address, port: dest.port, method: req.method, path: url.pathname + url.search, headers},
      response => {
        if (res.destroyed) {
          response.destroy();
          return;
        }
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      },
    );
    upstream.once('socket', socket => this.track(socket));
    upstream.on('error', () => fail(502, 'Bad gateway.'));
    res.once('close', () => upstream.destroy());
    req.pipe(upstream);
  }
}

/** Environment that points a command's HTTP clients at the proxy; loopback stays direct. */
export function proxyEnvironment(url: string): Record<string, string> {
  const noProxy = 'localhost,127.0.0.1,::1,[::1]';
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    ALL_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    all_proxy: url,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
  };
}
