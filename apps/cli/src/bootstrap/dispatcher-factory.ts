import {
  CosmewError,
  analysisCapability,
  permissionRuleDecision,
  type HookPort,
  type PermissionRuleSet,
  type PlanState,
  type ToolPort,
  type ToolResult,
} from '@cosmew/contracts';
import {LspManager, buildServerSpecs} from '@cosmew/code-intel';
import type {SqliteConversations, SqliteToolOutputArchive, ToolAuditStore} from '@cosmew/persistence';
import type {CosmewClient} from '@cosmew/sdk';
import {evaluateRead, terminalText, type Redactor, type SessionGrants} from '@cosmew/security';
import {
  NativeCommandRuntime,
  ToolDispatcher,
  type CommandRuntime,
  type SandboxConfig,
  type ToolDispatcherOptions,
} from '@cosmew/tools';
import type {SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';
import type {SubagentManager} from '@cosmew/agents';
import {createDebugLog} from './debug-log';
import type {McpManager} from '../mcp/main';

export interface ScopedToolDispatcherOptions {
  workspace: WorkspaceRoot;
  stateDirectory: string;
  outputArchive: {
    store: SqliteToolOutputArchive;
    scope: () => {workspace: string; session: string; inheritedSessions?: string[]};
  };
  skills: SkillCatalog;
  memories?: ToolDispatcherOptions['memories'];
  grants: SessionGrants;
  analysisOnly: () => boolean;
  permissionRules: () => PermissionRuleSet | undefined;
  commands: CommandRuntime;
  formatter: ToolDispatcherOptions['formatter'];
  sandbox: () => SandboxConfig;
  proxy: ToolDispatcherOptions['proxy'];
  sessionId: () => string | undefined;
  turnId: () => string | undefined;
  codeIntel: LspManager;
  codeIntelDiscoverable: () => boolean;
  web: ToolDispatcherOptions['web'];
  mcp: ToolDispatcherOptions['mcp'];
  agentState: ToolDispatcherOptions['agentState'];
  subagents: SubagentManager;
  hooks?: HookPort;
  redactor: Redactor;
  checkpoints: NonNullable<ToolDispatcherOptions['checkpoints']>;
  auditStore: ToolAuditStore;
  approve: ToolDispatcherOptions['approve'];
  lessonsEnabled?: ToolDispatcherOptions['lessonsEnabled'];
  settingsView?: ToolDispatcherOptions['settingsView'];
}

/**
 * Factory dùng chung cho ToolDispatcher của cả session gốc lẫn mọi turn subagent,
 * đảm bảo bất biến rằng toàn bộ thực thi tool đều đi qua một cổng policy duy nhất.
 */
export function createScopedToolDispatcher(options: ScopedToolDispatcherOptions): ToolDispatcher {
  const {outputArchive, redactor, auditStore, lessonsEnabled, settingsView, ...passthrough} = options;
  const debugLog = createDebugLog(process.env, text => redactor.text(text));
  return new ToolDispatcher({
    ...passthrough,
    ...(lessonsEnabled ? {lessonsEnabled} : {}),
    ...(settingsView ? {settingsView} : {}),
    outputArchive: {
      store: outputArchive.store,
      scope: outputArchive.scope,
      permissionContext: () => JSON.stringify(passthrough.permissionRules() ?? []),
      policy: () => permissionRuleDecision(passthrough.permissionRules(), {tool: 'Tool', target: 'tool_output'}),
    },
    toolPolicy: tool => permissionRuleDecision(passthrough.permissionRules(), {tool: 'Tool', target: tool}),
    commandPolicy: request => permissionRuleDecision(passthrough.permissionRules(), request),
    readPolicy: relative => permissionRuleDecision(passthrough.permissionRules(), {tool: 'Read', target: relative}),
    writePolicy: relative => permissionRuleDecision(passthrough.permissionRules(), {tool: 'Edit', target: relative}),
    redact: (text, incomplete) => (incomplete ? redactor.stream().push(text) : redactor.text(text)),
    redactStream: () => redactor.scopedStream(),
    audit: record => {
      debugLog?.write('tool', {...record});
      auditStore.append(record);
    },
  });
}

export interface RootSettingsViewDeps {
  mcpManager: McpManager;
  redactor: Redactor;
  sandbox: () => SandboxConfig;
  getClientStatus: () =>
    | {selection?: {modelId: string} | null; activeProvider?: {id: string} | null; reasoningEffort?: string | null}
    | undefined;
  getClientAppearance: () => {theme: string; mode: string; syncWithSystem: boolean} | undefined;
}

export type RootScopedToolDispatcherDeps = Omit<ScopedToolDispatcherOptions, 'outputArchive' | 'settingsView'> &
  Omit<RootSettingsViewDeps, 'redactor' | 'sandbox'> & {
    outputArchive: SqliteToolOutputArchive;
    lessonsEnabled: () => boolean;
    hooks: HookPort;
  };

export function createRootSettingsView(deps: RootSettingsViewDeps): NonNullable<ToolDispatcherOptions['settingsView']> {
  return section => {
    const visible = (value: string) => terminalText(deps.redactor.text(value)).slice(0, 128);
    switch (section) {
      case 'mcp':
        return deps.mcpManager.settingsView();
      case 'model': {
        const status = deps.getClientStatus();
        return {
          model: status?.selection ? visible(status.selection.modelId) : null,
          provider: status?.activeProvider ? visible(status.activeProvider.id) : null,
          reasoningEffort: status?.reasoningEffort ? visible(status.reasoningEffort) : null,
          management: '/model',
        };
      }
      case 'appearance': {
        const appearance = deps.getClientAppearance();
        return appearance
          ? {
              theme: visible(appearance.theme),
              mode: appearance.mode,
              syncWithSystem: appearance.syncWithSystem,
              management: '/config',
            }
          : {available: false, management: '/config'};
      }
      case 'permissions': {
        const sandbox = deps.sandbox();
        return {
          permissionMode: sandbox.permissionMode,
          sandboxEnabled: sandbox.enabled,
          autoAllowBashIfSandboxed: sandbox.autoAllowBash,
          allowsUnsandboxedCommands: sandbox.allowUnsandboxed,
          additionalDirectoryCount: sandbox.additionalDirectories.length,
          management: '/permissions',
        };
      }
    }
  };
}

export function createRootScopedToolDispatcher(deps: RootScopedToolDispatcherDeps): ToolDispatcher {
  const {outputArchive, mcpManager, getClientStatus, getClientAppearance, ...shared} = deps;
  return createScopedToolDispatcher({
    ...shared,
    outputArchive: {
      store: outputArchive,
      scope: () => ({workspace: shared.workspace.root, session: shared.sessionId() ?? ''}),
    },
    settingsView: createRootSettingsView({
      mcpManager,
      redactor: shared.redactor,
      sandbox: shared.sandbox,
      getClientStatus,
      getClientAppearance,
    }),
  });
}

export function createWorkspaceLanguageServers(deps: {
  workspace: WorkspaceRoot;
  stateDirectory: string;
  lspServers: Parameters<typeof buildServerSpecs>[0];
  permissionRules: () => PermissionRuleSet | undefined;
  runtimeProvider: () => CommandRuntime;
  commandRuntimesClosed: () => boolean;
  trackManager: (manager: LspManager) => void;
}): LspManager {
  const manager = new LspManager({
    workspace: deps.workspace,
    servers: buildServerSpecs(deps.lspServers),
    canRead: file =>
      evaluateRead(file.relative, file.absolute, {stateDirectory: deps.stateDirectory}).effect === 'allow' &&
      !['deny', 'ask'].includes(
        permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: file.relative}) ?? '',
      ) &&
      !['deny', 'ask'].includes(permissionRuleDecision(deps.permissionRules(), {tool: 'Tool', target: 'lsp'}) ?? ''),
    launch: (argv, cwd) => {
      const runtime = deps.runtimeProvider();
      if (!runtime.spawnService) throw new CosmewError('UNSUPPORTED');
      return runtime.spawnService(argv, cwd);
    },
    available: () => {
      if (deps.commandRuntimesClosed()) return false;
      const runtime = deps.runtimeProvider();
      return !!runtime.spawnService && runtime.availability().ok;
    },
  });
  deps.trackManager(manager);
  return manager;
}

export function languageServerDiscoverable(
  runtimeProvider: () => CommandRuntime,
  managerProvider: () => LspManager,
  commandRuntimesClosed: () => boolean,
): () => boolean {
  return () => {
    if (commandRuntimesClosed()) return false;
    const runtime = runtimeProvider();
    return runtime instanceof NativeCommandRuntime
      ? !!runtime.spawnService && (runtime.knownAvailability()?.ok ?? true)
      : managerProvider().available();
  };
}

export function createRootAgentStatePort(deps: {
  getClient: () => CosmewClient | undefined;
  conversations: SqliteConversations;
  plans: Map<string, PlanState | null>;
}): ToolDispatcherOptions['agentState'] {
  return {
    updatePlan: plan => {
      const client = deps.getClient();
      const id = client?.activeSession()?.id;
      if (!id) return;
      deps.conversations.savePlan(id, plan);
      deps.plans.set(id, plan);
      client?.planUpdated();
    },
    canEnterPlanMode: () => deps.getClient()?.canEnterPlanMode() === true,
    enterPlanMode: input => {
      const client = deps.getClient();
      return client ? client.enterPlanMode(input) : {mode: 'plan' as const};
    },
    canWritePlan: () => deps.getClient()?.canProposePlan() === true,
    savePlanDraft: (plan, title) => {
      const saved = deps.getClient()?.savePlanDraft(plan, {title, source: 'agent'});
      return {path: saved?.path, revision: saved?.revision ?? 1};
    },
    getPlanDraft: () => deps.getClient()?.planProposal() ?? null,
    canProposePlan: () => deps.getClient()?.canProposePlan() === true,
    proposePlan: (plan, signal, title) => {
      const client = deps.getClient();
      return client
        ? title !== undefined
          ? client.proposePlan(plan, signal, title)
          : client.proposePlan(plan, signal)
        : Promise.resolve({kind: 'unavailable' as const, reason: 'no client'});
    },
    askUser: (questions, signal) => {
      const client = deps.getClient();
      return client
        ? client.askUser(questions, signal)
        : Promise.resolve({kind: 'unavailable' as const, reason: 'no client'});
    },
    canAskUser: () => deps.getClient()?.userInputReady() === true,
  };
}

export function createRootToolPort(deps: {
  toolsEnabled: () => boolean;
  tools: () => ToolDispatcher;
  isAnalysisOnly: () => boolean;
  workspaceTree: () => WorkspaceRoot;
  activeSessionId: () => string | undefined;
  rememberRuleFile: (sessionId: string, relativePath: string) => void;
  withNestedInstructions: (result: ToolResult, signal?: AbortSignal) => Promise<ToolResult>;
}): ToolPort {
  return {
    descriptors: () => (deps.toolsEnabled() ? deps.tools().descriptors() : []),
    hiddenToolNames: () => (deps.toolsEnabled() ? deps.tools().hiddenToolNames() : []),
    outputArchiveAvailable: outputId => deps.toolsEnabled() && deps.tools().outputArchiveAvailable(outputId),
    invoke: async (call, signal, onOutput, onEvent): Promise<ToolResult> => {
      if (deps.toolsEnabled()) {
        const analysis = deps.isAnalysisOnly();
        const descriptor = deps
          .tools()
          .descriptors()
          .find(item => item.name === call.name);
        if (analysis && !analysisCapability(descriptor?.capability))
          return {
            callId: call.id,
            name: call.name,
            status: 'denied',
            code: 'MODE_RESTRICTED',
            content:
              'Plan and Review modes permit only read, search, code-intelligence, plan, question and web-read tools. Nothing was executed.',
          };
        const result = await deps.tools().invoke(call, signal, onOutput, onEvent);
        if (result.status === 'ok' && result.target && ['edit', 'write', 'apply_patch'].includes(call.name)) {
          const id = deps.activeSessionId();
          if (id) {
            try {
              const resolved = deps.workspaceTree().resolve(result.target);
              if (resolved.relative && resolved.relative !== '.') deps.rememberRuleFile(id, resolved.relative);
            } catch {
              /* bỏ qua các đích ngoài workspace khi so khớp rule của repo */
            }
          }
        }
        return call.name === 'read' ? deps.withNestedInstructions(result, signal) : result;
      }
      return {
        callId: call.id,
        name: call.name,
        status: 'denied',
        code: 'TOOLS_DISABLED',
        content: 'Workspace tools are not enabled for this session.',
      };
    },
  };
}
