import {spawnSync, type ChildProcess} from 'node:child_process';
import {basename} from 'node:path';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {FutrynError} from '@cosmew/contracts';
import {getRemotePrompt, readRemoteResource} from '../client/content-reader';
import {discoverPrompts, discoverResources, discoverResourceTemplates, discoverTools} from '../client/discovery';
import {buildMcpClientCapabilities, registerMcpClientHandlers} from '../client/handlers';
import {normalizeResult} from '../client/result-normalizer';
import {MCP_TIMEOUT_MS, toolResultSchema, type RemotePrompt} from '../client/types';
import type {McpServerSpec} from '../config/config';
import {exposePrompts, exposeTools, textOf} from './catalog-adapter';
import {killMcpProcessGroups, ProcessGroupStdioTransport} from './stdio-process-group';
import {StdioStartupError, type InternalConnectOptions, type LiveServer, type McpToolCallResult} from './types';

/**
 * Các transport stdio của server có thể vẫn sở hữu tiến trình con. Một server bỏ qua SIGTERM (hoặc
 * sống dai hơn thời hạn tắt có giới hạn) không bao giờ được tồn tại sau Cosmew: khi tiến trình thoát, mọi tiến trình con còn lại
 * đều bị diệt đồng bộ, kể cả khi event loop đang kết thúc.
 */
const liveStdioTransports = new Map<StdioClientTransport, number | null>();

function killPidTree(pid: number): void {
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {stdio: 'ignore', windowsHide: true});
    } catch {
      /* Đã thoát hoặc không có taskkill. */
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* Đã thoát. */
  }
}

/** Gửi SIGKILL cho mọi tiến trình con stdio MCP còn sống; an toàn khi gọi nhiều lần. */
export function killMcpChildren(): void {
  killMcpProcessGroups();
  // SDK xóa pid ngay khi close() bắt đầu, nên cần ghi lại pid lúc khởi chạy.
  for (const [transport, captured] of liveStdioTransports) {
    const pid = captured ?? transport.pid;
    if (pid) killPidTree(pid);
  }
  liveStdioTransports.clear();
}
process.once('exit', killMcpChildren);

async function callRemote(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  redact: (text: string) => string,
  timeout: number,
  signal: AbortSignal,
): Promise<McpToolCallResult> {
  try {
    const result = await client.callTool({name, arguments: args}, toolResultSchema, {timeout, signal});
    return textOf(normalizeResult(result, redact));
  } catch (error) {
    if (signal.aborted) throw new FutrynError('CANCELLED');
    if (error instanceof FutrynError) throw error;
    if (error instanceof Error && /timed out/i.test(error.message)) throw new FutrynError('TIMEOUT');
    throw new FutrynError('TRANSPORT');
  }
}

export async function connectStdio(
  spec: Extract<McpServerSpec, {transport: 'stdio'}>,
  options: InternalConnectOptions,
  signal?: AbortSignal,
  ownedSignal?: AbortSignal,
): Promise<LiveServer> {
  const [{Client}, {getDefaultEnvironment, StdioClientTransport}] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/stdio.js'),
  ]);
  signal?.throwIfAborted();
  ownedSignal?.throwIfAborted();
  const lifetime = new AbortController();
  let closing: Promise<void> | undefined;
  let capturedPid: number | null = null;
  let exited = false;
  const close = () => {
    lifetime.abort();
    return (closing ??= client
      .close()
      .catch(() => undefined)
      .finally(() => {
        if (process.platform === 'win32' && !exited && capturedPid) {
          killPidTree(capturedPid);
        }
      }));
  };
  const onAbort = () => {
    void close();
  };
  ownedSignal?.addEventListener('abort', onAbort, {once: true});
  const timeout = options.timeoutMs ?? MCP_TIMEOUT_MS;
  let startupExitCode: number | null = null;
  let initializing = true;
  const env = {...getDefaultEnvironment(), ...spec.env};
  const recordExitCode = (code: number | null) => {
    exited = true;
    if (initializing) startupExitCode = code;
  };
  const transport =
    process.platform !== 'win32'
      ? new ProcessGroupStdioTransport(spec.command, spec.args, env, recordExitCode)
      : new StdioClientTransport({command: spec.command, args: spec.args, env, stderr: 'pipe'});
  const start = transport.start.bind(transport);
  if (transport instanceof StdioClientTransport) {
    liveStdioTransports.set(transport, null);
    const previousOnClose = transport.onclose;
    transport.onclose = () => {
      liveStdioTransports.delete(transport);
      previousOnClose?.();
    };
    transport.stderr?.on('data', () => undefined);
  }
  transport.start = async () => {
    try {
      const started = start();
      if (transport instanceof StdioClientTransport) {
        // SDK 1.32.2 cung cấp PID nhưng bỏ mất mã thoát trong onclose.
        const child = Reflect.get(transport, '_process') as ChildProcess | undefined;
        child?.prependOnceListener('close', recordExitCode);
      }
      await started;
      if (transport instanceof StdioClientTransport && liveStdioTransports.has(transport)) {
        capturedPid = transport.pid;
        liveStdioTransports.set(transport, transport.pid);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT')
        throw new StdioStartupError(`command not found: ${basename(spec.command)}`);
      throw error;
    }
  };
  const client = new Client({name: 'cosmew', version: '0.1.0'}, {capabilities: buildMcpClientCapabilities(options)});
  registerMcpClientHandlers(client, {...options, serverName: spec.name}, lifetime.signal);
  const connectDeadline = AbortSignal.timeout(timeout);
  try {
    const connectSignal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : []), connectDeadline]);
    await client.connect(transport, {
      timeout,
      signal: connectSignal,
    });
    initializing = false;
    if (lifetime.signal.aborted) throw new FutrynError('CANCELLED');
    const listed = await discoverTools(client, timeout, connectSignal, options.warnings ?? []);
    const listedPrompts = await discoverPrompts(
      client,
      timeout,
      connectSignal,
      options.redact,
      options.warnings ?? [],
    ).catch(() => [] as RemotePrompt[]);
    client.onclose = () => options.onDisconnect?.();
    const tools = exposeTools(spec.name, listed, options.redact, options.warnings);
    const prompts = exposePrompts(spec.name, listedPrompts, options.redact);
    const stdioRun = async <T>(callSignal: AbortSignal | undefined, fn: (combined: AbortSignal) => Promise<T>) => {
      if (callSignal?.aborted || lifetime.signal.aborted) throw new FutrynError('CANCELLED');
      const deadline = AbortSignal.timeout(timeout);
      const combined = AbortSignal.any([lifetime.signal, deadline, ...(callSignal ? [callSignal] : [])]);
      try {
        return await fn(combined);
      } catch (error) {
        if (callSignal?.aborted || lifetime.signal.aborted) throw new FutrynError('CANCELLED');
        if (deadline.aborted || (error instanceof Error && /timed out|timeout/i.test(error.message)))
          throw new FutrynError('TIMEOUT');
        if (error instanceof FutrynError) throw error;
        throw new FutrynError('TRANSPORT');
      }
    };
    return {
      status: {
        name: spec.name,
        transport: 'stdio',
        state: 'connected',
        tools: tools.length,
        ...(prompts.length ? {prompts: prompts.length} : {}),
      },
      tools,
      prompts,
      call: (tool, args, callSignal) =>
        callRemote(
          client,
          tool,
          args,
          options.redact,
          timeout,
          AbortSignal.any([lifetime.signal, ...(callSignal ? [callSignal] : [])]),
        ),
      listResources: callSignal =>
        stdioRun(callSignal, async combined =>
          (await discoverResources(client, timeout, combined, options.redact, options.warnings ?? [])).map(item => ({
            server: spec.name,
            ...item,
          })),
        ),
      listResourceTemplates: callSignal =>
        stdioRun(callSignal, async combined =>
          (await discoverResourceTemplates(client, timeout, combined, options.redact, options.warnings ?? [])).map(
            item => ({server: spec.name, ...item}),
          ),
        ),
      readResource: (uri, callSignal) =>
        stdioRun(callSignal, combined => readRemoteResource(client, uri, timeout, combined, options.redact)),
      getPrompt: (name, args, callSignal) =>
        stdioRun(callSignal, combined => getRemotePrompt(client, name, args, timeout, combined, options.redact)),
      refreshTools: callSignal =>
        stdioRun(callSignal, async combined =>
          exposeTools(
            spec.name,
            await discoverTools(client, timeout, combined, options.warnings ?? []),
            options.redact,
            options.warnings,
          ),
        ),
      refreshPrompts: callSignal =>
        stdioRun(callSignal, async combined =>
          exposePrompts(
            spec.name,
            await discoverPrompts(client, timeout, combined, options.redact, options.warnings ?? []).catch(
              () => [] as RemotePrompt[],
            ),
            options.redact,
          ),
        ),
      notifyRootsChanged: () =>
        options.roots && !lifetime.signal.aborted
          ? client.sendRootsListChanged().catch(() => undefined)
          : Promise.resolve(),
      close: async () => {
        lifetime.abort();
        ownedSignal?.removeEventListener('abort', onAbort);
        await close();
      },
    };
  } catch (error) {
    const cancelled = signal?.aborted || ownedSignal?.aborted || lifetime.signal.aborted;
    const exitCode = startupExitCode;
    ownedSignal?.removeEventListener('abort', onAbort);
    await close();
    if (cancelled) throw new FutrynError('CANCELLED');
    if (error instanceof FutrynError || error instanceof StdioStartupError) throw error;
    if (exitCode !== null) throw new StdioStartupError(`exited with code ${exitCode}`);
    if (connectDeadline.aborted || (error instanceof Error && /timed out|timeout/i.test(error.message)))
      throw new FutrynError('TIMEOUT');
    throw new FutrynError('TRANSPORT');
  }
}
