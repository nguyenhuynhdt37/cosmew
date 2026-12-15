import {
  CosmewError,
  type HookPort,
  type Selection,
  type SkillsPort,
  type ToolPort,
  type ToolResult,
} from '@cosmew/contracts';
import {
  effectiveSubagentSandbox,
  filterSubagentTools,
  isToolAllowedForProfile,
  type ChildRunContext,
  type SubagentManager,
} from '@cosmew/agents';
import type {LspManager} from '@cosmew/code-intel';
import type {Conversation} from '@cosmew/core';
import {WorkspaceRoot, type SkillCatalog} from '@cosmew/workspace';
import {
  createScopedToolDispatcher,
  createWorkspaceLanguageServers,
  languageServerDiscoverable,
} from '../../bootstrap/dispatcher-factory';
import {createCommandRuntime} from '../../permissions/commands';
import {committedMessages} from '../ephemeral-tasks';
import type {ConversationWiring, HooksAndAutomationDeps, SubagentManagerFactoryOptions} from './types';

const SMALL_MODEL_FALLBACK_ERRORS = new Set(['AUTH', 'NOT_FOUND', 'PROVIDER_BILLING']);

export function createChildTurnRunner(params: {
  deps: HooksAndAutomationDeps;
  options: SubagentManagerFactoryOptions;
  activeHooks: HookPort;
  createSubagentManager: (options: SubagentManagerFactoryOptions) => SubagentManager;
}) {
  const {deps, options, activeHooks, createSubagentManager} = params;

  return async function* (runContext: ChildRunContext, childSignal: AbortSignal) {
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
      !(forkedPromptPrefix && tool === 'skill') && isToolAllowedForProfile(tool, runContext.profile, childToolPolicy());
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
      approve: (request, signal) => deps.requestClientPermission(request, signal, undefined, runContext.attribution),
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
          SMALL_MODEL_FALLBACK_ERRORS.has(error.code);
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
  };
}
