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

/** Ngân sách đã cam kết cho các con đang chạy (theo hạn mức đã cấp, không chỉ phần đã báo cáo). */
export interface ChildReservation {
  tokens: number;
  outputTokens: number;
  /** Phần đặt trước trừ vào `budget.maxCostUSD`. */
  budgetCostUSD: number;
  /** Phần đặt trước trừ vào `maxEstimatedCostUSD`. */
  capCostUSD: number;
}

export const NO_RESERVATION: ChildReservation = {tokens: 0, outputTokens: 0, budgetCostUSD: 0, capCostUSD: 0};

/**
 * Cộng dồn mức đặt trước của các con đang chạy: với mỗi chiều lấy giá trị lớn hơn giữa hạn mức đã cấp
 * và mức con đã báo cáo tới nay (con có thể vượt nhẹ trần mỗi yêu cầu).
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

/** Kiểm tra giới hạn riêng của cha đã vượt chưa (dùng để dừng các con anh em khi tổng vượt trần). */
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
 * Khấu trừ mức dùng và thời gian thực đã trôi qua khỏi hạn mức đã cấp của con trước khi chạy turn
 * tiếp theo từ hộp thư trong vòng lặp nền. Trả về lỗi ngay khi bất kỳ chiều đang áp dụng nào cạn kiệt.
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
 * Hạn mức mà agent con được chi tiêu (bản vá bảo mật S5c). Nó kế thừa giới hạn turn của cha trừ phần cha và
 * ngân sách đặt trước cho các con đang chạy (hạn mức đã cấp; giải phóng khi chúng xong) đã dùng: `maxOutputTokens` và
 * `maxEstimatedCostUSD` thành trần mỗi yêu cầu của con, ngân sách công việc (token, chi phí, thời gian)
 * thu hẹp còn phần dư, và các trần tuỳ chọn `[agents] max_child_*` chồng thêm lên trên. Cha đã hết trần
 * sẽ bị từ chối thay vì tạo thêm con.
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
 * Tính mức đặt trước cho mỗi con được giữ trên trần của cha trong lúc con này chạy.
 * Khi người dùng cấu hình trần `[agents] max_child_*` tường minh chặt hơn ngân sách còn lại
 * của cha, trần đó chặn trực tiếp mức đặt trước. Ngược lại, để tránh con đầu tiên khoá 100%
 * trần còn lại của cha và làm các con song song gặp `AGENT_BUDGET_EXHAUSTED`, đặt trước phần
 * chia đều theo `remainingSlots` trong khi hạn mức riêng của con và kiểm tra tổng trần cha
 * trực tiếp vẫn ngăn chặn việc vượt ngưỡng.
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
