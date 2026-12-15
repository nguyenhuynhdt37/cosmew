import {readOptimizationFlags, type ToolDescriptor} from '@cosmew/contracts';
import {clonePlainJson, isToolDiscoveryDenied, type ToolDispatcherOptions} from '../../context/main';
import type {ToolHandler} from '../types';
import {
  buildMcpToolHandler,
  MCP_DEFER_SCHEMA_BYTES,
  MCP_DEFER_TOOL_THRESHOLD,
  MCP_TOOL_NAME,
  mcpReviewArguments,
  parseQualifiedServer,
  parseQualifiedTool,
  toSearchMatch,
  type McpSearchMatch,
} from './mcp-helpers';

export {MCP_DEFER_SCHEMA_BYTES, MCP_DEFER_TOOL_THRESHOLD, mcpReviewArguments, type McpSearchMatch};

const MAX_DEFERRED_SESSIONS = 32;
const MAX_ACTIVATED_PER_SESSION = 64;

/**
 * Remote MCP tools are registered lazily and kept by name so an approval that awaits the user
 * still executes the same handler. A name that disappears from the hub is dropped. When the
 * catalog exceeds the deferral threshold (ADR 0119), only session-activated tools are exposed in
 * `descriptors()` while `resolve()` continues to route all live tools through full validation and
 * ToolDispatcher authorization.
 */
export class McpToolSource {
  private readonly handlers = new Map<
    string,
    {handler: ToolHandler; signature: string; schemaBytes: number; searchDescription: string; valid: boolean}
  >();
  private readonly activatedBySession = new Map<string, Set<string>>();
  private lastVersion: string | undefined;
  private cachedValid: {handler: ToolHandler; schemaBytes: number; searchDescription: string}[] = [];
  constructor(private readonly options: ToolDispatcherOptions) {}

  resolve(name: string): ToolHandler | undefined {
    this.sync();
    return this.handlers.get(name)?.handler;
  }

  isDeferred(): boolean {
    return this.visibleCatalog().deferred;
  }

  serverSummary(): {totalTools: number; servers: {name: string; tools: number}[]} {
    const {summary} = this.visibleCatalog();
    return {
      totalTools: summary.totalTools,
      servers: summary.servers.map(server => ({...server})),
    };
  }

  activate(names: readonly string[]): McpSearchMatch[] {
    const active = this.availableHandlers();
    const byName = new Map(active.map(item => [item.handler.descriptor.name, item.handler]));
    const set = this.sessionSet();
    const matched: McpSearchMatch[] = [];
    for (const raw of names) {
      const name = raw.trim();
      const handler = byName.get(name);
      if (!handler) continue;
      if (!set.has(name)) {
        if (set.size >= MAX_ACTIVATED_PER_SESSION) {
          const oldest = set.values().next().value;
          if (oldest !== undefined) set.delete(oldest);
        }
        set.add(name);
      }
      matched.push(toSearchMatch(handler));
    }
    return matched;
  }

  search(query: string, maxResults = 8): {matches: McpSearchMatch[]; totalAvailable: number} {
    const active = this.availableHandlers();
    const limit = Math.max(1, Math.min(20, Math.trunc(maxResults)));
    const trimmed = query.trim();
    if (!trimmed) return {matches: [], totalAvailable: active.length};

    if (/^select:/i.test(trimmed)) {
      const requested = trimmed
        .slice('select:'.length)
        .split(/[,\s]+/)
        .map(item => item.trim())
        .filter(Boolean)
        .slice(0, limit);
      return {matches: this.activate(requested), totalAvailable: active.length};
    }

    const rawTokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 16);
    const required: string[] = [];
    const terms: string[] = [];
    for (const token of rawTokens) {
      if (token.startsWith('+') && token.length > 1) required.push(token.slice(1));
      else terms.push(token);
    }

    const scored: {score: number; handler: ToolHandler}[] = [];
    for (const item of active) {
      const name = item.handler.descriptor.name;
      const lowerName = name.toLowerCase();
      const server = (parseQualifiedServer(name) ?? '').toLowerCase();
      const toolPart = (parseQualifiedTool(name) ?? '').toLowerCase();
      const qualifiedBody = `${server}__${toolPart}`;
      const desc = item.searchDescription;
      const haystack = `${qualifiedBody} ${server} ${toolPart} ${desc}`;

      if (required.some(req => req !== lowerName && !haystack.includes(req))) continue;

      let score = required.length * 10;
      for (const term of terms) {
        if (lowerName === term || toolPart === term) score += 20;
        else if (server === term) score += 12;
        else if (toolPart.includes(term)) score += 8;
        else if (qualifiedBody.includes(term)) score += 6;
        else if (desc.includes(term)) score += 3;
      }
      if (terms.length === 0 && required.length > 0) score += 1;
      if (score > 0) scored.push({score, handler: item.handler});
    }

    scored.sort((a, b) => b.score - a.score || a.handler.descriptor.name.localeCompare(b.handler.descriptor.name));
    const names = scored.slice(0, limit).map(item => item.handler.descriptor.name);
    return {matches: this.activate(names), totalAvailable: active.length};
  }

  validNames(): string[] {
    this.sync();
    return this.cachedValid.map(item => item.handler.descriptor.name);
  }

  descriptors(): ToolDescriptor[] {
    const {available: active, deferred} = this.visibleCatalog();
    if (!deferred) return active.map(item => clonePlainJson(item.handler.descriptor));
    const activated = this.activatedBySession.get(this.sessionKey());
    if (!activated || activated.size === 0) return [];
    const live = new Map(active.map(item => [item.handler.descriptor.name, item.handler.descriptor]));
    for (const name of activated) if (!live.has(name)) activated.delete(name);
    const names = readOptimizationFlags().toolSchema
      ? [...activated]
      : [...live.keys()].filter(name => activated.has(name));
    return names.map(name => clonePlainJson(live.get(name)!));
  }

  private sessionKey(): string {
    return this.options.sessionId?.() ?? '__default__';
  }

  private sessionSet(): Set<string> {
    const key = this.sessionKey();
    let set = this.activatedBySession.get(key);
    if (set) {
      this.activatedBySession.delete(key);
      this.activatedBySession.set(key, set);
      return set;
    }
    if (this.activatedBySession.size >= MAX_DEFERRED_SESSIONS) {
      const oldest = this.activatedBySession.keys().next().value;
      if (oldest !== undefined) this.activatedBySession.delete(oldest);
    }
    set = new Set<string>();
    this.activatedBySession.set(key, set);
    return set;
  }

  private isLive(name: string): boolean {
    if (this.options.mcp?.toolsVersion) {
      this.sync();
      return this.handlers.has(name);
    }
    return (this.options.mcp?.tools() ?? []).some(tool => tool.name === name);
  }

  private availableHandlers(): {handler: ToolHandler; schemaBytes: number; searchDescription: string}[] {
    return this.visibleCatalog().available;
  }

  private visibleCatalog(): {
    available: {handler: ToolHandler; schemaBytes: number; searchDescription: string}[];
    deferred: boolean;
    summary: {totalTools: number; servers: {name: string; tools: number}[]};
  } {
    this.sync();
    const available: {handler: ToolHandler; schemaBytes: number; searchDescription: string}[] = [];
    const counts = new Map<string, number>();
    let totalBytes = 0;
    let deferred = false;
    for (const item of this.cachedValid) {
      const name = item.handler.descriptor.name;
      if (isToolDiscoveryDenied(this.options, name)) continue;
      available.push(item);
      totalBytes += item.schemaBytes;
      if (!deferred && (available.length > MCP_DEFER_TOOL_THRESHOLD || totalBytes > MCP_DEFER_SCHEMA_BYTES)) {
        deferred = true;
      }
      const server = parseQualifiedServer(name);
      if (server) counts.set(server, (counts.get(server) ?? 0) + 1);
    }
    const servers = [...counts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, tools]) => ({name, tools}));
    return {available, deferred, summary: {totalTools: available.length, servers}};
  }

  private sync(): void {
    const version = this.options.mcp?.toolsVersion?.();
    if (version !== undefined && this.lastVersion === version) return;

    const specs = this.options.mcp?.tools() ?? [];
    const live = new Set<string>();
    for (const spec of specs) {
      if (!MCP_TOOL_NAME.test(spec.name) || spec.name.length > 100) continue;
      live.add(spec.name);
      let signature: string;
      let schemaBytes = 0;
      try {
        const schemaJson = JSON.stringify(spec.inputSchema);
        signature = JSON.stringify([
          spec.description,
          schemaJson,
          spec.readOnlyHint === true,
          spec.identity,
          spec.configurationOrigin,
        ]);
        schemaBytes = Buffer.byteLength(schemaJson) + Buffer.byteLength(spec.description ?? '');
      } catch {
        signature = 'invalid-schema';
      }
      let entry = this.handlers.get(spec.name);
      if (!entry || entry.signature !== signature) {
        const built = buildMcpToolHandler(this.options, spec, () => this.isLive(spec.name));
        entry = {
          handler: built.handler,
          valid: built.valid,
          searchDescription: built.searchDescription,
          signature,
          schemaBytes,
        };
        this.handlers.set(spec.name, entry);
      }
    }
    for (const name of this.handlers.keys()) if (!live.has(name)) this.handlers.delete(name);

    const valid: {handler: ToolHandler; schemaBytes: number; searchDescription: string}[] = [];
    for (const entry of this.handlers.values()) {
      if (!entry.valid) continue;
      valid.push({
        handler: entry.handler,
        schemaBytes: entry.schemaBytes,
        searchDescription: entry.searchDescription,
      });
    }
    this.cachedValid = valid;
    this.lastVersion = version;
  }
}
