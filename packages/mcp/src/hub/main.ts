import {FutrynError, readOptimizationFlags} from '@cosmew/contracts';
import {abortable} from '../client/result-normalizer';
import {McpHttpFailure, type McpPromptGetResult, type McpResourceReadResult} from '../client/types';
import type {McpServerSpec} from '../config/config';
import {MissingMcpValue} from '../config/config-values';
import {connectHttp, connectStdio} from './transports';
import {
  createDebouncedRefresh,
  StdioStartupError,
  type DebouncedRefreshState,
  type InternalConnectOptions,
  type LiveServer,
  type McpHubOptions,
  type McpPromptRecord,
  type McpResourceItem,
  type McpResourceTemplateItem,
  type McpSnapshot,
  type McpToolCallResult,
  type McpToolRecord,
  type ServerEntry,
} from './types';

const AUTO_RECONNECT_COOLDOWN_MS = 30_000;
const MAX_DISCOVERIES = 4;
const LIST_CHANGED_DEBOUNCE_MS = 75;

/**
 * User-configured MCP servers (ADR 0068). Stdio processes are spawned only from specs the
 * composition root parsed out of the user file. Results are redacted text (and validated media).
 * The hub does not decide permissions: ToolDispatcher does, before `call`.
 */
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
