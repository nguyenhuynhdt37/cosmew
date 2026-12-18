import {CosmewError, type ModelEvent, type PlanState, type Selection, type ToolResult} from '@cosmew/contracts';
import type {ChildRunContext} from '@cosmew/agents';
import type {ChildTurnMutableState} from './child-dispatcher';
import type {ConversationWiring, HooksAndAutomationDeps, SubagentManagerFactoryOptions} from './types';

const SMALL_MODEL_FALLBACK_ERRORS = new Set(['AUTH', 'NOT_FOUND', 'PROVIDER_BILLING']);

function resolveFallbackReasoningEffort(
  deps: HooksAndAutomationDeps,
  options: SubagentManagerFactoryOptions,
  parentSelection: Selection,
  currentEffort: string | undefined,
): string | undefined {
  let fallbackEffort = currentEffort;
  try {
    const {info} = deps.requireSessionSelection(parentSelection);
    const supported = info.reasoningEfforts ?? info.reasoningOptions?.efforts ?? [];
    if (!supported.length) return undefined;
    if (!fallbackEffort || !supported.includes(fallbackEffort)) {
      const parentEffort = options.getParentReasoningEffort();
      if (parentEffort && supported.includes(parentEffort)) return parentEffort;
      if (info.defaultReasoningEffort && supported.includes(info.defaultReasoningEffort)) {
        return info.defaultReasoningEffort;
      }
      return undefined;
    }
  } catch {
    /* để createConversationForSelection báo ra lỗi lựa chọn của session cha nếu có */
  }
  return fallbackEffort;
}

function resolveSmallModelFallback(
  deps: HooksAndAutomationDeps,
  options: SubagentManagerFactoryOptions,
  runContext: ChildRunContext,
): {selection: Selection; reasoningEffort?: string} | undefined {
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

  return {
    selection: parentSelection,
    reasoningEffort: resolveFallbackReasoningEffort(deps, options, parentSelection, runContext.reasoningEffort),
  };
}

function isProgressEvent(event: ModelEvent): boolean {
  if (
    event.type === 'textDelta' ||
    event.type === 'toolCallComplete' ||
    event.type === 'toolResult' ||
    event.type === 'completed'
  ) {
    return true;
  }
  return event.type === 'usage' && ((event.usage.inputTokens ?? 0) > 0 || (event.usage.outputTokens ?? 0) > 0);
}

async function* streamChildAttempt(params: {
  deps: HooksAndAutomationDeps;
  runContext: ChildRunContext;
  childSignal: AbortSignal;
  targetSelection: Selection;
  targetEffort: string | undefined;
  initialChildMessages: ChildRunContext['initialMessages'];
  conversationWiring: ConversationWiring;
  state: ChildTurnMutableState;
  onProgress: () => void;
}) {
  const {
    deps,
    runContext,
    childSignal,
    targetSelection,
    targetEffort,
    initialChildMessages,
    conversationWiring,
    state,
    onProgress,
  } = params;
  state.activeSelection = targetSelection;
  state.activeReasoningEffort = targetEffort;
  const conv = deps.createConversationForSelection(
    targetSelection,
    {id: runContext.agentId, messages: initialChildMessages},
    conversationWiring,
  );
  state.childConv = conv;
  deps.activeConversations.set(conv.id, conv);
  deps.subagentConversationIds.add(conv.id);
  try {
    let failedAfterLastPlanUpdate = false;
    for await (const event of conv.send(
      runContext.prompt,
      childSignal,
      runContext.limits.maxOutputTokens,
      runContext.limits.maxEstimatedCostUSD,
      targetEffort,
    )) {
      if (isProgressEvent(event)) onProgress();
      if (event.type === 'toolResult') {
        const res: ToolResult = event.result;
        if (res.name === 'update_plan' && res.status === 'ok') {
          failedAfterLastPlanUpdate = false;
        } else if (
          res.status !== 'ok' ||
          (typeof res.exitCode === 'number' && res.exitCode !== 0) ||
          res.exitCode === null
        ) {
          failedAfterLastPlanUpdate = true;
        }
      } else if (
        event.type === 'completed' &&
        event.endTurn !== false &&
        !childSignal.aborted &&
        !failedAfterLastPlanUpdate &&
        !runContext.profile.readOnly
      ) {
        try {
          const current = deps.conversations.loadPlan(runContext.agentId);
          if (
            current &&
            current.items.some(item => item.status === 'in_progress') &&
            !current.items.some(item => item.status === 'pending')
          ) {
            const settled: PlanState = {
              ...current,
              items: current.items.map(item =>
                item.status === 'in_progress' ? {...item, status: 'completed' as const} : item,
              ),
              updatedAt: new Date().toISOString(),
            };
            deps.conversations.savePlan(runContext.agentId, settled);
          }
        } catch {
          // Bỏ qua lỗi lưu plan phụ trợ của subagent sau khi turn đã commit.
        }
      }
      yield event;
    }
  } finally {
    deps.activeConversations.delete(conv.id);
    deps.subagentConversationIds.delete(conv.id);
    if (state.childConv === conv) state.childConv = undefined;
  }
}

export async function* runChildTurnStream(params: {
  deps: HooksAndAutomationDeps;
  options: SubagentManagerFactoryOptions;
  runContext: ChildRunContext;
  childSignal: AbortSignal;
  initialChildMessages: ChildRunContext['initialMessages'];
  conversationWiring: ConversationWiring;
  state: ChildTurnMutableState;
}) {
  const {deps, options, runContext, childSignal, initialChildMessages, conversationWiring, state} = params;
  let hasProgress = false;
  const markProgress = () => {
    hasProgress = true;
  };
  try {
    yield* streamChildAttempt({
      deps,
      runContext,
      childSignal,
      targetSelection: runContext.selection,
      targetEffort: runContext.reasoningEffort,
      initialChildMessages,
      conversationWiring,
      state,
      onProgress: markProgress,
    });
  } catch (error) {
    const canFallback =
      !hasProgress &&
      !childSignal.aborted &&
      error instanceof CosmewError &&
      SMALL_MODEL_FALLBACK_ERRORS.has(error.code);
    const fallback = canFallback ? resolveSmallModelFallback(deps, options, runContext) : undefined;
    if (!fallback) throw error;
    try {
      deps.conversations.updateSelection(runContext.agentId, fallback.selection);
    } catch {
      /* best-effort: tiếp tục bằng model fallback của session cha */
    }
    yield* streamChildAttempt({
      deps,
      runContext,
      childSignal,
      targetSelection: fallback.selection,
      targetEffort: fallback.reasoningEffort,
      initialChildMessages,
      conversationWiring,
      state,
      onProgress: markProgress,
    });
  }
}
