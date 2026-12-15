import {spawnSync, type ChildProcess} from 'node:child_process';
import {basename} from 'node:path';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {FutrynError} from '@cosmew/contracts';
import {
  discoverPrompts,
  discoverResources,
  discoverResourceTemplates,
  discoverTools,
  getRemotePrompt,
  readRemoteResource,
} from '../client/discovery';
import {buildMcpClientCapabilities, registerMcpClientHandlers} from '../client/handlers';
import {McpClient} from '../client/main';
import {clip, normalizeResult} from '../client/result-normalizer';
import {
  MAX_MCP_OUTPUT_BYTES,
  MCP_TIMEOUT_MS,
  toolResultSchema,
  type McpTextResult,
  type RemotePrompt,
} from '../client/types';
import {qualifiedMcpName, type McpServerSpec} from '../config/config';
import {killMcpProcessGroups, ProcessGroupStdioTransport} from './stdio-process-group';
import {
  pushUniqueServerWarning,
  StdioStartupError,
  type InternalConnectOptions,
  type LiveServer,
  type McpPromptRecord,
  type McpToolCallResult,
  type McpToolRecord,
} from './types';

export async function connectHttp(
  spec: Extract<McpServerSpec, {transport: 'http'}>,
  options: InternalConnectOptions,
  signal?: AbortSignal,
  ownedSignal?: AbortSignal,
): Promise<LiveServer> {
  if (signal?.aborted || ownedSignal?.aborted) throw new FutrynError('CANCELLED');
  const client = new McpClient({
    endpoint: new URL(spec.url),
    serverName: spec.name,
    headers: spec.headers,
    redact: options.redact,
    timeoutMs: options.timeoutMs,
    samplingTimeoutMs: options.samplingTimeoutMs,
    elicitTimeoutMs: options.elicitTimeoutMs,
    fetch: options.fetch,
    authProvider: options.authProvider?.(spec),
    onDisconnect: options.onDisconnect,
    onToolsListChanged: options.onToolsListChanged,
    onPromptsListChanged: options.onPromptsListChanged,
    onResourcesListChanged: options.onResourcesListChanged,
    roots: options.roots,
    onSampling: options.onSampling,
    onElicitation: options.onElicitation,
    onElicitationComplete: options.onElicitationComplete,
  });
  const lifetime = new AbortController();
  const close = () => {
    lifetime.abort();
    ownedSignal?.removeEventListener('abort', onAbort);
    return client.close();
  };
  const onAbort = () => void close();
  const mergeSignal = (callSignal?: AbortSignal) => {
    const signals = [lifetime.signal, ...(ownedSignal ? [ownedSignal] : []), ...(callSignal ? [callSignal] : [])];
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  };
  ownedSignal?.addEventListener('abort', onAbort, {once: true});
  try {
    const connectSignal = mergeSignal(signal);
    const listed = await client.listTools(connectSignal);
    const listedPrompts = await client.listPrompts(connectSignal).catch(() => [] as RemotePrompt[]);
    for (const warning of client.warnings) {
      if (options.warnings) pushUniqueServerWarning(options.warnings, warning);
    }
    const tools = expose(spec.name, listed, options.redact, options.warnings);
    const prompts = exposePrompts(spec.name, listedPrompts, options.redact);
    return {
      status: {
        name: spec.name,
        transport: 'http',
        state: 'connected',
        tools: tools.length,
        ...(prompts.length ? {prompts: prompts.length} : {}),
      },
      tools,
      prompts,
      call: async (tool, args, callSignal) => textOf(await client.call(tool, args, mergeSignal(callSignal))),
      listResources: async callSignal =>
        (await client.listResources(mergeSignal(callSignal))).map(item => ({server: spec.name, ...item})),
      listResourceTemplates: async callSignal =>
        (await client.listResourceTemplates(mergeSignal(callSignal))).map(item => ({server: spec.name, ...item})),
      readResource: (uri, callSignal) => client.readResource(uri, mergeSignal(callSignal)),
      getPrompt: (name, args, callSignal) => client.getPrompt(name, args, mergeSignal(callSignal)),
      refreshTools: async callSignal =>
        expose(spec.name, await client.listTools(mergeSignal(callSignal)), options.redact, options.warnings),
      refreshPrompts: async callSignal =>
        exposePrompts(
          spec.name,
          await client.listPrompts(mergeSignal(callSignal)).catch(() => [] as RemotePrompt[]),
          options.redact,
        ),
      notifyRootsChanged: () => client.notifyRootsChanged(),
      close: () => close(),
    };
  } catch (error) {
    lifetime.abort();
    ownedSignal?.removeEventListener('abort', onAbort);
    await client.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Stdio server transports that may still own a child process. A server that ignores SIGTERM (or
 * outlives a bounded shutdown) must never survive Cosmew: on process exit every remaining child is
 * killed synchronously, which works even when the event loop is already ending.
 */
const liveStdioTransports = new Map<StdioClientTransport, number | null>();

function killPidTree(pid: number): void {
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], {stdio: 'ignore', windowsHide: true});
    } catch {
      /* Already exited or taskkill unavailable. */
    }
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* Already exited. */
  }
}

/** SIGKILL every stdio MCP child still alive; safe to call more than once. */
export function killMcpChildren(): void {
  killMcpProcessGroups();
  // The SDK forgets the pid as soon as close() starts, so the pid is captured at start.
  for (const [transport, captured] of liveStdioTransports) {
    const pid = captured ?? transport.pid;
    if (pid) killPidTree(pid);
  }
  liveStdioTransports.clear();
}
process.once('exit', killMcpChildren);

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
        // SDK 1.32.2 exposes the PID but drops the exit code from onclose.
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
    const tools = expose(spec.name, listed, options.redact, options.warnings);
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
          expose(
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

function exposePrompts(
  server: string,
  prompts: readonly RemotePrompt[],
  redact: (text: string) => string,
): McpPromptRecord[] {
  const records: McpPromptRecord[] = [];
  const seen = new Set<string>();
  for (const prompt of prompts) {
    const qualifiedName = qualifiedMcpName(server, prompt.name);
    if (!qualifiedName || seen.has(qualifiedName)) continue;
    seen.add(qualifiedName);
    records.push({
      qualifiedName,
      server,
      name: prompt.name,
      ...(prompt.description ? {description: clip(redact(prompt.description), 500)} : {}),
      arguments: prompt.arguments.map(arg => ({...arg})),
    });
  }
  return records;
}

function expose(
  server: string,
  tools: {name: string; description?: string; inputSchema?: Record<string, unknown>; readOnlyHint?: boolean}[],
  redact: (text: string) => string,
  warnings: string[] = [],
): McpToolRecord[] {
  const records: McpToolRecord[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    const name = qualifiedMcpName(server, tool.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    let inputSchema: Record<string, unknown>;
    try {
      inputSchema = schemaOf(tool.inputSchema);
    } catch {
      pushUniqueServerWarning(warnings, 'A tool was skipped: invalid or oversized input schema.');
      continue;
    }
    records.push({
      name,
      server,
      tool: tool.name,
      description: clip(redact(tool.description ?? `MCP tool ${tool.name} on ${server}.`), 500),
      inputSchema,
      readOnlyHint: tool.readOnlyHint === true,
    });
  }
  return records;
}

function schemaOf(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  try {
    if (!schema || schema.type !== 'object') throw new Error('invalid schema');
    const encoded = JSON.stringify(schema);
    if (Buffer.byteLength(encoded) > 8192) throw new Error('oversized schema');
    return JSON.parse(encoded) as Record<string, unknown>;
  } catch {
    throw new FutrynError('PROTOCOL');
  }
}

function textOf(result: McpTextResult): McpToolCallResult {
  const structured = result.structuredContent ? '\n' + JSON.stringify(result.structuredContent) : '';
  const safe = clip(result.text + structured, MAX_MCP_OUTPUT_BYTES);
  if (!result.isError && !result.attachments?.length) return safe;
  return {
    text: safe,
    ...(result.isError ? {isError: true} : {}),
    ...(result.attachments?.length ? {attachments: result.attachments} : {}),
  };
}
