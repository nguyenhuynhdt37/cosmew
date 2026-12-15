import {
  combineUsage,
  knownCostUSD,
  type HostAgentsConfig,
  type SubagentChildLimits,
  type SubagentParentLimits,
  type TurnBudget,
  type Usage,
} from '@cosmew/contracts';

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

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
