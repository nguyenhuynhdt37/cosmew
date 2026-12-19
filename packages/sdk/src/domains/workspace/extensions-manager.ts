import {
  CosmewError,
  emptyVoiceStatus,
  emptyWebSearchStatus,
  type HookManagementAction,
  type HookManagementResult,
  type HooksManagerSnapshot,
  type HooksSnapshot,
  type McpManagementAction,
  type McpManagementResult,
  type McpManagerSnapshot,
  type McpServersSnapshot,
  type PluginManagementAction,
  type PluginManagementResult,
  type PluginSnapshot,
  type VoiceConfigPatch,
  type VoiceStatus,
  type VoiceTestResult,
  type VoiceTranscriptionRequest,
  type VoiceTranscriptionResult,
  type WebSearchConfigPatch,
  type WebSearchProviderId,
  type WebSearchStatus,
  type WebSearchTestResult,
} from '@cosmew/contracts';
import type {BackendCapabilitiesReport, McpStatusReport, TerminalRuntimeReport} from '../types/client-types';
import {McpManagementError} from '../types/helpers';
import type {WorkspaceResourcesHost} from './types';

/** Quản lý máy chủ MCP, plugin, hook vòng đời, tool khả dụng, năng lực và báo cáo runtime terminal. */
export class ExtensionsManager {
  constructor(private readonly host: WorkspaceResourcesHost) {}

  plugins(): PluginSnapshot {
    if (!this.host.ports.plugins) {
      return {supported: false, directory: '', plugins: [], untrustedCount: 0, diagnostics: []};
    }
    return structuredClone(this.host.ports.plugins());
  }

  async managePlugin(action: PluginManagementAction, signal?: AbortSignal): Promise<PluginManagementResult> {
    if (!this.host.ports.managePlugin) throw new CosmewError('UNSUPPORTED');
    const result = structuredClone(await this.host.ports.managePlugin(action, signal));
    this.host.notifyStateChange();
    return result;
  }

  async reloadPlugins(signal?: AbortSignal): Promise<PluginSnapshot> {
    if (!this.host.ports.reloadPlugins) throw new CosmewError('UNSUPPORTED');
    const snapshot = structuredClone(await this.host.ports.reloadPlugins(signal));
    this.host.notifyStateChange();
    return snapshot;
  }

  mcpStatus(): McpStatusReport {
    try {
      return this.host.ports.mcpStatus?.() ?? {configPath: '', servers: [], problems: []};
    } catch {
      return {configPath: '', servers: [], problems: ['MCP status is unavailable.']};
    }
  }

  async mcpManager(): Promise<McpManagerSnapshot> {
    return structuredClone(
      (await this.host.ports.mcpManagerSnapshot?.()) ?? {supported: false, configPath: '', servers: [], problems: []},
    );
  }

  async manageMcp(action: McpManagementAction, signal?: AbortSignal): Promise<McpManagementResult> {
    if (!this.host.ports.manageMcp) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    const mutating = !['search', 'recommended', 'doctor', 'parse', 'import-scan'].includes(action.type);
    if (mutating) this.host.invalidateMcpPermissions();
    try {
      return structuredClone(await this.host.ports.manageMcp(action, signal));
    } catch (error) {
      if (error instanceof CosmewError)
        throw new McpManagementError(error.code, this.host.ports.sanitizeText(error.message).slice(0, 300));
      throw error;
    } finally {
      this.host.notifyStateChange();
    }
  }

  webSearchStatus(): WebSearchStatus {
    return structuredClone(this.host.ports.webSearch?.status() ?? emptyWebSearchStatus());
  }

  async updateWebSearch(patch: WebSearchConfigPatch): Promise<WebSearchStatus> {
    if (!this.host.ports.webSearch) throw new CosmewError('UNSUPPORTED');
    try {
      return structuredClone(await this.host.ports.webSearch.update(patch));
    } finally {
      this.host.notifyStateChange();
    }
  }

  async testWebSearch(provider?: WebSearchProviderId, signal?: AbortSignal): Promise<WebSearchTestResult> {
    if (!this.host.ports.webSearch) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    try {
      return structuredClone(await this.host.ports.webSearch.test(provider, signal));
    } finally {
      this.host.notifyStateChange();
    }
  }

  voiceStatus(): VoiceStatus {
    return structuredClone(this.host.ports.voice?.status() ?? emptyVoiceStatus());
  }

  async updateVoice(patch: VoiceConfigPatch): Promise<VoiceStatus> {
    if (!this.host.ports.voice) throw new CosmewError('UNSUPPORTED');
    try {
      return structuredClone(await this.host.ports.voice.update(patch));
    } finally {
      this.host.notifyStateChange();
    }
  }

  async testVoice(target?: string, signal?: AbortSignal): Promise<VoiceTestResult> {
    if (!this.host.ports.voice) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    try {
      return structuredClone(await this.host.ports.voice.test(target, signal));
    } finally {
      this.host.notifyStateChange();
    }
  }

  async transcribeVoice(request: VoiceTranscriptionRequest, signal?: AbortSignal): Promise<VoiceTranscriptionResult> {
    if (!this.host.ports.voice) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    return structuredClone(await this.host.ports.voice.transcribe(request, signal));
  }

  async hooksManager(): Promise<HooksManagerSnapshot> {
    if (!this.host.ports.hooksManagerSnapshot) {
      return {
        supported: false,
        enabled: false,
        userConfigPath: '',
        hooks: [],
        installedCounts: {},
        activeCount: 0,
        disabledCount: 0,
        untrustedRepoCount: 0,
        untrustedPluginCount: 0,
        diagnostics: [],
      };
    }
    return structuredClone(await this.host.ports.hooksManagerSnapshot());
  }

  async manageHooks(action: HookManagementAction, signal?: AbortSignal): Promise<HookManagementResult> {
    if (!this.host.ports.manageHooks) throw new CosmewError('UNSUPPORTED');
    if (signal?.aborted) throw new CosmewError('CANCELLED');
    try {
      return structuredClone(await this.host.ports.manageHooks(action, signal));
    } finally {
      this.host.notifyStateChange();
    }
  }

  hooks(): HooksSnapshot {
    const raw = this.host.ports.hooks?.();
    if (!raw) return {supported: false, hooks: []};
    return {
      supported: raw.supported,
      ...(raw.enabled !== undefined ? {enabled: raw.enabled} : {}),
      ...(raw.disabledReason ? {disabledReason: this.host.ports.sanitizeText(raw.disabledReason)} : {}),
      ...(raw.untrustedPendingCount !== undefined ? {untrustedPendingCount: raw.untrustedPendingCount} : {}),
      ...(raw.installedCounts ? {installedCounts: {...raw.installedCounts}} : {}),
      ...(raw.untrustedRepoCount !== undefined ? {untrustedRepoCount: raw.untrustedRepoCount} : {}),
      ...(raw.untrustedPluginCount !== undefined ? {untrustedPluginCount: raw.untrustedPluginCount} : {}),
      ...(raw.diagnostics?.length ? {diagnostics: raw.diagnostics.map(d => this.host.ports.sanitizeText(d))} : {}),
      hooks: raw.hooks.map(hook => ({
        ...hook,
        command: this.host.ports.sanitizeText(hook.command),
        ...(hook.matcher ? {matcher: this.host.ports.sanitizeText(hook.matcher)} : {}),
        ...(hook.statusMessage ? {statusMessage: this.host.ports.sanitizeText(hook.statusMessage)} : {}),
      })),
    };
  }

  mcpServers(): McpServersSnapshot {
    const report = this.mcpStatus();
    return {
      servers: [
        ...report.servers.map(server => ({
          name: this.host.ports.sanitizeText(server.name),
          status: server.state,
          toolCount: server.tools,
          source: this.host.ports.sanitizeText(report.configPath),
        })),
        ...(this.host.ports.searchMcpStatus?.() ?? []).map(server => ({
          ...server,
          name: this.host.ports.sanitizeText(server.name),
          source: this.host.ports.sanitizeText(server.source),
        })),
      ],
      supported: {
        stdioManagement: Boolean(this.host.ports.manageMcp),
        oauthManagement: Boolean(this.host.ports.manageMcp),
      },
    };
  }

  availableTools(): string[] {
    if (!this.host.toolsReachModel()) return [];
    try {
      return this.host.ports.availableTools?.() ?? [];
    } catch {
      return [];
    }
  }

  capabilities(): BackendCapabilitiesReport {
    return {
      providerAuth: 'implemented',
      streamingChat: 'implemented',
      sessionPersistence: 'implemented',
      themesAndWallpapers: 'implemented',
      workspaceDiff: 'implemented',
      permissionDialog: 'implemented',
      generalToolsExecution: this.host.ports.availableTools ? 'implemented' : 'not-implemented',
      mcpIntegration: this.host.ports.mcpStatus ? 'partial' : 'not-implemented',
      hooks: this.host.ports.hooks ? 'implemented' : 'not-implemented',
      pluginHost: this.host.ports.plugins ? 'implemented' : 'not-implemented',
      delegatedSubagents: this.host.ports.subagents ? 'implemented' : 'not-implemented',
    };
  }

  effectiveTerminalRuntime(): TerminalRuntimeReport {
    const unavailable: TerminalRuntimeReport = {
      label: 'Unavailable',
      available: false,
      sandbox: 'unavailable',
      unsandboxedAllowed: false,
      limitations: [],
    };
    if (!this.host.toolsEnabled()) return {...unavailable, label: 'Disabled', reason: 'Folder consent required.'};
    try {
      return this.host.ports.terminalRuntime?.() ?? {...unavailable, reason: 'Runtime details unavailable.'};
    } catch {
      return {...unavailable, reason: 'Runtime inspection failed; execution remains unavailable.'};
    }
  }
}
