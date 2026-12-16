import type {HookPort, Selection, SubagentEvent, SubagentWorktreePort} from '@cosmew/contracts';
import {SubagentManager, type SubagentScheduler} from '@cosmew/agents';
import {terminalText} from '@cosmew/security';
import type {GitWorktrees, WorktreeInfo} from '@cosmew/workspace';
import {createChildTurnRunner} from './child-turn';
import type {HooksAndAutomationDeps, SubagentManagerFactoryOptions} from './types';

/**
 * Chỉ áp dụng `[model_routing].small_model` cấp người dùng (ADR 0188) cho các vai trò tích hợp chỉ đọc
 * (`explore` và `plan`) khi chưa cấu hình tường minh `[agents.<role>].model` và đích phân giải
 * thành model hỗ trợ tool. Vai trò có ghi (`worker`, `general`) không bao giờ bị ép dùng `small_model`,
 * và giá trị `small_model` không phân giải được sẽ fallback âm thầm về `[agents].default_model` / cha.
 */
function effectiveAgentsConfig(deps: HooksAndAutomationDeps, getParentSelection: () => Selection) {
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
}

function buildParentState(deps: HooksAndAutomationDeps, options: SubagentManagerFactoryOptions) {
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
}

function buildCustomAgentsBridge(deps: HooksAndAutomationDeps) {
  return {
    report: () => {
      if (!deps.toolsEnabled() || (!deps.discoveryReady() && !deps.hasAgentCatalog())) {
        return {definitions: [], errors: [], warnings: []};
      }
      try {
        return deps.agentDefinitions().report();
      } catch {
        return {definitions: [], errors: [{code: 'AGENT_DISCOVERY_FAILED'}], warnings: []};
      }
    },
    load: (name: string) => (deps.toolsEnabled() ? deps.agentDefinitions().load(name) : undefined),
  };
}

function emitBackgroundSubagentEvent(deps: HooksAndAutomationDeps, event: SubagentEvent): void {
  const owner = deps.conversations.getSubagentSession(event.agentId)?.parentConversationId;
  if (!owner) return;
  for (const listener of [...deps.subagentEventListeners]) {
    try {
      listener({parentSessionId: owner, event});
    } catch {
      /* observer không được làm gián đoạn quá trình chạy của tác vụ con */
    }
  }
}

export function createSubagentManagerFactory(params: {
  deps: HooksAndAutomationDeps;
  subagentScheduler: SubagentScheduler;
  gitWorktrees: GitWorktrees;
  worktreeInfos: Map<string, WorktreeInfo>;
  worktreePort: SubagentWorktreePort;
  activeHooks: HookPort;
}) {
  const {deps, subagentScheduler, gitWorktrees, worktreeInfos, worktreePort, activeHooks} = params;

  const createSubagentManager = (options: SubagentManagerFactoryOptions): SubagentManager =>
    new SubagentManager({
      depth: options.depth,
      scheduler: subagentScheduler,
      hooks: options.hooks,
      getConfig: () => effectiveAgentsConfig(deps, options.getParentSelection),
      getParentState: () => buildParentState(deps, options),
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
      customAgents: buildCustomAgentsBridge(deps),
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
      onBackgroundEvent: event => emitBackgroundSubagentEvent(deps, event),
      redact: text => terminalText(deps.redactor.text(text)),
      runChildTurn: createChildTurnRunner({deps, options, activeHooks, createSubagentManager}),
    });

  return createSubagentManager;
}
