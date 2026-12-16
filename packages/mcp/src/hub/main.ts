import {FutrynError, readOptimizationFlags} from '@cosmew/contracts';
import {abortable} from '../client/result-normalizer';
import type {McpPromptGetResult, McpResourceReadResult} from '../client/types';
import type {McpServerSpec} from '../config/config';
import {buildServerConnectOptions, createServerEntry, mapStartErrorStatus, stopServerEntry} from './server-lifecycle';
import {connectHttp} from './transport-http';
import {connectStdio} from './transport-stdio';
import type {
  LiveServer,
  McpHubOptions,
  McpPromptRecord,
  McpResourceItem,
  McpResourceTemplateItem,
  McpSnapshot,
  McpToolCallResult,
  McpToolRecord,
  ServerEntry,
} from './types';

const MAX_DISCOVERIES = 4;

/**
 * Các MCP server do người dùng cấu hình (ADR 0068). Tiến trình stdio chỉ được khởi chạy từ đặc tả mà
 * composition root đọc từ tệp người dùng. Kết quả là văn bản đã redact (và media đã kiểm chứng).
 * Hub không quyết định quyền: ToolDispatcher đảm nhận trước khi gọi `call`.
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
    for (const spec of specs) this.entries.set(spec.name, createServerEntry(spec));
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

  /** Dấu vân tay danh mục gọn nhẹ để kiểm tra cache O(1) mà không cần sao chép từng tool schema. */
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
    // Worker pool (đồng thời 4) để một server chậm hoặc không phản hồi không làm nghẽn cả hàng đợi.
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
        await stopServerEntry(entry, this.options.onStatusChange);
        if (entry.enabled) await this.start(entry, signal, true);
      }),
    );
    return this.snapshot();
  }

  async setEnabled(name: string, enabled: boolean, signal?: AbortSignal): Promise<McpSnapshot> {
    this.check(signal);
    const entry = this.require(name);
    entry.enabled = enabled;
    if (!enabled) await stopServerEntry(entry, this.options.onStatusChange);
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
        stopping.push(stopServerEntry(entry, this.options.onStatusChange));
      }
    }
    for (const spec of specs) if (!this.entries.has(spec.name)) this.entries.set(spec.name, createServerEntry(spec));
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
    return this.connectedLive(server, signal).listResources(signal);
  }

  async listResourceTemplates(server: string, signal?: AbortSignal): Promise<readonly McpResourceTemplateItem[]> {
    return this.connectedLive(server, signal).listResourceTemplates(signal);
  }

  async readResource(server: string, uri: string, signal?: AbortSignal): Promise<string | McpResourceReadResult> {
    return this.connectedLive(server, signal).readResource(uri, signal);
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
    await Promise.all([...this.entries.values()].map(entry => stopServerEntry(entry, this.options.onStatusChange)));
  }

  private check(signal?: AbortSignal): void {
    if (this.closed || signal?.aborted) throw new FutrynError('CANCELLED');
  }

  private require(name: string): ServerEntry {
    const entry = this.entries.get(name);
    if (!entry) throw new FutrynError('NOT_FOUND');
    return entry;
  }

  private connectedLive(server: string, signal?: AbortSignal): LiveServer {
    this.check(signal);
    const entry = this.entries.get(server);
    if (!entry || entry.status.state !== 'connected' || !entry.live) throw new FutrynError('NOT_FOUND');
    return entry.live;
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
    const isCurrent = () =>
      !this.closed && entry.enabled && entry.generation === generation && this.entries.get(entry.spec.name) === entry;
    const options = buildServerConnectOptions({
      entry,
      hubOptions: this.options,
      lifetime,
      isCurrent,
      onReconnect: () => void this.start(entry, undefined, true),
    });
    const priorStopping = entry.stopping;
    const pending = (async () => {
      let live: LiveServer | undefined;
      let release: (() => void) | undefined;
      try {
        if (priorStopping) await priorStopping;
        if (this.runtime) release = await this.acquireDiscovery(startup);
        if (!isCurrent() || startup.aborted) throw new FutrynError('CANCELLED');
        const spec = options.resolveSpec ? await options.resolveSpec(entry.spec) : entry.spec;
        if (!isCurrent() || startup.aborted) throw new FutrynError('CANCELLED');
        live =
          spec.transport === 'stdio'
            ? await connectStdio(spec, options, startup, lifetime.signal)
            : await connectHttp(spec, options, startup, lifetime.signal);
        if (!isCurrent() || startup.aborted) {
          await live.close();
          throw new FutrynError('CANCELLED');
        }
        entry.live = live;
        entry.status = live.status;
        this.options.onStatusChange?.();
      } catch (error) {
        if (isCurrent()) {
          entry.status = mapStartErrorStatus({
            status: entry.status,
            error,
            redact: this.options.redact,
            cancelled: Boolean(signal?.aborted || this.closed),
          });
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
