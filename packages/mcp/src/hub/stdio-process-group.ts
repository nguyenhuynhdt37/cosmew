import {spawn, type ChildProcessByStdio} from 'node:child_process';
import type {Readable, Writable} from 'node:stream';
import {ReadBuffer, serializeMessage} from '@modelcontextprotocol/sdk/shared/stdio.js';
import type {Transport} from '@modelcontextprotocol/sdk/shared/transport.js';
import type {JSONRPCMessage} from '@modelcontextprotocol/sdk/types.js';

const groups = new Set<number>();
const GRACE_MS = 2000;
const MAX_MCP_STDIO_LINE_BYTES = 4 * 1024 * 1024;

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Nhóm tiến trình có thể đã thoát từ trước.
  }
}

export function killMcpProcessGroups(): void {
  for (const pid of groups) signalGroup(pid, 'SIGKILL');
  groups.clear();
}

/** Transport stdio trên POSIX. Giữ quyền kiểm soát nhóm tiến trình độc lập với vòng đời kết nối SDK. */
export class ProcessGroupStdioTransport implements Transport {
  onclose?: Transport['onclose'];
  onerror?: Transport['onerror'];
  onmessage?: Transport['onmessage'];
  private readonly buffer = new ReadBuffer();
  private child?: ChildProcessByStdio<Writable, Readable, null>;
  private readonly exited = Promise.withResolvers<void>();
  private closing?: Promise<void>;
  private finished = false;
  private pendingLineBytes = 0;

  constructor(
    private readonly command: string,
    private readonly args: string[],
    private readonly env: Record<string, string>,
    private readonly onExitCode: (code: number | null) => void,
  ) {}

  start(): Promise<void> {
    if (this.child || this.finished) throw new Error('MCP stdio transport already used.');
    const child = spawn(this.command, this.args, {
      env: this.env,
      stdio: ['pipe', 'pipe', 'ignore'],
      shell: false,
      detached: true,
    });
    this.child = child;
    if (child.pid) groups.add(child.pid);
    return new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.on('error', error => {
        this.killGroup();
        this.exited.resolve();
        child.stdin.destroy();
        child.stdout.destroy();
        reject(error);
        this.onerror?.(error);
        this.finish();
      });
      child.once('exit', code => {
        this.onExitCode(code);
        // Tiến trình con cháu có thể kế thừa stdout và ngăn sự kiện 'close' kích hoạt sau khi tiến trình dẫn đầu thoát.
        this.killGroup();
        this.exited.resolve();
      });
      child.once('close', () => {
        this.killGroup();
        this.exited.resolve();
        this.finish();
      });
      child.stdin.on('error', error => this.onerror?.(error));
      child.stdout.on('error', error => this.onerror?.(error));
      child.stdout.on('data', (chunk: Buffer) => {
        if (this.finished) return;
        let lineBytes = this.pendingLineBytes;
        let offset = 0;
        for (;;) {
          const newline = chunk.indexOf(0x0a, offset);
          if (newline < 0) {
            lineBytes += chunk.byteLength - offset;
            if (lineBytes > MAX_MCP_STDIO_LINE_BYTES) {
              this.onerror?.(new Error('MCP stdio message exceeded maximum 4 MiB line limit.'));
              void this.close();
              return;
            }
            break;
          }
          lineBytes += newline - offset;
          if (lineBytes > MAX_MCP_STDIO_LINE_BYTES) {
            this.onerror?.(new Error('MCP stdio message exceeded maximum 4 MiB line limit.'));
            void this.close();
            return;
          }
          lineBytes = 0;
          offset = newline + 1;
        }
        this.pendingLineBytes = lineBytes;
        try {
          this.buffer.append(chunk);
          for (let message; (message = this.buffer.readMessage()) !== null;) this.onmessage?.(message);
        } catch (error) {
          this.onerror?.(error instanceof Error ? error : new Error('Invalid MCP stdio message.'));
          void this.close();
        }
      });
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const child = this.child;
    if (!child || this.closing || this.finished) return Promise.reject(new Error('MCP stdio is closed.'));
    return new Promise((resolve, reject) => {
      child.stdin.write(serializeMessage(message), error => (error ? reject(error) : resolve()));
    });
  }

  close(): Promise<void> {
    return (this.closing ??= Promise.resolve().then(async () => {
      const child = this.child;
      if (this.finished || !child) return this.finish();
      child.stdin.end();
      try {
        if (await this.waitForExit(GRACE_MS)) return;
        if (child.pid && groups.has(child.pid)) signalGroup(child.pid, 'SIGTERM');
        await this.waitForExit(GRACE_MS);
      } finally {
        this.killGroup();
        child.stdin.destroy();
        child.stdout.destroy();
        this.finish();
      }
    }));
  }

  private async waitForExit(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.exited.promise.then(() => true),
        new Promise<false>(resolve => {
          timer = setTimeout(() => resolve(false), ms);
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private killGroup(): void {
    const pid = this.child?.pid;
    if (pid && groups.delete(pid)) signalGroup(pid, 'SIGKILL');
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.pendingLineBytes = 0;
    this.buffer.clear();
    this.child = undefined;
    this.onclose?.();
  }
}
