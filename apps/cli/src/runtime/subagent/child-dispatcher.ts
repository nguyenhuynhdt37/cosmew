import {CosmewError, type HookPort, type Selection} from '@cosmew/contracts';
import {
  effectiveSubagentSandbox,
  isToolAllowedForProfile,
  type ChildRunContext,
  type SubagentManager,
} from '@cosmew/agents';
import type {LspManager} from '@cosmew/code-intel';
import type {Conversation} from '@cosmew/core';
import type {CommandRuntime, ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot, type SkillCatalog} from '@cosmew/workspace';
import {
  createScopedToolDispatcher,
  createWorkspaceLanguageServers,
  languageServerDiscoverable,
} from '../../bootstrap/dispatcher-factory';
import {createCommandRuntime} from '../../permissions/commands';
import {committedMessages} from '../ephemeral/committed-messages';
import {buildChildConversationWiring, createChildToolPort} from './child-wiring';
import type {ConversationWiring, HooksAndAutomationDeps, SubagentManagerFactoryOptions} from './types';

export interface ChildTurnMutableState {
  childConv?: Conversation;
  activeSelection: Selection;
  activeReasoningEffort?: string;
}

export interface ChildExecutionEnvironment {
  conversationWiring: ConversationWiring;
  initialChildMessages: ChildRunContext['initialMessages'];
  cleanup: () => Promise<void>;
}

interface ChildDispatcherBuildInput {
  deps: HooksAndAutomationDeps;
  runContext: ChildRunContext;
  state: ChildTurnMutableState;
  childWorkspace: WorkspaceRoot;
  childCommands: CommandRuntime;
  childLanguageServers: () => LspManager;
  childToolAllowed: (tool: string) => boolean;
  nestedSubagents: SubagentManager;
  childHooks: HookPort | undefined;
  parentIsAnalysisOnly: () => boolean;
}

function createChildSkillsProxy(parentSkills: SkillCatalog): SkillCatalog {
  return new Proxy(parentSkills, {
    get(target, prop, receiver) {
      if (prop === 'instructions') return () => '';
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function createChildCommandsRuntime(
  deps: HooksAndAutomationDeps,
  runContext: ChildRunContext,
  childWorkspace: WorkspaceRoot,
) {
  const worktree = runContext.worktree;
  if (!worktree) return {childCommands: deps.commands(), stopChildTaskEvents: undefined};
  const childCommands = deps.customCommandFactory
    ? deps.customCommandFactory(childWorkspace.root, deps.stateDirectory)
    : createCommandRuntime(childWorkspace.root, deps.stateDirectory, process.env, {
        skillDirectories: [...deps.skills().scriptDirectories(), worktree.gitCommonDir],
        readOnlySkillDirectories: [...deps.skills().userDirectories(), worktree.gitCommonDir],
      });
  const stopChildTaskEvents = childCommands.observeBackgroundTasks?.(event =>
    deps.backgroundTasks.accept(event, childCommands),
  );
  return {childCommands, stopChildTaskEvents};
}

function createChildLanguageServerHandle(
  deps: HooksAndAutomationDeps,
  runContext: ChildRunContext,
  childWorkspace: WorkspaceRoot,
  childCommands: CommandRuntime,
) {
  let childCodeIntel: LspManager | undefined;
  const getLanguageServers = () =>
    runContext.worktree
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
  const shutdownLanguageServers = async () => {
    if (!childCodeIntel) return;
    deps.languageServerManagers.delete(childCodeIntel);
    await childCodeIntel.shutdown().catch(() => undefined);
  };
  return {getLanguageServers, shutdownLanguageServers};
}

function buildChildDispatcher(input: ChildDispatcherBuildInput): ToolDispatcher {
  const {deps, runContext, state, childWorkspace, childCommands, childLanguageServers} = input;
  const {childToolAllowed, nestedSubagents, childHooks, parentIsAnalysisOnly} = input;
  return createScopedToolDispatcher({
    workspace: childWorkspace,
    stateDirectory: deps.stateDirectory,
    outputArchive: {
      store: deps.outputArchive,
      scope: () => ({
        workspace: childWorkspace.root,
        session: runContext.agentId,
        ...(!runContext.worktree && runContext.forkContext
          ? {inheritedSessions: [runContext.parentConversationId]}
          : {}),
      }),
    },
    skills: createChildSkillsProxy(deps.skills()),
    memories: undefined,
    // Subagent CHỈ kế thừa các grant đọc từ session cha (Wave 2 S5a).
    grants: deps.grants.createChild(),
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
    turnId: () => state.childConv?.activeTurnId() ?? runContext.parentTurnId ?? deps.currentTurnId(),
    codeIntel: childLanguageServers(),
    codeIntelDiscoverable: languageServerDiscoverable(
      () => childCommands,
      childLanguageServers,
      deps.commandRuntimesClosed,
    ),
    web: {
      search: (query, count, signal) => deps.webSearch.search(query, count, signal),
      searchEndpoint: () => deps.webSearch.endpoint,
    },
    mcp: deps.userMcp,
    agentState: {
      updatePlan: plan => deps.conversations.savePlan(runContext.agentId, plan),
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
    approve: (request, signal, onPromptUnavailable, onDenialReason) =>
      deps.requestClientPermission(request, signal, onPromptUnavailable, runContext.attribution, onDenialReason),
  });
}

export function prepareChildExecutionEnvironment(params: {
  deps: HooksAndAutomationDeps;
  activeHooks: HookPort;
  createSubagentManager: (options: SubagentManagerFactoryOptions) => SubagentManager;
  runContext: ChildRunContext;
  state: ChildTurnMutableState;
}): ChildExecutionEnvironment {
  const {deps, activeHooks, createSubagentManager, runContext, state} = params;
  const forkedPromptPrefix = runContext.resume ? undefined : runContext.forkedPromptPrefix;
  const parentIsAnalysisOnly = () => ['plan', 'review'].includes(deps.getMode());
  const childHooks: HookPort | undefined = runContext.profile.readOnly ? undefined : activeHooks;
  const nestedSubagents = createSubagentManager({
    depth: runContext.depth,
    getParentConversation: () => state.childConv,
    getParentSessionId: () => runContext.agentId,
    getParentSelection: () => state.activeSelection,
    getParentReasoningEffort: () => state.activeReasoningEffort,
    getParentAnalysisOnly: () => runContext.profile.readOnly || parentIsAnalysisOnly(),
    hooks: childHooks,
  });

  const childWorkspace = runContext.worktree ? new WorkspaceRoot(runContext.worktree.path) : deps.workspaceTree();
  const {childCommands, stopChildTaskEvents} = createChildCommandsRuntime(deps, runContext, childWorkspace);
  const {getLanguageServers, shutdownLanguageServers} = createChildLanguageServerHandle(
    deps,
    runContext,
    childWorkspace,
    childCommands,
  );
  const childToolPolicy = () => ({
    depth: runContext.depth,
    maxDepth: runContext.maxDepth,
    parentAnalysisOnly: parentIsAnalysisOnly() || (Boolean(forkedPromptPrefix) && runContext.profile.readOnly),
  });
  const childToolAllowed = (tool: string) =>
    !(forkedPromptPrefix && tool === 'skill') && isToolAllowedForProfile(tool, runContext.profile, childToolPolicy());

  const childDispatcher = buildChildDispatcher({
    deps,
    runContext,
    state,
    childWorkspace,
    childCommands,
    childLanguageServers: getLanguageServers,
    childToolAllowed,
    nestedSubagents,
    childHooks,
    parentIsAnalysisOnly,
  });
  const childToolPort = createChildToolPort({deps, runContext, childDispatcher, childToolPolicy, childToolAllowed});

  const storedChild = runContext.resume ? deps.conversations.get(runContext.agentId) : undefined;
  if (storedChild && deps.toolsEnabled()) {
    const childMessages = committedMessages(storedChild);
    if (childMessages.length) childDispatcher.hydrateSessionMessages(childMessages);
  }
  const initialChildMessages = storedChild ? committedMessages(storedChild) : runContext.initialMessages;
  const conversationWiring = buildChildConversationWiring({
    deps,
    runContext,
    childWorkspace,
    childToolPort,
    childHooks,
    parentIsAnalysisOnly,
  });

  return {
    conversationWiring,
    initialChildMessages,
    cleanup: async () => {
      await shutdownLanguageServers();
      if (runContext.worktree) await Promise.resolve(childCommands.shutdown?.()).catch(() => undefined);
      stopChildTaskEvents?.();
    },
  };
}
