import {
  DEFAULT_AGENT_MAX_DEPTH,
  DEFAULT_AGENT_MAX_THREADS,
  combineUsage,
  knownCostUSD,
  type HostAgentsConfig,
  type ModelInfo,
  type SubagentChildLimits,
  type SubagentParentLimits,
  type TurnBudget,
  type Selection,
  type Usage,
} from '@cosmew/contracts';
import type {AgentProfile} from './profiles';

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
 * Precedence for child model and reasoning effort (Codex `child_config.rs` + OpenCode `subagent.ts`):
 * 1. Explicit tool call argument (`requestedModel` / `requestedEffort`)
 * 2. Role-specific host config (`[agents.<role>] model` / `reasoning_effort`) or built-in role default
 * 3. Global subagent host config (`[agents] default_model` / `default_reasoning_effort`)
 * 4. Parent session's current model and reasoning effort.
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

export function accumulateSubagentUsage(current: Usage | null, child: Usage | null | undefined): Usage | null {
  if (!child) return current;
  return combineUsage(current, child);
}

const tokensOf = (usage: Usage | null | undefined): number =>
  usage ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) : 0;

/** Budget already promised to still-running children (their granted limits, not just what they reported). */
export interface ChildReservation {
  tokens: number;
  outputTokens: number;
  /** Reserved against `budget.maxCostUSD`. */
  budgetCostUSD: number;
  /** Reserved against `maxEstimatedCostUSD`. */
  capCostUSD: number;
}

export const NO_RESERVATION: ChildReservation = {tokens: 0, outputTokens: 0, budgetCostUSD: 0, capCostUSD: 0};

/**
 * Sums the reservations of running children: for each dimension the larger of the limit the child was granted
 * and what it has reported so far (a child may overshoot a per-request cap slightly).
 */
export function reserveForChildren(
  running: Array<{limits?: SubagentChildLimits; usage: Usage | null}>,
): ChildReservation {
  const total = {...NO_RESERVATION};
  for (const child of running) {
    const used = child.usage;
    const cost = knownCostUSD(used);
    total.tokens += Math.max(child.limits?.budget.maxTokens ?? 0, tokensOf(used));
    total.outputTokens += Math.max(child.limits?.maxOutputTokens ?? 0, used?.outputTokens ?? 0);
    total.budgetCostUSD += Math.max(child.limits?.budget.maxCostUSD ?? 0, cost);
    total.capCostUSD += Math.max(child.limits?.maxEstimatedCostUSD ?? 0, cost);
  }
  return total;
}

/** Whether the parent's own caps are already exceeded (used to stop siblings once an aggregate overruns). */
export function parentCapsExceeded(parent: SubagentParentLimits | undefined): boolean {
  if (!parent) return false;
  const spent = parent.usage;
  const cost = knownCostUSD(spent);
  return (
    (parent.budget.maxTokens !== undefined && tokensOf(spent) >= parent.budget.maxTokens) ||
    (parent.budget.maxCostUSD !== undefined && cost >= parent.budget.maxCostUSD) ||
    (parent.maxOutputTokens !== undefined && (spent?.outputTokens ?? 0) >= parent.maxOutputTokens) ||
    (parent.maxEstimatedCostUSD !== undefined && cost >= parent.maxEstimatedCostUSD)
  );
}

interface SpentBudgetAmounts {
  tokens: number;
  outputTokens: number;
  budgetCostUSD: number;
  capCostUSD: number;
  elapsedMs: number;
}

function applyBudgetDeductions(
  limits: {budget: TurnBudget; maxOutputTokens?: number; maxEstimatedCostUSD?: number},
  spent: SpentBudgetAmounts,
  exhaustedMessage: (what: string) => string,
): {ok: true; limits: SubagentChildLimits} | {ok: false; what: string; message: string} {
  const budget: TurnBudget = {...limits.budget};
  let maxOutputTokens = limits.maxOutputTokens;
  let maxEstimatedCostUSD = limits.maxEstimatedCostUSD;
  const exhausted = (what: string) => ({ok: false as const, what, message: exhaustedMessage(what)});

  if (budget.maxTokens !== undefined) {
    const left = budget.maxTokens - spent.tokens;
    if (left <= 0) return exhausted('token budget');
    budget.maxTokens = left;
  }
  if (budget.maxCostUSD !== undefined) {
    const left = budget.maxCostUSD - spent.budgetCostUSD;
    if (left <= 0) return exhausted('cost budget');
    budget.maxCostUSD = left;
  }
  if (budget.maxDurationMs !== undefined) {
    const left = budget.maxDurationMs - spent.elapsedMs;
    if (left <= 0) return exhausted('time budget');
    budget.maxDurationMs = left;
  }
  if (maxOutputTokens !== undefined) {
    const left = maxOutputTokens - spent.outputTokens;
    if (left <= 0) return exhausted('output token cap');
    maxOutputTokens = left;
  }
  if (maxEstimatedCostUSD !== undefined) {
    const left = maxEstimatedCostUSD - spent.capCostUSD;
    if (left <= 0) return exhausted('estimated cost cap');
    maxEstimatedCostUSD = left;
  }
  if (budget.maxTokens !== undefined && maxOutputTokens !== undefined) {
    maxOutputTokens = Math.min(maxOutputTokens, budget.maxTokens);
  }
  return {
    ok: true,
    limits: {
      ...(maxOutputTokens !== undefined ? {maxOutputTokens: Math.max(1, Math.floor(maxOutputTokens))} : {}),
      ...(maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD} : {}),
      budget,
    },
  };
}

/**
 * Deduct usage and elapsed wall time from a child's granted limits before running an inbox follow-up
 * turn in the background loop. Returns failure once any active dimension is exhausted.
 */
export function deductChildLimits(
  limits: SubagentChildLimits,
  usage: Usage | null | undefined,
  elapsedMs: number,
): {ok: true; limits: SubagentChildLimits} | {ok: false; what: string; message: string} {
  const cost = knownCostUSD(usage);
  return applyBudgetDeductions(
    limits,
    {
      tokens: tokensOf(usage),
      outputTokens: usage?.outputTokens ?? 0,
      budgetCostUSD: cost,
      capCostUSD: cost,
      elapsedMs: Math.max(0, elapsedMs),
    },
    what => `Subagent follow-up stopped: the child's ${what} is exhausted.`,
  );
}

/**
 * What a child may spend (S5c security fix). It inherits the parent turn's caps minus what the parent and
 * the budget reserved for children still running (their granted limits; released when they finish) used: `maxOutputTokens` and
 * `maxEstimatedCostUSD` become the child's per-request caps, the user's work budget (tokens, cost, time)
 * shrinks to the remainder, and the optional `[agents] max_child_*` ceilings apply on top. A parent whose cap
 * is already spent gets a refusal instead of a child.
 */
export function inheritChildLimits(
  parent: SubagentParentLimits | undefined,
  reserved: ChildReservation,
  config: HostAgentsConfig,
  roleDefaults?: {maxSteps?: number; maxToolCalls?: number},
): {ok: true; limits: SubagentChildLimits} | {ok: false; message: string} {
  let limits: SubagentChildLimits = {budget: {...(parent?.budget ?? {})}};
  if (parent) {
    const deducted = applyBudgetDeductions(
      parent,
      {
        tokens: tokensOf(parent.usage) + reserved.tokens,
        outputTokens: (parent.usage?.outputTokens ?? 0) + reserved.outputTokens,
        budgetCostUSD: knownCostUSD(parent.usage) + reserved.budgetCostUSD,
        capCostUSD: knownCostUSD(parent.usage) + reserved.capCostUSD,
        elapsedMs: parent.elapsedMs,
      },
      what =>
        `The parent turn's ${what} is already used up (including subagents), so no new subagent was started. Finish the work yourself or ask the user to raise the limit.`,
    );
    if (!deducted.ok) return {ok: false, message: deducted.message};
    limits = deducted.limits;
  }
  const budget: TurnBudget = {...limits.budget};
  if (config.maxChildTokens !== undefined)
    budget.maxTokens = Math.min(budget.maxTokens ?? Infinity, config.maxChildTokens);
  if (config.maxChildDurationMs !== undefined)
    budget.maxDurationMs = Math.min(budget.maxDurationMs ?? Infinity, config.maxChildDurationMs);
  if (config.maxChildCostUSD !== undefined)
    budget.maxCostUSD = Math.min(budget.maxCostUSD ?? Infinity, config.maxChildCostUSD);
  if (positive(roleDefaults?.maxSteps))
    budget.maxSteps = Math.min(budget.maxSteps ?? Infinity, Math.floor(roleDefaults.maxSteps));
  if (positive(roleDefaults?.maxToolCalls))
    budget.maxToolCalls = Math.min(budget.maxToolCalls ?? Infinity, Math.floor(roleDefaults.maxToolCalls));
  return {
    ok: true,
    limits: {
      ...limits,
      budget,
    },
  };
}

/**
 * Computes the per-child reservation held against the parent's caps while this child runs.
 * When the user configured an explicit `[agents] max_child_*` ceiling tighter than the parent's
 * remaining budget, that ceiling bounds the reservation directly. Otherwise, to prevent the first
 * child from locking 100% of the parent's remaining caps and starving parallel siblings with
 * `AGENT_BUDGET_EXHAUSTED`, reserve a fair-share slice across `remainingSlots` while the child's
 * own limits and live aggregate parent cap enforcement still guard against overruns.
 */
export function computeChildReservation(
  parent: SubagentParentLimits | undefined,
  reserved: ChildReservation,
  limits: SubagentChildLimits,
  config: HostAgentsConfig,
  remainingSlots: number,
): SubagentChildLimits {
  const slots = Math.max(1, Math.floor(remainingSlots));
  if (!parent || slots <= 1) return limits;

  const spentTokens = tokensOf(parent.usage) + reserved.tokens;
  const spentOutput = (parent.usage?.outputTokens ?? 0) + reserved.outputTokens;
  const spentBudgetCost = knownCostUSD(parent.usage) + reserved.budgetCostUSD;
  const spentCapCost = knownCostUSD(parent.usage) + reserved.capCostUSD;

  const budget: TurnBudget = {...limits.budget};
  let maxOutputTokens = limits.maxOutputTokens;
  let maxEstimatedCostUSD = limits.maxEstimatedCostUSD;

  if (parent.budget.maxTokens !== undefined && budget.maxTokens !== undefined) {
    const remaining = parent.budget.maxTokens - spentTokens;
    const hasExplicitCap = config.maxChildTokens !== undefined;
    if (!hasExplicitCap && remaining > 0) {
      budget.maxTokens = Math.min(budget.maxTokens, Math.max(1, Math.floor(remaining / slots)));
    }
  }
  if (parent.budget.maxCostUSD !== undefined && budget.maxCostUSD !== undefined) {
    const remaining = parent.budget.maxCostUSD - spentBudgetCost;
    const hasExplicitCap = config.maxChildCostUSD !== undefined;
    if (!hasExplicitCap && remaining > 0) {
      budget.maxCostUSD = Math.min(budget.maxCostUSD, remaining / slots);
    }
  }
  if (parent.maxOutputTokens !== undefined && maxOutputTokens !== undefined) {
    const remaining = parent.maxOutputTokens - spentOutput;
    const hasExplicitCap = config.maxChildTokens !== undefined;
    if (!hasExplicitCap && remaining > 0) {
      maxOutputTokens = Math.min(maxOutputTokens, Math.max(1, Math.floor(remaining / slots)));
    }
  }
  if (parent.maxEstimatedCostUSD !== undefined && maxEstimatedCostUSD !== undefined) {
    const remaining = parent.maxEstimatedCostUSD - spentCapCost;
    const hasExplicitCap = config.maxChildCostUSD !== undefined;
    if (!hasExplicitCap && remaining > 0) {
      maxEstimatedCostUSD = Math.min(maxEstimatedCostUSD, remaining / slots);
    }
  }
  if (budget.maxTokens !== undefined && maxOutputTokens !== undefined) {
    maxOutputTokens = Math.min(maxOutputTokens, budget.maxTokens);
  }

  return {
    ...(maxOutputTokens !== undefined ? {maxOutputTokens: Math.max(1, Math.floor(maxOutputTokens))} : {}),
    ...(maxEstimatedCostUSD !== undefined ? {maxEstimatedCostUSD} : {}),
    budget,
  };
}
