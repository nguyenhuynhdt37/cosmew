import {spawnSync, type ChildProcess} from 'node:child_process';
import {basename} from 'node:path';
import type {OAuthClientProvider} from '@modelcontextprotocol/sdk/client/auth.js';
import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import type {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {FutrynError, readOptimizationFlags, uiProbeTool, type Attachment} from '@cosmew/contracts';
import {
  McpClient,
  abortable,
  buildMcpClientCapabilities,
  McpHttpFailure,
  MCP_TIMEOUT_MS,
  clip,
  MAX_MCP_OUTPUT_BYTES,
  registerMcpClientHandlers,
  type McpRoot,
  type McpPromptGetResult,
  type McpResourceReadResult,
  type McpTextResult,
  type RemotePrompt,
  type RemotePromptArgument,
  discoverPrompts,
  discoverTools,
  discoverResources,
  discoverResourceTemplates,
  getRemotePrompt,
  readRemoteResource,
  normalizeResult,
  toolResultSchema,
} from './client';
import type {
  McpElicitationRequest,
  McpElicitationResult,
  McpSamplingRequest,
  McpSamplingResult,
} from './sampling-elicitation';
import {ProcessGroupStdioTransport, killMcpProcessGroups} from './stdio-process-group';
import {MissingMcpValue} from './config-values';
import {qualifiedMcpName, type McpServerSpec} from './config';

export type McpToolCallResult =
  | string
  | {text: string; isError?: boolean; attachments?: Attachment[]; report?: {text: string; structuredContent: unknown}};

/** What `cosmew mcp` and `/mcp` may show. No command, arguments, environment, URL or headers. */
export interface McpServerStatus {
  name: string;
  transport: 'stdio' | 'http';
  state: 'stopped' | 'connecting' | 'reconnecting' | 'connected' | 'needs-auth' | 'failed' | 'disabled';
  tools: number;
  prompts?: number;
  error?: string;
}

export interface McpPromptRecord {
  qualifiedName: string;
  server: string;
  name: string;
  description?: string;
  arguments: RemotePromptArgument[];
  identity?: string;
}

export interface McpToolRecord {
  configurationOrigin?: McpServerSpec['configurationOrigin'];
  /** `mcp__server__tool`, the permission-rule target and the model-facing tool name. */
  name: string;
  server: string;
  tool: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
  identity?: string;
}

export interface McpResourceItem {
  server: string;
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  size?: number;
}

export interface McpResourceTemplateItem {
  server: string;
  uriTemplate: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpSnapshot {
  configPath: string;
  servers: McpServerStatus[];
  problems: string[];
}

export interface McpHubOptions {
  redact(text: string): string;
  configPath: string;
  problems?: string[];
  timeoutMs?: number;
  fetch?: typeof fetch;
  resolveSpec?(spec: McpServerSpec): Promise<McpServerSpec>;
  authProvider?(spec: Extract<McpServerSpec, {transport: 'http'}>): OAuthClientProvider | undefined;
  onDisconnect?(): void;
  onStatusChange?(): void;
  /** Called when a server's tool catalog changes dynamically via `notifications/tools/list_changed`. */
  onToolsChanged?(): void;
  roots?: () => readonly McpRoot[];
  onSampling?: (request: McpSamplingRequest, signal: AbortSignal) => Promise<McpSamplingResult>;
  onElicitation?: (request: McpElicitationRequest, signal: AbortSignal) => Promise<McpElicitationResult>;
  onElicitationComplete?: (serverName: string, elicitationId: string) => void;
  warnings?: string[];
}

interface InternalConnectOptions extends McpHubOptions {
  onToolsListChanged?(): void;
  onPromptsListChanged?(): void;
  onResourcesListChanged?(): void;
}

interface LiveServer {
  status: McpServerStatus;
  tools: McpToolRecord[];
  prompts: McpPromptRecord[];
  call(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolCallResult>;
  listResources(signal?: AbortSignal): Promise<readonly McpResourceItem[]>;
  listResourceTemplates(signal?: AbortSignal): Promise<readonly McpResourceTemplateItem[]>;
  readResource(uri: string, signal?: AbortSignal): Promise<string | McpResourceReadResult>;
  getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<McpPromptGetResult>;
  refreshTools(signal?: AbortSignal): Promise<McpToolRecord[]>;
  refreshPrompts(signal?: AbortSignal): Promise<McpPromptRecord[]>;
  notifyRootsChanged(): Promise<void>;
  close(): Promise<void>;
}

/**
 * User-configured MCP servers (ADR 0068). Stdio processes are spawned only from specs the
 * composition root parsed out of the user file. Results are redacted text (and validated media).
 * The hub does not decide permissions: ToolDispatcher does, before `call`.
 */
interface DebouncedRefreshState {
  refreshing: boolean;
  pending: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

function createDebouncedRefresh(
  delayMs: number,
  isCurrent: () => boolean,
  state: DebouncedRefreshState,
  run: () => Promise<boolean>,
): () => void {
  return () => {
    if (!isCurrent()) return;
    if (state.refreshing) {
      state.pending = true;
      return;
    }
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!isCurrent()) return;
      if (state.refreshing) {
        state.pending = true;
        return;
      }
      state.refreshing = true;
      void (async () => {
        try {
          do {
            state.pending = false;
            if (!isCurrent()) break;
            if (!(await run())) break;
          } while (state.pending && isCurrent());
        } catch {
          /* Keep the existing connected session intact when dynamic refresh fails. */
        } finally {
          state.refreshing = false;
        }
      })();
    }, delayMs);
    state.timer.unref?.();
  };
}

interface ServerEntry {
  identity: string;
  spec: McpServerSpec;
  enabled: boolean;
  generation: number;
  toolsEpoch: number;
  status: McpServerStatus;
  lifetime?: AbortController;
  live?: LiveServer;
  pending?: Promise<void>;
  stopping?: Promise<void>;
  autoReconnectAfter?: number;
  toolsRefresh?: DebouncedRefreshState;
  promptsRefresh?: DebouncedRefreshState;
  warnings: string[];
}

const AUTO_RECONNECT_COOLDOWN_MS = 30_000;
const MAX_DISCOVERIES = 4;
const LIST_CHANGED_DEBOUNCE_MS = 75;
const MAX_SERVER_WARNINGS = 64;

function pushUniqueServerWarning(warnings: string[], message: string): void {
  if (warnings.length >= MAX_SERVER_WARNINGS || warnings.includes(message)) return;
  warnings.push(message);
}

export class McpHub {
  private readonly runtime = readOptimizationFlags().runtime;
  private discoveries = 0;
  private discoveryChanged = Promise.withResolvers<void>();
  private readonly entries = new Map<string, ServerEntry>();
  private closed = false;
  private readonly identity = crypto.randomUUID();
  constructor(
    specs: readonly McpServerSpec[],
    private readonly options: McpHubOptions,
  ) {
    for (const spec of specs) this.entries.set(spec.name, this.entry(spec));
  }

  private entry(spec: McpServerSpec): ServerEntry {
    const enabled = spec.enabled !== false;
    return {
      identity: crypto.randomUUID(),
      spec: structuredClone(spec),
      enabled,
      generation: 0,
      toolsEpoch: 0,
      warnings: [],
      status: {name: spec.name, transport: spec.transport, state: enabled ? 'stopped' : 'disabled', tools: 0},
    };
  }

  snapshot(): McpSnapshot {
    return {
      configPath: this.options.configPath,
      servers: [...this.entries.values()].map(entry => ({...entry.status})),
      problems: [
        ...(this.options.problems ?? []),
        ...[...this.entries.values()].flatMap(entry => entry.warnings.map(warning => `${entry.spec.name}: ${warning}`)),
      ],
    };
  }

  /** Lightweight catalog fingerprint for O(1) cache checks without cloning every tool schema. */
  toolsVersion(): string {
    const parts: string[] = [this.identity];
    for (const entry of this.entries.values()) {
      if (entry.status.state === 'connected') {
        parts.push(`${entry.spec.name}:${entry.identity}:${entry.generation}:${entry.toolsEpoch}`);
      }
    }
    return parts.join('|');
  }

  tools(): McpToolRecord[] {
    return [...this.entries.values()].flatMap(entry =>
      entry.status.state === 'connected'
        ? (entry.live?.tools ?? []).map(tool => ({
            ...tool,
            inputSchema: structuredClone(tool.inputSchema),
            ...(entry.spec.configurationOrigin ? {configurationOrigin: entry.spec.configurationOrigin} : {}),
            identity: `${this.identity}:${entry.identity}:${entry.generation}:${entry.toolsEpoch}`,
          }))
        : [],
    );
  }

  prompts(): McpPromptRecord[] {
    return [...this.entries.values()].flatMap(entry =>
      entry.status.state === 'connected'
        ? (entry.live?.prompts ?? []).map(prompt => ({
            ...prompt,
            arguments: prompt.arguments.map(arg => ({...arg})),
            identity: `${this.identity}:${entry.identity}:${entry.generation}:${entry.toolsEpoch}`,
          }))
        : [],
    );
  }

  async getPrompt(
    qualifiedName: string,
    args: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<{record: McpPromptRecord; result: McpPromptGetResult}> {
    this.check(signal);
    for (const entry of this.entries.values()) {
      const match =
        entry.status.state === 'connected' &&
        entry.live?.prompts.find(prompt => prompt.qualifiedName === qualifiedName);
      if (match && entry.live) {
        const result = await entry.live.getPrompt(match.name, args, signal);
        return {record: {...match, arguments: match.arguments.map(a => ({...a}))}, result};
      }
    }
    throw new FutrynError('NOT_FOUND');
  }

  async connect(signal?: AbortSignal): Promise<McpSnapshot> {
    this.check(signal);
    const entries = [...this.entries.values()];
    // Worker pool (concurrency 4) so one slow or unresponsive server never stalls the rest of the queue.
    let next = 0;
    const worker = async () => {
      while (next < entries.length && !this.closed && !signal?.aborted) {
        const entry = entries[next++]!;
        await this.start(entry, signal);
      }
    };
    await Promise.all(Array.from({length: Math.min(MAX_DISCOVERIES, entries.length)}, worker));
    return this.snapshot();
  }

  async reconnect(name?: string, signal?: AbortSignal): Promise<McpSnapshot> {
    this.check(signal);
    const entries = name ? [this.require(name)] : [...this.entries.values()];
    await Promise.all(
      entries.map(async entry => {
        await this.stop(entry);
        if (entry.enabled) await this.start(entry, signal, true);
      }),
    );
    return this.snapshot();
  }

  async setEnabled(name: string, enabled: boolean, signal?: AbortSignal): Promise<McpSnapshot> {
    this.check(signal);
    const entry = this.require(name);
    entry.enabled = enabled;
    if (!enabled) await this.stop(entry);
    else await this.start(entry, signal);
    return this.snapshot();
  }

  async replaceSpecs(specs: readonly McpServerSpec[], signal?: AbortSignal): Promise<McpSnapshot> {
    this.check(signal);
    const next = new Map(specs.map(spec => [spec.name, spec]));
    const stopping: Promise<void>[] = [];
    for (const [name, entry] of this.entries) {
      if (!next.has(name) || JSON.stringify(entry.spec) !== JSON.stringify(next.get(name))) {
        this.entries.delete(name);
        stopping.push(this.stop(entry));
      }
    }
    for (const spec of specs) if (!this.entries.has(spec.name)) this.entries.set(spec.name, this.entry(spec));
    await Promise.all(stopping);
    return this.connect(signal);
  }

  servers(): readonly {name: string; identity: string}[] {
    return [...this.entries.values()]
      .filter(entry => entry.status.state === 'connected' && Boolean(entry.live))
      .map(entry => ({
        name: entry.spec.name,
        identity: `${this.identity}:${entry.identity}:${entry.generation}:${entry.toolsEpoch}`,
      }));
  }

  async listResources(server: string, signal?: AbortSignal): Promise<readonly McpResourceItem[]> {
    this.check(signal);
    const entry = this.entries.get(server);
    if (!entry || entry.status.state !== 'connected' || !entry.live) throw new FutrynError('NOT_FOUND');
    return entry.live.listResources(signal);
  }

  async listResourceTemplates(server: string, signal?: AbortSignal): Promise<readonly McpResourceTemplateItem[]> {
    this.check(signal);
    const entry = this.entries.get(server);
    if (!entry || entry.status.state !== 'connected' || !entry.live) throw new FutrynError('NOT_FOUND');
    return entry.live.listResourceTemplates(signal);
  }

  async readResource(server: string, uri: string, signal?: AbortSignal): Promise<string | McpResourceReadResult> {
    this.check(signal);
    const entry = this.entries.get(server);
    if (!entry || entry.status.state !== 'connected' || !entry.live) throw new FutrynError('NOT_FOUND');
    return entry.live.readResource(uri, signal);
  }

  async call(qualifiedName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpToolCallResult> {
    this.check(signal);
    for (const entry of this.entries.values()) {
      const match = entry.status.state === 'connected' && entry.live?.tools.find(tool => tool.name === qualifiedName);
      if (match && entry.live) return entry.live.call(match.tool, args, signal);
    }
    throw new FutrynError('NOT_FOUND');
  }

  async notifyRootsChanged(): Promise<void> {
    if (this.closed) return;
    const connected = [...this.entries.values()].filter(
      entry => entry.status.state === 'connected' && Boolean(entry.live),
    );
    if (!connected.length) return;
    await Promise.allSettled(connected.map(entry => entry.live!.notifyRootsChanged()));
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.entries.values()].map(entry => this.stop(entry)));
  }

  private check(signal?: AbortSignal): void {
    if (this.closed || signal?.aborted) throw new FutrynError('CANCELLED');
  }

  private require(name: string): ServerEntry {
    const entry = this.entries.get(name);
    if (!entry) throw new FutrynError('NOT_FOUND');
    return entry;
  }

  private async stop(entry: ServerEntry): Promise<void> {
    entry.generation++;
    entry.lifetime?.abort();
    if (entry.toolsRefresh?.timer) clearTimeout(entry.toolsRefresh.timer);
    if (entry.promptsRefresh?.timer) clearTimeout(entry.promptsRefresh.timer);
    entry.toolsRefresh = undefined;
    entry.promptsRefresh = undefined;
    const live = entry.live;
    const pending = entry.pending;
    entry.live = undefined;
    entry.pending = undefined;
    entry.status = {...entry.status, state: entry.enabled ? 'stopped' : 'disabled', tools: 0, error: undefined};
    this.options.onStatusChange?.();
    const stopping = Promise.allSettled([entry.stopping, live?.close(), pending]).then(() => undefined);
    entry.stopping = stopping;
    await stopping;
    if (entry.stopping === stopping) entry.stopping = undefined;
  }

  private async acquireDiscovery(signal: AbortSignal): Promise<() => void> {
    while (this.discoveries >= MAX_DISCOVERIES) await abortable(this.discoveryChanged.promise, signal);
    if (signal.aborted) throw new FutrynError('CANCELLED');
    this.discoveries++;
    return () => {
      this.discoveries--;
      this.discoveryChanged.resolve();
      this.discoveryChanged = Promise.withResolvers<void>();
    };
  }

  private start(entry: ServerEntry, signal?: AbortSignal, reconnecting = false): Promise<void> {
    if (this.closed || signal?.aborted || !entry.enabled || entry.live) return Promise.resolve();
    if (entry.pending) return entry.pending;
    const generation = ++entry.generation;
    const lifetime = new AbortController();
    entry.lifetime = lifetime;
    entry.warnings = [];
    entry.status = {...entry.status, state: reconnecting ? 'reconnecting' : 'connecting', tools: 0, error: undefined};
    this.options.onStatusChange?.();
    const startup = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
    const current = () =>
      !this.closed && entry.enabled && entry.generation === generation && this.entries.get(entry.spec.name) === entry;
    const isLiveCurrent = () => current() && Boolean(entry.live);
    const toolsRefreshState: DebouncedRefreshState = {refreshing: false, pending: false};
    const promptsRefreshState: DebouncedRefreshState = {refreshing: false, pending: false};
    entry.toolsRefresh = toolsRefreshState;
    entry.promptsRefresh = promptsRefreshState;
    const options: InternalConnectOptions = {
      ...this.options,
      warnings: entry.warnings,
      onDisconnect: () => {
        if (!current()) return;
        const live = entry.live;
        const now = performance.now();
        const recover = live && now >= (entry.autoReconnectAfter ?? 0);
        entry.live = undefined;
        entry.status = {
          ...entry.status,
          state: recover ? 'reconnecting' : 'failed',
          tools: 0,
          prompts: 0,
          error: 'connection closed',
        };
        lifetime.abort();
        if (live) {
          // The old registration is invalid immediately. Only discovery runs on
          // the new connection, independent of the interrupted request's signal.
          if (recover) entry.autoReconnectAfter = now + AUTO_RECONNECT_COOLDOWN_MS;
          const stopping = Promise.allSettled([entry.stopping, live.close()]).then(() => undefined);
          entry.stopping = stopping;
          void stopping.then(() => {
            if (entry.stopping !== stopping) return;
            entry.stopping = undefined;
            if (recover && current()) void this.start(entry, undefined, true);
          });
        }
        this.options.onStatusChange?.();
      },
      onToolsListChanged: createDebouncedRefresh(
        LIST_CHANGED_DEBOUNCE_MS,
        isLiveCurrent,
        toolsRefreshState,
        async () => {
          const live = entry.live!;
          const previousSignature = JSON.stringify(live.tools);
          const nextTools = await live.refreshTools(entry.lifetime?.signal);
          if (!isLiveCurrent()) return false;
          entry.live!.tools = nextTools;
          entry.status = {...entry.status, tools: nextTools.length};
          if (JSON.stringify(nextTools) !== previousSignature) {
            // Bump toolsEpoch so any in-flight approval bound to the previous tool catalog is invalidated (TOCTOU guard).
            entry.toolsEpoch++;
            this.options.onToolsChanged?.();
          }
          this.options.onStatusChange?.();
          return true;
        },
      ),
      onPromptsListChanged: createDebouncedRefresh(
        LIST_CHANGED_DEBOUNCE_MS,
        isLiveCurrent,
        promptsRefreshState,
        async () => {
          const live = entry.live!;
          const nextPrompts = await live.refreshPrompts(entry.lifetime?.signal);
          if (!isLiveCurrent()) return false;
          entry.live!.prompts = nextPrompts;
          entry.status = {...entry.status, prompts: nextPrompts.length};
          this.options.onStatusChange?.();
          return true;
        },
      ),
      onResourcesListChanged: () => {
        if (current()) this.options.onStatusChange?.();
      },
    };
    const priorStopping = entry.stopping;
    const pending = (async () => {
      let live: LiveServer | undefined;
      let release: (() => void) | undefined;
      try {
        if (priorStopping) await priorStopping;
        if (this.runtime) release = await this.acquireDiscovery(startup);
        if (!current() || startup.aborted) throw new FutrynError('CANCELLED');
        const spec = options.resolveSpec ? await options.resolveSpec(entry.spec) : entry.spec;
        if (!current() || startup.aborted) throw new FutrynError('CANCELLED');
        live =
          spec.transport === 'stdio'
            ? await connectStdio(spec, options, startup, lifetime.signal)
            : await connectHttp(spec, options, startup, lifetime.signal);
        if (!current() || startup.aborted) {
          await live.close();
          throw new FutrynError('CANCELLED');
        }
        entry.live = live;
        entry.status = live.status;
        this.options.onStatusChange?.();
      } catch (error) {
        if (current()) {
          entry.status = {
            ...entry.status,
            state: error instanceof FutrynError && error.code === 'AUTH' ? 'needs-auth' : 'failed',
            tools: 0,
            error:
              error instanceof MissingMcpValue || error instanceof StdioStartupError
                ? this.options.redact(error.message)
                : error instanceof McpHttpFailure
                  ? error.diagnostic
                  : error instanceof FutrynError && error.code === 'AUTH'
                    ? 'authentication required'
                    : error instanceof FutrynError && error.code === 'TIMEOUT'
                      ? 'timed out'
                      : error instanceof FutrynError && error.code === 'PROTOCOL'
                        ? 'protocol error'
                        : signal?.aborted || this.closed
                          ? 'cancelled'
                          : 'failed to start',
          };
          this.options.onStatusChange?.();
        }
      } finally {
        release?.();
        if (entry.generation === generation) entry.pending = undefined;
      }
    })();
    entry.pending = pending;
    return pending;
  }
}

async function connectHttp(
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
      call: async (tool, args, callSignal) =>
        textOf(await client.call(tool, args, mergeSignal(callSignal)), spec.name, tool),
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

class StdioStartupError extends Error {}

async function connectStdio(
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
          spec.name,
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
  server: string,
  name: string,
  args: Record<string, unknown>,
  redact: (text: string) => string,
  timeout: number,
  signal: AbortSignal,
): Promise<McpToolCallResult> {
  try {
    const result = await client.callTool({name, arguments: args}, toolResultSchema, {timeout, signal});
    return textOf(normalizeResult(result, redact), server, name);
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

function textOf(result: McpTextResult, server: string, tool: string): McpToolCallResult {
  const structured = result.structuredContent ? '\n' + JSON.stringify(result.structuredContent) : '';
  const safe = clip(result.text + structured, MAX_MCP_OUTPUT_BYTES);
  const report =
    structured &&
    Buffer.byteLength(structured) <= MAX_MCP_OUTPUT_BYTES &&
    uiProbeTool(qualifiedMcpName(server, tool) ?? '')
      ? {text: clip(result.text, MAX_MCP_OUTPUT_BYTES), structuredContent: result.structuredContent}
      : undefined;
  if (!result.isError && !result.attachments?.length && !report) return safe;
  return {
    text: safe,
    ...(report ? {report} : {}),
    ...(result.isError ? {isError: true} : {}),
    ...(result.attachments?.length ? {attachments: result.attachments} : {}),
  };
}
