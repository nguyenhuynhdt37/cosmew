import type {HookPort, SkillsPort, ToolPort, ToolResult} from '@cosmew/contracts';
import {filterSubagentTools, type ChildRunContext} from '@cosmew/agents';
import type {ToolDispatcher} from '@cosmew/tools';
import type {WorkspaceRoot} from '@cosmew/workspace';
import type {ConversationWiring, HooksAndAutomationDeps} from './types';

export function createChildToolPort(params: {
  deps: HooksAndAutomationDeps;
  runContext: ChildRunContext;
  childDispatcher: ToolDispatcher;
  childToolPolicy: () => {depth: number; maxDepth: number; parentAnalysisOnly: boolean};
  childToolAllowed: (tool: string) => boolean;
}): ToolPort {
  const {deps, runContext, childDispatcher, childToolPolicy, childToolAllowed} = params;
  return {
    descriptors: () =>
      deps.toolsEnabled()
        ? filterSubagentTools(childDispatcher.descriptors(), runContext.profile, childToolPolicy())
        : [],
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
}

export function buildChildConversationWiring(params: {
  deps: HooksAndAutomationDeps;
  runContext: ChildRunContext;
  childWorkspace: WorkspaceRoot;
  childToolPort: ToolPort;
  childHooks: HookPort | undefined;
  parentIsAnalysisOnly: () => boolean;
}): ConversationWiring {
  const {deps, runContext, childWorkspace, childToolPort, childHooks, parentIsAnalysisOnly} = params;
  const forkedPromptPrefix = runContext.resume ? undefined : runContext.forkedPromptPrefix;
  const childSkillPort: SkillsPort = {
    instructions: () => '',
    loadPrompt: (prompt, signal) => deps.skillPort.loadPrompt(prompt, signal),
  };
  return {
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
}
