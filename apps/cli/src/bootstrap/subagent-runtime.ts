import {basename, dirname, join} from 'node:path';
import {
  CosmewError,
  attributeUsage,
  knownCostUSD,
  permissionRuleDecision,
  type Account,
  type ForkedPromptPrefix,
  type GoalView,
  type HookPort,
  type Message,
  type ModelInfo,
  type ModelPort,
  type PermissionMode,
  type PermissionRuleSet,
  type ProjectContextPort,
  type Selection,
  type SkillsPort,
  type SubagentEvent,
  type SubagentNotice,
  type SubagentPromptAttribution,
  type SubagentWorktreePort,
  type ToolPort,
  type ToolResult,
} from '@cosmew/contracts';
import {
  BatchRunner,
  SubagentManager,
  SubagentScheduler,
  effectiveSubagentSandbox,
  filterSubagentTools,
  isToolAllowedForProfile,
  type ChildRunContext,
} from '@cosmew/agents';
import type {LspManager, buildServerSpecs} from '@cosmew/code-intel';
import {Conversation, GoalRunner, SessionScheduler, type CompactionModelTarget} from '@cosmew/core';
import type {WebSearchClient} from '@cosmew/mcp';
import type {ModelRouter} from '@cosmew/models';
import type {HostConfigStore} from './host-config';
import type {SqliteConversations, SqliteGoalStore, SqliteToolOutputArchive, ToolAuditStore} from '@cosmew/persistence';
import type {AccountVerificationFailure, GoalTurnExecutionResult} from '@cosmew/sdk';
import {terminalText, type Redactor, type SessionGrants} from '@cosmew/security';
import {
  HookExecutor,
  type ApprovalRequest,
  type CommandRuntime,
  type SandboxConfig,
  type SandboxProxy,
  type ToolDispatcherOptions,
} from '@cosmew/tools';
import {
  GitWorktrees,
  WorktreeError,
  WorkspaceRoot,
  type AgentDefinitionCatalog,
  type SkillCatalog,
  type WorktreeInfo,
} from '@cosmew/workspace';
import type {BackgroundTasks} from './background-tasks';
import {createCommandRuntime} from './commands';
import {
  createScopedToolDispatcher,
  createWorkspaceLanguageServers,
  languageServerDiscoverable,
} from './dispatcher-factory';
import {ProviderGoalEvaluator} from './goal-evaluator';
import {ProviderHookPromptEvaluator, SubagentHookAgentEvaluator} from './hook-evaluators';
import type {FilePermissionSettings} from './permission-settings';
import {committedMessages} from './ephemeral-tasks';

export interface ConversationWiring {
  historyWorkspace?: string;
  tools?: ToolPort;
  workspaceRoot?: string;
  cacheKey?: () => string | undefined;
  forkedPromptPrefix?: () => ForkedPromptPrefix | undefined;
  projectContext?: ProjectContextPort;
  skills?: SkillsPort;
  memories?: {context: () => string};
  lessons?: () => import('@cosmew/contracts').LessonsPort | undefined;
  contextNotes?: () => string[];
  budget?: () => import('@cosmew/contracts').TurnBudget | undefined;
  analysisOnly?: () => boolean;
  hooks?: HookPort;
  sessionStartSource?: import('@cosmew/contracts').HookSessionStartSource;
  subagent?: {agentId: string; agentType: string};
  modeInstructions?: () => string | undefined;
  observeModelStream?: () => ((failure: AccountVerificationFailure) => void) | undefined;
  resolveCompactionModel?: () => CompactionModelTarget | undefined;
}

export function createHooksAndAutomationRuntime(deps: {
  directory: string;
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  permissionSettings: FilePermissionSettings;
  redactor: Redactor;
  conversations: SqliteConversations;
  goalStore: SqliteGoalStore;
  router: ModelRouter;
  outputArchive: SqliteToolOutputArchive;
  toolAudit: ToolAuditStore;
  grants: SessionGrants;
  sandboxProxy: SandboxProxy;
  webSearch: WebSearchClient;
  userMcp: NonNullable<ToolDispatcherOptions['mcp']>;
  activeHooksRef: {current: HookPort | undefined};
  activeConversations: Map<string, Conversation>;
  subagentConversationIds: Set<string>;
  subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
  subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
  languageServerManagers: Set<LspManager>;
  backgroundTasks: BackgroundTasks;
  activeGoalRuns: Map<string, Promise<GoalView>>;
  activeGoalRunners: Map<string, GoalRunner>;
  runningScheduledSessions: Set<string>;
  subagentShutdowns: Set<() => Promise<void>>;
  sessionHookShutdowns: Set<() => Promise<void>>;
  workspaceTree: () => WorkspaceRoot;
  skills: () => SkillCatalog;
  agentDefinitions: () => AgentDefinitionCatalog;
  discoveryReady: () => boolean;
  hasAgentCatalog: () => boolean;
  commands: () => CommandRuntime;
  commandRuntimesClosed: () => boolean;
  customCommandFactory?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
  languageServers: () => LspManager;
  lspServers: () => Parameters<typeof buildServerSpecs>[0];
  currentAgentsConfig: () => ReturnType<HostConfigStore['load']>['agents'];
  currentModelRouting?: () => ReturnType<HostConfigStore['load']>['modelRouting'];
  extraHooks: () => ReturnType<import('./plugin-manager').PluginManager['activeHooks']>;
  extraUntrustedHooksCount: () => number;
  extraInstalledHooksByEvent: () => ReturnType<import('./plugin-manager').PluginManager['installedHooksByEvent']>;
  extraHookDiagnostics: () => string[];
  sandboxConfigNow: () => SandboxConfig;
  formatterConfig: () => Omit<NonNullable<ToolDispatcherOptions['formatter']>, 'autoFormat'>;
  autoFormatPreference: () => boolean;
  untrackedEffect: () => void;
  toolsEnabled: () => boolean;
  getMode: () => 'chat' | 'plan' | 'review';
  getPermissionMode: () => PermissionMode;
  getPermissionRules: () => PermissionRuleSet | undefined;
  activeSession: () => {id: string; selection: Selection; messages: Message[]} | null;
  currentTurnId: () => string | undefined;
  isClientSending: () => boolean;
  pendingPermissionsCount: () => number;
  pendingQuestionsCount: () => number;
  sessionCostUSD: () => number;
  statusReasoningEffort: () => string | undefined;
  executeScheduledTurn: (
    job: import('@cosmew/contracts').ScheduledJobView,
    iteration: number,
    signal: AbortSignal,
  ) => Promise<{text?: string; costUSD?: number}>;
  executeGoalTurn: (
    prompt: string,
    context: {goal: GoalView; turn: number},
    signal: AbortSignal,
  ) => Promise<GoalTurnExecutionResult>;
  getFirstExecModelError: () => CosmewError | undefined;
  requestClientPermission: (
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
    attribution?: SubagentPromptAttribution,
  ) => Promise<import('@cosmew/contracts').PermissionResolutionScope>;
  resolveRootConversation: () => Conversation | undefined;
  resolveSubagentModel: (
    modelRef: string,
    defaultAccountId: string,
  ) => {selection: Selection; model: ModelInfo} | undefined;
  availableSubagentModels: (accountId: string) => string[];
  requireSessionSelection: (selection: Selection) => {account: Account; info: ModelInfo};
  modelPort: (account: Account, selection: Selection, info: ModelInfo) => ModelPort;
  projectContext: ProjectContextPort;
  skillPort: SkillsPort;
  withNestedInstructions: (result: ToolResult, signal?: AbortSignal) => Promise<ToolResult>;
  createConversationForSelection: (
    selection: Selection,
    existingSession?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
}) {
  const subagentScheduler = new SubagentScheduler(() => deps.currentAgentsConfig().maxThreads);

  const gitWorktrees = new GitWorktrees({
    workspaceRoot: deps.workspaceRoot,
    baseDirectory: join(dirname(deps.stateDirectory), `${basename(deps.stateDirectory)}-worktrees`),
  });
  const worktreeInfos = new Map<string, WorktreeInfo>();
  deps.subagentShutdowns.add(async () => {
    await subagentScheduler.shutdown();
    try {
      gitWorktrees.pruneOrphanWorktrees({activeAgentIds: new Set(worktreeInfos.keys())});
    } catch {
      /* best-effort orphan cleanup on shutdown */
    }
  });
  const worktreePort: SubagentWorktreePort = {
    acquire: agentId => {
      if (deps.sandboxConfigNow().readOnly || deps.getPermissionMode() === 'plan')
        return {
          ok: false,
          code: 'MODE_RESTRICTED',
          message: 'Plan mode does not allow creating worktrees. Nothing was executed.',
        };
      try {
        let info = worktreeInfos.get(agentId);
        if (!info || !gitWorktrees.exists(info)) info = gitWorktrees.open(agentId) ?? gitWorktrees.create(agentId);
        worktreeInfos.set(agentId, info);
        return {ok: true, worktree: {path: info.path, branch: info.branch, gitCommonDir: info.gitCommonDir}};
      } catch (error) {
        const reason = error instanceof WorktreeError ? error.reason : 'create-failed';
        return {
          ok: false,
          code: reason === 'create-failed' ? 'EXECUTION_FAILED' : 'UNSUPPORTED',
          message:
            reason === 'not-a-repository'
              ? 'isolation "worktree" needs a Git repository; this workspace is not one. Run the subagent without isolation.'
              : reason === 'git-unavailable'
                ? 'isolation "worktree" needs Git, which could not be started.'
                : reason === 'no-commit'
                  ? 'isolation "worktree" needs at least one commit in the repository.'
                  : 'The Git worktree could not be created.',
        };
      }
    },
    finish: agentId => {
      let info = worktreeInfos.get(agentId);
      if (!info) {
        try {
          info = gitWorktrees.open(agentId);
        } catch {
          return undefined;
        }
        if (!info) return undefined;
        worktreeInfos.set(agentId, info);
      }
      const outcome = gitWorktrees.finish(info);
      if (outcome.removed) worktreeInfos.delete(agentId);
      return {
        changed: outcome.changed,
        worktree: {path: info.path, branch: info.branch, gitCommonDir: info.gitCommonDir},
      };
    },
  };

  const hookPromptEvaluator = new ProviderHookPromptEvaluator({
    redact: text => terminalText(deps.redactor.text(text)),
    resolveModel: requestedModel => {
      const session = deps.activeSession();
      const rootConv = deps.resolveRootConversation();
      const baseSelection =
        session?.selection ??
        (rootConv ? deps.conversations.get(rootConv.id)?.selection : undefined) ??
        deps.router.resolve(deps.workspaceRoot);
      const resolvedOverride = requestedModel
        ? deps.resolveSubagentModel(requestedModel, baseSelection.accountId)
        : undefined;
      const targetSelection = resolvedOverride?.selection ?? baseSelection;
      const {account, info} = deps.requireSessionSelection(targetSelection);
      const usageSessionId = session?.id ?? rootConv?.id;
      return {
        model: deps.modelPort(account, targetSelection, info),
        modelId: targetSelection.modelId,
        recordUsage: usage => {
          if (!usageSessionId) return;
          deps.conversations.addUsage(
            usageSessionId,
            attributeUsage(usage, {
              sessionId: usageSessionId,
              accountId: account.id,
              providerId: account.providerId,
              modelId: info.id,
            }),
          );
        },
      };
    },
  });

  let hookAgentSubagents: SubagentManager | undefined;
  const hookAgentEvaluator = new SubagentHookAgentEvaluator({
    fallbackPromptEvaluator: hookPromptEvaluator,
    redact: text => terminalText(deps.redactor.text(text)),
    runExplore: async (agentPrompt, requestedModel, agentSignal) => {
      if (!hookAgentSubagents) throw new CosmewError('RUNTIME_UNAVAILABLE');
      const outcome = await hookAgentSubagents.run(
        crypto.randomUUID(),
        {
          agent_type: 'explore',
          description: 'Evaluate read-only hook policy',
          prompt: agentPrompt,
          ...(requestedModel ? {model: requestedModel} : {}),
        },
        agentSignal,
      );
      if (outcome.status !== 'ok') {
        const error = new CosmewError('EXECUTION_FAILED' as never);
        error.message = outcome.content || 'Read-only hook evaluation subagent failed.';
        throw error;
      }
      return outcome.content;
    },
  });

  const hookExecutor = new HookExecutor({
    workspace: deps.canonicalWorkspace,
    stateDirectory: deps.directory,
    getSettings: () => deps.permissionSettings.snapshot(),
    getPermissionMode: () => (['plan', 'review'].includes(deps.getMode()) ? 'plan' : deps.getPermissionMode()),
    redact: text => terminalText(deps.redactor.text(text)),
    commands: () => (deps.commandRuntimesClosed() ? undefined : deps.commands()),
    getSandboxConfig: deps.sandboxConfigNow,
    beforeCommand: deps.untrackedEffect,
    extraHooks: deps.extraHooks,
    extraUntrustedHooksCount: deps.extraUntrustedHooksCount,
    extraInstalledHooksByEvent: deps.extraInstalledHooksByEvent,
    extraDiagnostics: deps.extraHookDiagnostics,
    isMcpToolDenied: qualified =>
      permissionRuleDecision(deps.getPermissionRules(), {tool: 'Tool', target: qualified}) === 'deny',
    promptEvaluator: hookPromptEvaluator,
    agentEvaluator: hookAgentEvaluator,
    mcp: {
      callTool: async (server, tool, input, signal) => {
        if (!deps.toolsEnabled()) {
          const err = new CosmewError('POLICY');
          err.message = 'Workspace tools are disabled.';
          throw err;
        }
        const qualified = `mcp__${server}__${tool}`;
        if (permissionRuleDecision(deps.getPermissionRules(), {tool: 'Tool', target: qualified}) === 'deny') {
          const err = new CosmewError('POLICY');
          err.message = 'MCP hook tool is denied by permission rules.';
          throw err;
        }
        const raw = await deps.userMcp.call(qualified, input, signal);
        if (typeof raw === 'string') return {text: raw};
        return {
          text: raw.text,
          ...(raw.isError ? {isError: true} : {}),
        };
      },
    },
  });

  const activeHooks: HookPort = {
    snapshot: () => hookExecutor.snapshot(),
    run: (input, signal) =>
      deps.toolsEnabled() ? hookExecutor.run(input, signal) : Promise.resolve({action: 'continue', events: []}),
    shutdown: () => hookExecutor.shutdown(),
  };
  deps.activeHooksRef.current = activeHooks;

  deps.sessionHookShutdowns.add(async () => {
    const rootConvs = [...deps.activeConversations.values()].filter(conv => !deps.subagentConversationIds.has(conv.id));
    if (deps.toolsEnabled() && rootConvs.length > 0) {
      await Promise.allSettled(rootConvs.map(conv => conv.endSession('exit')));
    }
    await hookExecutor.shutdown();
  });

  /**
   * Apply user-level `[model_routing].small_model` (ADR 0188) strictly to read-only built-in roles
   * (`explore` and `plan`) when no explicit `[agents.<role>].model` is set and the target resolves
   * to a tool-capable model. Mutating roles (`worker`, `general`) are never forced onto `small_model`,
   * and unresolvable `small_model` values fall back silently to `[agents].default_model` / parent.
   */
  const effectiveAgentsConfig = (getParentSelection: () => Selection) => {
    const base = deps.currentAgentsConfig();
    const smallModel = deps.currentModelRouting?.().smallModel?.trim();
    if (!smallModel) return base;
    let parentAccountId = '';
    try {
      parentAccountId = getParentSelection().accountId;
    } catch {
      parentAccountId = '';
    }
    const resolved = deps.resolveSubagentModel(smallModel, parentAccountId);
    if (!resolved || resolved.model.capabilities.tools === 'unsupported') return base;

    const roles = {...base.roles};
    let changed = false;
    const hasExplicitExplore = Boolean(base.roles.explore?.model?.trim() || base.roles.explorer?.model?.trim());
    if (!hasExplicitExplore) {
      roles.explore = {...(base.roles.explore ?? base.roles.explorer), model: smallModel};
      changed = true;
    }
    const hasExplicitPlan = Boolean(base.roles.plan?.model?.trim());
    if (!hasExplicitPlan) {
      roles.plan = {...base.roles.plan, model: smallModel};
      changed = true;
    }
    return changed ? {...base, roles} : base;
  };

  const createSubagentManager = (options: {
    depth: number;
    getParentConversation: () => Conversation | undefined;
    getParentSessionId: () => string;
    getParentSelection: () => Selection;
    getParentReasoningEffort: () => string | undefined;
    getParentAnalysisOnly: () => boolean;
    hooks?: HookPort;
  }): SubagentManager =>
    new SubagentManager({
      depth: options.depth,
      scheduler: subagentScheduler,
      hooks: options.hooks,
      getConfig: () => effectiveAgentsConfig(options.getParentSelection),
      getParentState: () => {
        const conv = options.getParentConversation();
        return {
          sessionId: conv?.id ?? options.getParentSessionId(),
          turnId: conv?.activeTurnId() ?? deps.currentTurnId(),
          selection: options.getParentSelection(),
          reasoningEffort: options.getParentReasoningEffort(),
          analysisOnly: options.getParentAnalysisOnly(),
          messages: conv ? conv.forkableHistory() : (deps.activeSession()?.messages ?? []),
          get promptPrefix() {
            return conv?.promptPrefix();
          },
          limits: conv?.turnLimits(),
        };
      },
      lookupModel: deps.resolveSubagentModel,
      availableModelIds: deps.availableSubagentModels,
      worktrees: worktreePort,
      worktreeHandoff: agentId => {
        const info = worktreeInfos.get(agentId);
        return info ? gitWorktrees.handoff(info) : 'Worktree review is unavailable. Keep it for manual integration.';
      },
      store: deps.conversations,
      addParentUsage: usage => {
        const conv = options.getParentConversation();
        if (conv) conv.addSubagentUsage(usage);
        else {
          const sid = options.getParentSessionId();
          if (sid) deps.conversations.addUsage(sid, usage);
        }
      },
      customAgents: {
        report: () => {
          if (!deps.toolsEnabled() || (!deps.discoveryReady() && !deps.hasAgentCatalog()))
            return {definitions: [], errors: [], warnings: []};
          try {
            return deps.agentDefinitions().report();
          } catch {
            return {definitions: [], errors: [{code: 'AGENT_DISCOVERY_FAILED'}], warnings: []};
          }
        },
        load: name => (deps.toolsEnabled() ? deps.agentDefinitions().load(name) : undefined),
      },
      steerChild: (agentId, message) =>
        deps.activeConversations.get(agentId)?.steer(message, undefined, {preempt: false}) ?? {
          accepted: false,
          reason: 'no_active_turn',
        },
      deliverToParent: (parentId, text) => {
        const outcome = deps.activeConversations.get(parentId)?.steer(text, undefined, {preempt: false});
        if (outcome?.accepted) return 'steered';
        deps.conversations.enqueueNextTurn(parentId, text);
        return 'queued';
      },
      onNotice: notice => {
        for (const listener of [...deps.subagentNoticeListeners]) listener(notice);
      },
      onBackgroundEvent: event => {
        const owner = deps.conversations.getSubagentSession(event.agentId)?.parentConversationId;
        if (!owner) return;
        for (const listener of [...deps.subagentEventListeners]) {
          try {
            listener({parentSessionId: owner, event});
          } catch {
            /* observers cannot break child execution */
          }
        }
      },
      redact: text => terminalText(deps.redactor.text(text)),
      runChildTurn: async function* (runContext: ChildRunContext, childSignal: AbortSignal) {
        const forkedPromptPrefix = runContext.resume ? undefined : runContext.forkedPromptPrefix;
        // Subagents inherit ONLY read grants from the parent session (Wave 2 S5a).
        const childGrants = deps.grants.createChild();
        let childConv: Conversation | undefined;
        let activeSelection = runContext.selection;
        let activeReasoningEffort = runContext.reasoningEffort;
        const parentIsAnalysisOnly = () => ['plan', 'review'].includes(deps.getMode());
        const childHooks: HookPort | undefined = runContext.profile.readOnly ? undefined : activeHooks;
        const nestedSubagents = createSubagentManager({
          depth: runContext.depth,
          getParentConversation: () => childConv,
          getParentSessionId: () => runContext.agentId,
          getParentSelection: () => activeSelection,
          getParentReasoningEffort: () => activeReasoningEffort,
          getParentAnalysisOnly: () => runContext.profile.readOnly || parentIsAnalysisOnly(),
          hooks: childHooks,
        });
        const worktree = runContext.worktree;
        const childWorkspace = worktree ? new WorkspaceRoot(worktree.path) : deps.workspaceTree();
        const childCommands = worktree
          ? deps.customCommandFactory
            ? deps.customCommandFactory(childWorkspace.root, deps.stateDirectory)
            : createCommandRuntime(childWorkspace.root, deps.stateDirectory, process.env, {
                skillDirectories: [...deps.skills().scriptDirectories(), worktree.gitCommonDir],
                readOnlySkillDirectories: [...deps.skills().userDirectories(), worktree.gitCommonDir],
              })
          : deps.commands();
        const stopChildTaskEvents = worktree
          ? childCommands.observeBackgroundTasks?.(event => deps.backgroundTasks.accept(event, childCommands))
          : undefined;
        const parentSkills = deps.skills();
        const childSkills: SkillCatalog = new Proxy(parentSkills, {
          get(target, prop, receiver) {
            if (prop === 'instructions') return () => '';
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const childToolPolicy = () => ({
          depth: runContext.depth,
          maxDepth: runContext.maxDepth,
          parentAnalysisOnly: parentIsAnalysisOnly() || (!!forkedPromptPrefix && runContext.profile.readOnly),
        });
        const childToolAllowed = (tool: string) =>
          !(forkedPromptPrefix && tool === 'skill') &&
          isToolAllowedForProfile(tool, runContext.profile, childToolPolicy());
        let childCodeIntel: LspManager | undefined;
        const childLanguageServers = () =>
          worktree
            ? (childCodeIntel ??= createWorkspaceLanguageServers({
                workspace: childWorkspace,
                stateDirectory: deps.stateDirectory,
                lspServers: deps.lspServers(),
                permissionRules: deps.getPermissionRules,
                runtimeProvider: () => childCommands,
                commandRuntimesClosed: deps.commandRuntimesClosed,
                trackManager: manager => deps.languageServerManagers.add(manager),
              }))
            : deps.languageServers();

        const childDispatcher = createScopedToolDispatcher({
          workspace: childWorkspace,
          stateDirectory: deps.stateDirectory,
          outputArchive: {
            store: deps.outputArchive,
            scope: () => ({
              workspace: childWorkspace.root,
              session: runContext.agentId,
              ...(!worktree && runContext.forkContext ? {inheritedSessions: [runContext.parentConversationId]} : {}),
            }),
          },
          skills: childSkills,
          memories: undefined,
          grants: childGrants,
          analysisOnly: () => runContext.profile.id === 'plan' || parentIsAnalysisOnly(),
          permissionRules: deps.getPermissionRules,
          commands: childCommands,
          formatter: {
            ...deps.formatterConfig(),
            autoFormat: () => childToolAllowed('exec_command') && deps.autoFormatPreference(),
          },
          sandbox: () => effectiveSubagentSandbox(deps.sandboxConfigNow(), runContext.profile),
          proxy: {ensure: () => deps.sandboxProxy.start(), ensureUnix: () => deps.sandboxProxy.startUnix()},
          sessionId: () => runContext.agentId,
          turnId: () => childConv?.activeTurnId() ?? runContext.parentTurnId ?? deps.currentTurnId(),
          codeIntel: childLanguageServers(),
          codeIntelDiscoverable: languageServerDiscoverable(
            () => childCommands,
            childLanguageServers,
            deps.commandRuntimesClosed,
          ),
          web: {
            search: (query, count, signal) => deps.webSearch.search(query, count, signal),
            searchEndpoint: deps.webSearch.endpoint,
          },
          mcp: deps.userMcp,
          agentState: {
            updatePlan: plan => {
              deps.conversations.savePlan(runContext.agentId, plan);
            },
            canAskUser: () => false,
          },
          subagents: nestedSubagents,
          hooks: childHooks,
          redactor: deps.redactor,
          checkpoints: {
            capture: deps.untrackedEffect,
            restore: () => {
              throw new CosmewError('POLICY');
            },
            untrackedEffect: deps.untrackedEffect,
          },
          auditStore: deps.toolAudit,
          approve: (request, signal) =>
            deps.requestClientPermission(request, signal, undefined, runContext.attribution),
        });

        const childToolPort: ToolPort = {
          descriptors: () => {
            if (!deps.toolsEnabled()) return [];
            return filterSubagentTools(childDispatcher.descriptors(), runContext.profile, childToolPolicy());
          },
          hiddenToolNames: () => (deps.toolsEnabled() ? childDispatcher.hiddenToolNames() : []),
          outputArchiveAvailable: outputId => deps.toolsEnabled() && childDispatcher.outputArchiveAvailable(outputId),
          invoke: async (call, signal, onOutput, onEvent): Promise<ToolResult> => {
            if (!deps.toolsEnabled()) {
              return {
                callId: call.id,
                name: call.name,
                status: 'denied',
                code: 'TOOLS_DISABLED',
                content: 'Workspace tools are not enabled for this session.',
              };
            }
            if (call.name === 'agent' && runContext.depth >= runContext.maxDepth) {
              return {
                callId: call.id,
                name: call.name,
                status: 'error',
                code: 'AGENT_DEPTH_LIMIT',
                content: 'Agent depth limit reached. Solve the task yourself.',
              };
            }
            if (!childToolAllowed(call.name)) {
              return {
                callId: call.id,
                name: call.name,
                status: 'denied',
                code: 'DENIED',
                content: `Tool "${call.name}" is not permitted for subagent type "${runContext.profile.id}".`,
              };
            }
            const result = await childDispatcher.invoke(call, signal, onOutput, onEvent);
            return call.name === 'read' ? deps.withNestedInstructions(result, signal) : result;
          },
        };

        const childSkillPort: SkillsPort = {
          instructions: () => '',
          loadPrompt: (prompt, signal) => deps.skillPort.loadPrompt(prompt, signal),
        };
        const storedChild = runContext.resume ? deps.conversations.get(runContext.agentId) : undefined;
        if (storedChild && deps.toolsEnabled()) {
          const childMessages = committedMessages(storedChild);
          if (childMessages.length) childDispatcher.hydrateSessionMessages(childMessages);
        }
        const initialChildMessages = storedChild ? committedMessages(storedChild) : runContext.initialMessages;
        const conversationWiring: ConversationWiring = {
          tools: childToolPort,
          skills: childSkillPort,
          memories: undefined,
          hooks: childHooks,
          subagent: {agentId: runContext.agentId, agentType: runContext.profile.id},
          contextNotes: () => runContext.contextNotes,
          workspaceRoot: childWorkspace.root,
          projectContext: deps.projectContext,
          budget: () => runContext.limits.budget,
          analysisOnly: () => runContext.profile.id === 'plan' || parentIsAnalysisOnly(),
          ...(forkedPromptPrefix
            ? {
                cacheKey: () => forkedPromptPrefix.cacheKey,
                forkedPromptPrefix: () => forkedPromptPrefix,
                modeInstructions: () => forkedPromptPrefix.additionalInstructions,
              }
            : {modeInstructions: () => runContext.profile.developerInstructions}),
        };

        const smallModelFallbackErrors = new Set(['AUTH', 'NOT_FOUND', 'PROVIDER_BILLING']);
        const resolveSmallModelFallback = (): {selection: Selection; reasoningEffort?: string} | undefined => {
          if (runContext.resume || runContext.explicitModel) return undefined;
          if (runContext.profile.id !== 'explore' && runContext.profile.id !== 'plan') return undefined;
          const baseAgentsCfg = deps.currentAgentsConfig();
          const hasExplicitRoleModel =
            runContext.profile.id === 'explore'
              ? Boolean(baseAgentsCfg.roles.explore?.model?.trim() || baseAgentsCfg.roles.explorer?.model?.trim())
              : Boolean(baseAgentsCfg.roles.plan?.model?.trim());
          if (hasExplicitRoleModel) return undefined;
          const smallModelRef = deps.currentModelRouting?.().smallModel?.trim();
          if (!smallModelRef) return undefined;
          let parentSelection: Selection;
          try {
            parentSelection = options.getParentSelection();
          } catch {
            return undefined;
          }
          const resolvedSmall = deps.resolveSubagentModel(smallModelRef, parentSelection.accountId);
          if (!resolvedSmall) return undefined;
          if (
            runContext.selection.accountId !== resolvedSmall.selection.accountId ||
            runContext.selection.modelId !== resolvedSmall.selection.modelId
          ) {
            return undefined;
          }
          if (
            parentSelection.accountId === runContext.selection.accountId &&
            parentSelection.modelId === runContext.selection.modelId
          ) {
            return undefined;
          }
          let fallbackEffort = runContext.reasoningEffort;
          try {
            const {info} = deps.requireSessionSelection(parentSelection);
            const supported = info.reasoningEfforts ?? info.reasoningOptions?.efforts ?? [];
            if (!supported.length) {
              fallbackEffort = undefined;
            } else if (!fallbackEffort || !supported.includes(fallbackEffort)) {
              const parentEffort = options.getParentReasoningEffort();
              fallbackEffort =
                parentEffort && supported.includes(parentEffort)
                  ? parentEffort
                  : info.defaultReasoningEffort && supported.includes(info.defaultReasoningEffort)
                    ? info.defaultReasoningEffort
                    : undefined;
            }
          } catch {
            /* let createConversationForSelection surface parent selection errors if any */
          }
          return {selection: parentSelection, reasoningEffort: fallbackEffort};
        };

        let hasProgress = false;
        const executeAttempt = async function* (targetSelection: Selection, targetEffort: string | undefined) {
          activeSelection = targetSelection;
          activeReasoningEffort = targetEffort;
          const conv = deps.createConversationForSelection(
            targetSelection,
            {id: runContext.agentId, messages: initialChildMessages},
            conversationWiring,
          );
          childConv = conv;
          deps.activeConversations.set(conv.id, conv);
          deps.subagentConversationIds.add(conv.id);
          try {
            for await (const event of conv.send(
              runContext.prompt,
              childSignal,
              runContext.limits.maxOutputTokens,
              runContext.limits.maxEstimatedCostUSD,
              targetEffort,
            )) {
              if (
                event.type === 'textDelta' ||
                event.type === 'toolCallComplete' ||
                event.type === 'toolResult' ||
                event.type === 'completed' ||
                (event.type === 'usage' && ((event.usage.inputTokens ?? 0) > 0 || (event.usage.outputTokens ?? 0) > 0))
              ) {
                hasProgress = true;
              }
              yield event;
            }
          } finally {
            deps.activeConversations.delete(conv.id);
            deps.subagentConversationIds.delete(conv.id);
            if (childConv === conv) childConv = undefined;
          }
        };

        try {
          try {
            yield* executeAttempt(runContext.selection, runContext.reasoningEffort);
          } catch (error) {
            const canFallback =
              !hasProgress &&
              !childSignal.aborted &&
              error instanceof CosmewError &&
              smallModelFallbackErrors.has(error.code);
            const fallback = canFallback ? resolveSmallModelFallback() : undefined;
            if (!fallback) throw error;
            try {
              deps.conversations.updateSelection(runContext.agentId, fallback.selection);
            } catch {
              /* best effort: proceed with parent model fallback */
            }
            yield* executeAttempt(fallback.selection, fallback.reasoningEffort);
          }
        } finally {
          if (childCodeIntel) {
            deps.languageServerManagers.delete(childCodeIntel);
            await childCodeIntel.shutdown().catch(() => undefined);
          }
          if (worktree) await Promise.resolve(childCommands.shutdown?.()).catch(() => undefined);
          stopChildTaskEvents?.();
        }
      },
    });

  hookAgentSubagents = createSubagentManager({
    depth: 0,
    getParentConversation: deps.resolveRootConversation,
    getParentSessionId: () => deps.activeSession()?.id ?? deps.resolveRootConversation()?.id ?? '',
    getParentSelection: () =>
      deps.activeSession()?.selection ??
      (deps.resolveRootConversation()
        ? deps.conversations.get(deps.resolveRootConversation()!.id)?.selection
        : undefined) ??
      deps.router.resolve(deps.workspaceRoot),
    getParentReasoningEffort: () => 'low',
    getParentAnalysisOnly: () => true,
    hooks: undefined,
  });

  const rootSubagents = createSubagentManager({
    depth: 0,
    getParentConversation: deps.resolveRootConversation,
    getParentSessionId: () => deps.activeSession()?.id ?? deps.resolveRootConversation()?.id ?? '',
    getParentSelection: () =>
      deps.activeSession()?.selection ??
      (deps.resolveRootConversation()
        ? deps.conversations.get(deps.resolveRootConversation()!.id)?.selection
        : undefined) ??
      deps.router.resolve(deps.workspaceRoot),
    getParentReasoningEffort: deps.statusReasoningEffort,
    getParentAnalysisOnly: () => ['plan', 'review'].includes(deps.getMode()),
    hooks: activeHooks,
  });

  const batchRunner = new BatchRunner({
    subagents: rootSubagents,
    maxThreads: () => subagentScheduler.maxThreads(),
    isAnalysisOnly: () => ['plan', 'review'].includes(deps.getMode()),
    redact: text => terminalText(deps.redactor.text(text)),
  });

  const sessionBusy = (sessionId: string) =>
    Boolean(
      deps.isClientSending() ||
      deps.pendingPermissionsCount() ||
      deps.pendingQuestionsCount() ||
      deps.activeConversations.get(sessionId)?.activeTurnId(),
    );

  const sessionScheduler = new SessionScheduler({
    isBusy: sessionId =>
      sessionBusy(sessionId) ||
      deps.runningScheduledSessions.has(sessionId) ||
      goalRunner.isRunning(sessionId) ||
      deps.activeGoalRunners.has(sessionId),
    execute: async (job, iteration, signal) => {
      deps.runningScheduledSessions.add(job.sessionId);
      try {
        return await deps.executeScheduledTurn(job, iteration, signal);
      } finally {
        deps.runningScheduledSessions.delete(job.sessionId);
      }
    },
    getSessionCostUSD: deps.sessionCostUSD,
  });
  deps.subagentShutdowns.add(() => {
    sessionScheduler.shutdown();
    return Promise.resolve();
  });

  const goalBusy = (sessionId: string) =>
    sessionBusy(sessionId) ||
    deps.runningScheduledSessions.has(sessionId) ||
    sessionScheduler.list(sessionId).some(job => job.status === 'running');

  const goalRunner = new GoalRunner({
    store: deps.goalStore,
    isBusy: goalBusy,
    executeTurn: async (sessionId, prompt, context, signal) => {
      if (deps.activeSession()?.id !== sessionId) throw new CosmewError('POLICY');
      const result = await deps.executeGoalTurn(prompt, context, signal);
      const firstError = deps.getFirstExecModelError();
      if (firstError) throw firstError;
      return result;
    },
    evaluator: new ProviderGoalEvaluator({
      redact: text => deps.redactor.text(text),
      resolveModel: () => {
        const session = deps.activeSession();
        if (!session) throw new CosmewError('AUTH');
        const {id, selection} = session;
        const {account, info} = deps.requireSessionSelection(selection);
        return {
          model: deps.modelPort(account, selection, info),
          modelId: selection.modelId,
          recordUsage: usage =>
            deps.conversations.addUsage(
              id,
              attributeUsage(usage, {
                sessionId: id,
                accountId: account.id,
                providerId: account.providerId,
                modelId: info.id,
              }),
            ),
        };
      },
    }),
    getSessionCostUSD: sessionId => {
      const session = deps.conversations.get(sessionId);
      return (
        knownCostUSD(session?.additionalUsage) +
        (session?.turns ?? []).reduce((sum, turn) => sum + knownCostUSD(turn.usage), 0)
      );
    },
  });

  const runnerFor = (sessionId: string) => deps.activeGoalRunners.get(sessionId) ?? goalRunner;
  const launchGoal = (sessionId: string, run: () => Promise<GoalView>): GoalView => {
    const {promise, resolve, reject} = Promise.withResolvers<GoalView>();
    deps.activeGoalRuns.set(sessionId, promise);
    deps.activeGoalRunners.set(sessionId, goalRunner);
    void promise.catch(() => {});
    void run()
      .finally(() => {
        deps.activeGoalRuns.delete(sessionId);
        deps.activeGoalRunners.delete(sessionId);
        sessionScheduler.notifyIdle(sessionId);
      })
      .then(resolve, reject);
    if (!goalRunner.isRunning(sessionId)) throw new CosmewError('STORAGE');
    const view = goalRunner.get(sessionId);
    if (!view) throw new CosmewError('STORAGE');
    return view;
  };
  const assertGoalIdle = (sessionId: string) => {
    if (deps.activeGoalRunners.has(sessionId) || goalBusy(sessionId)) throw new CosmewError('POLICY');
  };
  deps.subagentShutdowns.add(async () => {
    goalRunner.close();
    await Promise.allSettled(
      [...deps.activeGoalRuns].filter(([id]) => deps.activeGoalRunners.get(id) === goalRunner).map(([, run]) => run),
    );
  });

  return {
    hookExecutor,
    activeHooks,
    rootSubagents,
    batchRunner,
    sessionScheduler,
    goalRunner,
    runnerFor,
    launchGoal,
    assertGoalIdle,
  };
}
