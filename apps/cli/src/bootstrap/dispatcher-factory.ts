import {
  CosmewError,
  analysisCapability,
  permissionRuleDecision,
  type HookPort,
  type PermissionRuleRequest,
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
import {detectProductSurface, type SkillCatalog, type WorkspaceRoot} from '@cosmew/workspace';
import type {SubagentManager} from '@cosmew/agents';
import type {McpManager} from './mcp-manager';
import {captureVerificationChangedPaths} from './verification-qa-diff';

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
  workspaceFingerprint?: ToolDispatcherOptions['workspaceFingerprint'];
  verificationChangedPaths?: ToolDispatcherOptions['verificationChangedPaths'];
  verificationSurface?: ToolDispatcherOptions['verificationSurface'];
  lessonsEnabled?: ToolDispatcherOptions['lessonsEnabled'];
  settingsView?: ToolDispatcherOptions['settingsView'];
  includeNetworkPolicy?: boolean;
  includeVerificationDenyRule?: boolean;
}

/**
 * Shared ToolDispatcher factory used for both the root session and every subagent turn,
 * enforcing the invariant that all tool execution passes through a single policy gate.
 */
export function createScopedToolDispatcher(options: ScopedToolDispatcherOptions): ToolDispatcher {
  const verificationDenyRule = options.includeVerificationDenyRule
    ? (request: PermissionRuleRequest) =>
        options
          .permissionRules()
          ?.deny.find(rule => permissionRuleDecision({allow: [], ask: [], deny: [rule]}, request) === 'deny')
    : undefined;

  return new ToolDispatcher({
    workspace: options.workspace,
    ...(options.workspaceFingerprint !== undefined ? {workspaceFingerprint: options.workspaceFingerprint} : {}),
    ...(options.verificationChangedPaths ? {verificationChangedPaths: options.verificationChangedPaths} : {}),
    ...(options.verificationSurface ? {verificationSurface: options.verificationSurface} : {}),
    ...(options.lessonsEnabled ? {lessonsEnabled: options.lessonsEnabled} : {}),
    outputArchive: {
      store: options.outputArchive.store,
      scope: options.outputArchive.scope,
      permissionContext: () => JSON.stringify(options.permissionRules() ?? []),
      policy: () => permissionRuleDecision(options.permissionRules(), {tool: 'Tool', target: 'tool_output'}),
    },
    skills: options.skills,
    memories: options.memories,
    grants: options.grants,
    analysisOnly: options.analysisOnly,
    stateDirectory: options.stateDirectory,
    ...(options.settingsView ? {settingsView: options.settingsView} : {}),
    toolPolicy: tool => permissionRuleDecision(options.permissionRules(), {tool: 'Tool', target: tool}),
    permissionRules: options.permissionRules,
    commandPolicy: request => permissionRuleDecision(options.permissionRules(), request),
    ...(options.includeNetworkPolicy
      ? {networkPolicy: origin => permissionRuleDecision(options.permissionRules(), {tool: 'WebFetch', target: origin})}
      : {}),
    ...(verificationDenyRule ? {verificationDenyRule} : {}),
    readPolicy: relative => permissionRuleDecision(options.permissionRules(), {tool: 'Read', target: relative}),
    writePolicy: relative => permissionRuleDecision(options.permissionRules(), {tool: 'Edit', target: relative}),
    commands: options.commands,
    formatter: options.formatter,
    sandbox: options.sandbox,
    proxy: options.proxy,
    sessionId: options.sessionId,
    turnId: options.turnId,
    codeIntel: options.codeIntel,
    codeIntelDiscoverable: options.codeIntelDiscoverable,
    web: options.web,
    mcp: options.mcp,
    agentState: options.agentState,
    subagents: options.subagents,
    hooks: options.hooks,
    redact: (text, incomplete) => (incomplete ? options.redactor.stream().push(text) : options.redactor.text(text)),
    redactStream: () => options.redactor.scopedStream(),
    checkpoints: options.checkpoints,
    audit: record => options.auditStore.append(record),
    approve: options.approve,
  });
}

export function createRootScopedToolDispatcher(deps: {
  workspaceRoot: string;
  workspace: WorkspaceRoot;
  stateDirectory: string;
  workspaceFingerprint: ToolDispatcherOptions['workspaceFingerprint'];
  verificationReadAllowed: (path: string) => boolean;
  permissionRules: () => PermissionRuleSet | undefined;
  lessonsEnabled: () => boolean;
  outputArchive: SqliteToolOutputArchive;
  sessionId: () => string | undefined;
  turnId: () => string | undefined;
  skills: SkillCatalog;
  memories?: ToolDispatcherOptions['memories'];
  checkpoints: NonNullable<ToolDispatcherOptions['checkpoints']>;
  grants: SessionGrants;
  analysisOnly: () => boolean;
  mcpManager: McpManager;
  getClientStatus: () =>
    | {selection?: {modelId: string} | null; activeProvider?: {id: string} | null; reasoningEffort?: string | null}
    | undefined;
  getClientAppearance: () => {theme: string; mode: string; syncWithSystem: boolean} | undefined;
  sandbox: () => SandboxConfig;
  commands: CommandRuntime;
  formatter: ToolDispatcherOptions['formatter'];
  proxy: ToolDispatcherOptions['proxy'];
  codeIntel: LspManager;
  codeIntelDiscoverable: () => boolean;
  web: ToolDispatcherOptions['web'];
  mcp: ToolDispatcherOptions['mcp'];
  agentState: ToolDispatcherOptions['agentState'];
  subagents: SubagentManager;
  hooks: HookPort;
  redactor: Redactor;
  auditStore: ToolAuditStore;
  approve: ToolDispatcherOptions['approve'];
}): ToolDispatcher {
  return createScopedToolDispatcher({
    workspace: deps.workspace,
    workspaceFingerprint: deps.workspaceFingerprint,
    verificationChangedPaths: () =>
      captureVerificationChangedPaths(deps.workspaceRoot, deps.verificationReadAllowed, text =>
        deps.redactor.text(text),
      ),
    verificationSurface: async () => {
      const rules = deps.permissionRules();
      const read = permissionRuleDecision(rules, {tool: 'Tool', target: 'read'});
      if (read === 'ask' || read === 'deny') return;
      return detectProductSurface(
        deps.workspace.root,
        undefined,
        (relative, absolute) =>
          evaluateRead(relative, absolute, {stateDirectory: deps.stateDirectory}).effect === 'allow' &&
          !['ask', 'deny'].includes(
            permissionRuleDecision(deps.permissionRules(), {tool: 'Read', target: relative}) ?? '',
          ),
        text => deps.redactor.text(text),
      );
    },
    lessonsEnabled: deps.lessonsEnabled,
    outputArchive: {
      store: deps.outputArchive,
      scope: () => ({workspace: deps.workspace.root, session: deps.sessionId() ?? ''}),
    },
    skills: deps.skills,
    memories: deps.memories,
    checkpoints: deps.checkpoints,
    grants: deps.grants,
    analysisOnly: deps.analysisOnly,
    stateDirectory: deps.stateDirectory,
    settingsView: section => {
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
    },
    permissionRules: deps.permissionRules,
    commands: deps.commands,
    formatter: deps.formatter,
    sandbox: deps.sandbox,
    proxy: deps.proxy,
    sessionId: deps.sessionId,
    turnId: deps.turnId,
    codeIntel: deps.codeIntel,
    codeIntelDiscoverable: deps.codeIntelDiscoverable,
    web: deps.web,
    mcp: deps.mcp,
    agentState: deps.agentState,
    subagents: deps.subagents,
    hooks: deps.hooks,
    redactor: deps.redactor,
    auditStore: deps.auditStore,
    approve: deps.approve,
    includeNetworkPolicy: true,
    includeVerificationDenyRule: true,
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
    verificationSurface: () => (deps.toolsEnabled() ? deps.tools().verificationSurface() : Promise.resolve(undefined)),
    verificationChangedPaths: () => (deps.toolsEnabled() ? deps.tools().verificationChangedPaths() : []),
    verificationLiveServerUrls: () => (deps.toolsEnabled() ? deps.tools().verificationLiveServerUrls() : []),
    verificationWorkspace: async dispatch => {
      if (deps.toolsEnabled()) return deps.tools().verificationWorkspace(dispatch);
      const prior = dispatch.workspace?.previous();
      if (prior?.coverage !== 'unavailable')
        dispatch.workspace?.record({
          workspace: {coverage: 'unavailable'},
          ...(prior ? {unscopedChange: true} : {}),
        });
    },
    verificationOracle: (path, signal) =>
      deps.toolsEnabled() ? deps.tools().verificationOracle(path, signal) : Promise.resolve(undefined),
    verificationPlan: () => (deps.toolsEnabled() ? deps.tools().verificationPlan() : undefined),
    verificationProbes: () => (deps.toolsEnabled() ? deps.tools().verificationProbes() : []),
    verificationHasBackgroundTask: () => deps.toolsEnabled() && deps.tools().verificationHasBackgroundTask(),
    verificationBrowserTools: () => (deps.toolsEnabled() ? deps.tools().verificationBrowserTools() : []),
    verificationMcpDescriptors: () => (deps.toolsEnabled() ? deps.tools().verificationMcpDescriptors() : []),
    verificationDesktopTools: () => (deps.toolsEnabled() ? deps.tools().verificationDesktopTools() : []),
    verificationMobileTools: () => (deps.toolsEnabled() ? deps.tools().verificationMobileTools() : []),
    invoke: async (
      call,
      signal,
      onOutput,
      onEvent,
      verification?: Parameters<ToolPort['invoke']>[4],
    ): Promise<ToolResult> => {
      if (deps.toolsEnabled()) {
        const analysis = deps.isAnalysisOnly();
        const descriptor =
          verification && call.name === 'verification_plan'
            ? deps.tools().verificationPlan()
            : [...deps.tools().descriptors(), ...(verification ? deps.tools().verificationProbes() : [])].find(
                item => item.name === call.name,
              );
        if (analysis && !analysisCapability(descriptor?.capability))
          return {
            callId: call.id,
            name: call.name,
            status: 'denied',
            code: 'MODE_RESTRICTED',
            content:
              'Plan and Review modes permit only read, search, code-intelligence, plan, question and web-read tools. Nothing was executed.',
          };
        const result = await deps.tools().invoke(call, signal, onOutput, onEvent, verification);
        if (result.status === 'ok' && result.target && ['edit', 'write', 'apply_patch'].includes(call.name)) {
          const id = deps.activeSessionId();
          if (id) {
            try {
              const resolved = deps.workspaceTree().resolve(result.target);
              if (resolved.relative && resolved.relative !== '.') deps.rememberRuleFile(id, resolved.relative);
            } catch {
              /* ignore outside-workspace targets for repo rule matching */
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
