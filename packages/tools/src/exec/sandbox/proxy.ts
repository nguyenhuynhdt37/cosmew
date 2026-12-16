import {randomBytes} from 'node:crypto';
import {chmodSync, mkdirSync, rmSync, unlinkSync} from 'node:fs';
import {createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse} from 'node:http';
import {connect, type Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {isPrivateAddress} from '../../ssrf-guard';
import {
  authorizeProxyTarget,
  defaultProxyResolve,
  parseConnectTarget,
  type ProxyEvent,
  type ProxyTarget,
  type SandboxProxyOptions,
} from './proxy-auth';

export {isPrivateAddress, parseConnectTarget, type ProxyEvent, type ProxyTarget, type SandboxProxyOptions};

/**
 * Cổng mạng của sandbox (ADR 0061, theo proxy sandbox của Claude Code). Lệnh trong OS sandbox không
 * có mạng trực tiếp: Seatbelt chỉ cho phép loopback, bao gồm proxy này. HTTPS đi qua đường hầm
 * `CONNECT host:port` (không chặn giải mã TLS), HTTP thuần đi qua yêu cầu URI tuyệt đối. Mọi host
 * mới đều hỏi `decide`; host được phép sẽ phân giải TẠI ĐÂY và ghim kết nối vào kết quả đó, nên
 * hostname phân giải sang địa chỉ riêng, loopback hay link-local bị từ chối (ngăn DNS rebinding vào
 * LAN hoặc dịch vụ metadata). Thuần module tích hợp sẵn của Node.
 */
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
    this.resolve = options.resolve ?? defaultProxyResolve;
  }

  private createProxyHttpServer(): Server {
    const server = createServer((req, res) => void this.forward(req, res));
    server.on('connect', (req, socket, head) => void this.tunnel(req, socket as Socket, head));
    server.on('clientError', (_error, socket) => socket.destroy());
    return server;
  }

  /** Khởi động một lần; trả về URL loopback mà các lệnh dùng làm proxy. */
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
   * Khởi động bộ lắng nghe Unix domain socket dùng chung đúng policy tên miền, cơ chế ghim DNS
   * và bộ đếm kết nối như `start()`, để bắc cầu vào Linux `bwrap --unshare-net` (ADR 0123).
   */
  startUnix(socketPath?: string): Promise<string> {
    this.unixStarting ??= new Promise<string>((resolve, reject) => {
      let targetPath = socketPath;
      let ownedDir: string | undefined;
      if (!targetPath) {
        const tag = `cmw-px-${randomBytes(4).toString('hex')}`;
        const preferred = join(tmpdir(), tag, 'p.sock');
        // Giữ độ dài thấp hơn nhiều so với UNIX_PATH_MAX trên Linux (108 byte) và sun_path trên macOS (104 byte).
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
          /* bỏ qua socket không tồn tại */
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
          /* nỗ lực tối đa trên hệ thống tệp phi POSIX */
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
        /* đã bị xóa */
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

  private authorize(target: ProxyTarget | null, signal: AbortSignal) {
    return authorizeProxyTarget({
      options: this.options,
      resolve: this.resolve,
      activeSocketCount: this.sockets.size,
      target,
      signal,
    });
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
      /* yêu cầu dạng origin-form: không phải yêu cầu proxy */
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

/** Môi trường trỏ các HTTP client của lệnh qua proxy; loopback vẫn kết nối trực tiếp. */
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
