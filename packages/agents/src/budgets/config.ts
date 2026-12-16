import {
  DEFAULT_AGENT_MAX_DEPTH,
  DEFAULT_AGENT_MAX_THREADS,
  type HostAgentsConfig,
  type ModelInfo,
  type Selection,
} from '@cosmew/contracts';
import type {AgentProfile} from '../profiles/types';

export function defaultAgentsConfig(): HostAgentsConfig {
  return {
    enabled: true,
    maxThreads: DEFAULT_AGENT_MAX_THREADS,
    maxDepth: DEFAULT_AGENT_MAX_DEPTH,
    roles: {},
  };
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

export function normalizeAgentsConfig(raw?: Partial<HostAgentsConfig>): HostAgentsConfig {
  const base = defaultAgentsConfig();
  if (!raw) return base;
  const maxThreads =
    typeof raw.maxThreads === 'number' && Number.isSafeInteger(raw.maxThreads) && raw.maxThreads >= 1
      ? Math.min(64, raw.maxThreads)
      : base.maxThreads;
  const maxDepth =
    typeof raw.maxDepth === 'number' && Number.isSafeInteger(raw.maxDepth) && raw.maxDepth >= 0
      ? Math.min(8, raw.maxDepth)
      : base.maxDepth;
  return {
    enabled: raw.enabled !== false,
    maxThreads,
    maxDepth,
    ...(raw.defaultModel?.trim() ? {defaultModel: raw.defaultModel.trim()} : {}),
    ...(raw.defaultReasoningEffort?.trim() ? {defaultReasoningEffort: raw.defaultReasoningEffort.trim()} : {}),
    ...(positive(raw.maxChildTokens) ? {maxChildTokens: Math.floor(raw.maxChildTokens)} : {}),
    ...(positive(raw.maxChildDurationMs)
      ? {maxChildDurationMs: Math.max(1000, Math.floor(raw.maxChildDurationMs))}
      : {}),
    ...(positive(raw.maxChildCostUSD) ? {maxChildCostUSD: raw.maxChildCostUSD} : {}),
    roles: raw.roles ? {...raw.roles} : {},
  };
}

/** Codex `next_thread_spawn_depth` (`codex-rs/core/src/agent/registry.rs:92`). */
export function nextAgentDepth(currentDepth: number): number {
  return Math.max(0, Math.trunc(currentDepth)) + 1;
}

/** Codex `exceeds_thread_spawn_depth_limit` (`codex-rs/core/src/agent/registry.rs:97`). */
export function exceedsAgentDepth(childDepth: number, maxDepth: number): boolean {
  return childDepth > maxDepth;
}

export interface ResolvedSubagentModel {
  selection: Selection;
  modelInfo: ModelInfo;
  reasoningEffort?: string;
}

const LIGHTEST_EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

function pickLightestReasoningEffort(supportedEfforts: readonly string[]): string | undefined {
  for (const candidate of LIGHTEST_EFFORT_ORDER) {
    if (supportedEfforts.includes(candidate)) return candidate;
  }
  return supportedEfforts.find(effort => effort !== 'none');
}

/**
 * Thứ tự ưu tiên model và mức suy luận của agent con (Codex `child_config.rs` + OpenCode `subagent.ts`):
 * 1. Tham số tool call tường minh (`requestedModel` / `requestedEffort`)
 * 2. Cấu hình host theo vai trò (`[agents.<role>] model` / `reasoning_effort`) hoặc mặc định vai trò tích hợp
 * 3. Cấu hình subagent host toàn cục (`[agents] default_model` / `default_reasoning_effort`)
 * 4. Model và mức suy luận hiện tại của phiên cha.
 */
export function resolveSubagentModelAndEffort(options: {
  parentSelection: Selection;
  parentReasoningEffort?: string;
  profile: AgentProfile;
  config: HostAgentsConfig;
  requestedModel?: string;
  requestedEffort?: string;
  lookupModel(modelRef: string, defaultAccountId: string): {selection: Selection; model: ModelInfo} | undefined;
  availableModelIds(accountId: string): string[];
}): {ok: true; value: ResolvedSubagentModel} | {ok: false; code: 'INVALID_INPUT'; message: string} {
  const {
    parentSelection,
    parentReasoningEffort,
    profile,
    config,
    requestedModel,
    requestedEffort,
    lookupModel,
    availableModelIds,
  } = options;

  const cleanModel = requestedModel?.trim() || undefined;
  const cleanEffort = requestedEffort?.trim() || undefined;
  const desiredModel = cleanModel ?? profile.model ?? config.defaultModel ?? parentSelection.modelId;

  const found = lookupModel(desiredModel, parentSelection.accountId);
  if (!found) {
    const listed = availableModelIds(parentSelection.accountId).slice(0, 5).join(', ');
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: `Unknown model "${desiredModel}" for subagent.${listed ? ` Available models: ${listed}` : ''}`,
    };
  }
  if (found.model.capabilities.tools === 'unsupported') {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: `Model "${found.selection.modelId}" does not support tools and cannot run a subagent.`,
    };
  }

  const sameModelAsParent =
    found.selection.accountId === parentSelection.accountId && found.selection.modelId === parentSelection.modelId;
  const desiredEffort =
    cleanEffort ??
    profile.reasoningEffort ??
    config.defaultReasoningEffort ??
    (sameModelAsParent ? parentReasoningEffort : found.model.defaultReasoningEffort);

  const supportedEfforts = found.model.reasoningEfforts ?? found.model.reasoningOptions?.efforts ?? [];
  if (cleanEffort && supportedEfforts.length > 0 && !supportedEfforts.includes(cleanEffort)) {
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: `Reasoning effort "${cleanEffort}" is not supported for model "${found.selection.modelId}". Supported reasoning efforts: ${supportedEfforts.join(', ')}`,
    };
  }
  const effectiveEffort =
    desiredEffort && supportedEfforts.includes(desiredEffort)
      ? desiredEffort
      : found.model.defaultReasoningEffort && supportedEfforts.includes(found.model.defaultReasoningEffort)
        ? found.model.defaultReasoningEffort
        : !cleanEffort && desiredEffort === 'medium' && supportedEfforts.includes('low')
          ? 'low'
          : !cleanEffort && desiredEffort === 'low' && supportedEfforts.length > 0
            ? pickLightestReasoningEffort(supportedEfforts)
            : undefined;

  return {
    ok: true,
    value: {
      selection: found.selection,
      modelInfo: found.model,
      ...(effectiveEffort ? {reasoningEffort: effectiveEffort} : {}),
    },
  };
}
