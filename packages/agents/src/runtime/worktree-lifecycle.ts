import type {SubagentToolOutcome, SubagentType, SubagentWorktree, SubagentWorktreePort} from '@cosmew/contracts';
import type {SubagentRuntimeState} from './state';

export async function runSpawnHook(
  state: SubagentRuntimeState,
  params: {
    event: 'SubagentStart' | 'WorktreeCreate';
    sessionId: string;
    turnId?: string;
    modelId: string;
    agentId: string;
    agentType: SubagentType;
    description: string;
    fallbackReason: string;
    signal?: AbortSignal;
  },
): Promise<{blocked: false; additionalContext?: string} | {blocked: true; outcome: SubagentToolOutcome}> {
  const res = await state.deps.hooks!.run(
    {
      event: params.event,
      sessionId: params.sessionId,
      turnId: params.turnId,
      model: params.modelId,
      agentId: params.agentId,
      agentType: params.agentType,
    },
    params.signal,
  );
  for (const ev of res.events) {
    try {
      state.deps.onHookEvent?.(ev);
    } catch {
      /* observer không thể chặn việc khởi tạo */
    }
  }
  if (res.action === 'block') {
    state.deps.store.updateSubagentSession?.(params.agentId, {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      errorCode: 'HOOK_BLOCKED',
    });
    return {
      blocked: true,
      outcome: {
        status: 'denied',
        code: 'HOOK_BLOCKED',
        target: params.description,
        content: res.reason || params.fallbackReason,
      },
    };
  }
  return {blocked: false, additionalContext: res.additionalContext};
}

export async function acquireWorktree(
  state: SubagentRuntimeState,
  agentId: string,
): Promise<ReturnType<SubagentWorktreePort['acquire']>> {
  const acquiredRaw = state.deps.worktrees!.acquire(agentId) as
    ReturnType<SubagentWorktreePort['acquire']> | Promise<ReturnType<SubagentWorktreePort['acquire']>>;
  return acquiredRaw instanceof Promise ? await acquiredRaw : acquiredRaw;
}

export async function runSpawnHooksAndWorktree(
  state: SubagentRuntimeState,
  params: {
    sessionId: string;
    turnId?: string;
    analysisOnly: boolean;
    modelId: string;
    agentId: string;
    agentType: SubagentType;
    description: string;
    isolated: boolean;
    signal?: AbortSignal;
  },
): Promise<
  {ok: true; startHookContext?: string; worktree?: SubagentWorktree} | {ok: false; outcome: SubagentToolOutcome}
> {
  const {sessionId, turnId, analysisOnly, modelId, agentId, agentType, description, isolated, signal} = params;
  let startHookContext: string | undefined;
  if (state.deps.hooks && !analysisOnly) {
    const startHook = await runSpawnHook(state, {
      event: 'SubagentStart',
      sessionId,
      turnId,
      modelId,
      agentId,
      agentType,
      description,
      fallbackReason: `Subagent "${agentType}" was blocked by a SubagentStart hook.`,
      signal,
    });
    if (startHook.blocked) return {ok: false, outcome: startHook.outcome};
    startHookContext = startHook.additionalContext;
  }

  let worktree: SubagentWorktree | undefined;
  if (isolated) {
    if (state.deps.hooks && !analysisOnly) {
      const wtHook = await runSpawnHook(state, {
        event: 'WorktreeCreate',
        sessionId,
        turnId,
        modelId,
        agentId,
        agentType,
        description,
        fallbackReason: `Worktree creation for subagent "${agentType}" was blocked by a WorktreeCreate hook.`,
        signal,
      });
      if (wtHook.blocked) return {ok: false, outcome: wtHook.outcome};
      if (wtHook.additionalContext) {
        startHookContext = [startHookContext, wtHook.additionalContext].filter(Boolean).join('\n\n');
      }
    }
    const acquired = await acquireWorktree(state, agentId);
    if (!acquired.ok) {
      state.deps.store.updateSubagentSession?.(agentId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        errorCode: acquired.code,
      });
      return {
        ok: false,
        outcome: {
          status: 'error',
          code: acquired.code,
          content: state.deps.redact(acquired.message),
          target: description,
        },
      };
    }
    worktree = acquired.worktree;
  }

  return {ok: true, startHookContext, worktree};
}

/** Xóa worktree không thay đổi hoặc giữ lại worktree có sửa đổi; trả về ghi chú cho kết quả của con. */
export async function finishWorktree(state: SubagentRuntimeState, agentId: string): Promise<string> {
  try {
    const outcome = state.deps.worktrees?.finish(agentId);
    if (!outcome) return '';
    if (!outcome.changed) {
      if (state.deps.hooks && !state.deps.getParentState().analysisOnly) {
        try {
          const res = await state.deps.hooks.run({
            event: 'WorktreeRemove',
            sessionId: state.deps.getParentState().sessionId,
            agentId,
            worktreePath: outcome.worktree.path,
            worktreeBranch: outcome.worktree.branch,
          });
          for (const ev of res.events) {
            try {
              state.deps.onHookEvent?.(ev);
            } catch {
              /* observer không thể làm gián đoạn quá trình dọn dẹp */
            }
          }
        } catch {
          /* lỗi hook WorktreeRemove không được phép chặn việc dọn dẹp */
        }
      }
      return 'The isolated worktree had no changes and was removed.';
    }
    const header = state.deps.redact(
      `Worktree kept with changes: ${outcome.worktree.path} (branch ${outcome.worktree.branch}).`,
    );
    const handoff =
      state.deps.worktreeHandoff?.(agentId) ??
      'Review committed and uncommitted changes through normal read tools, then use approved file tools in the parent workspace. Branch merge alone does not copy uncommitted changes. Keep the worktree until integration is verified; resolve conflicts without overwriting parent edits.';
    const redacted = state.deps.redact(handoff);
    // Redact bản sau chỉnh sửa sẽ âm thầm làm biến đổi thứ cha áp dụng, nên hãy bỏ toàn bộ patch tự động.
    // Kiểm tra cả JSON đã giải mã vì JSON an toàn XML có thể thoát unicode các byte bí mật.
    const unsafe =
      redacted !== handoff ||
      handoff.split('\n').some(line => {
        if (!line.startsWith('{"patch":')) return false;
        try {
          const input = JSON.parse(line) as {patch?: unknown};
          return typeof input.patch !== 'string' || state.deps.redact(input.patch) !== input.patch;
        } catch {
          return true;
        }
      });
    return [
      header,
      unsafe
        ? 'Automatic patch suppressed because handoff content required redaction. Keep the worktree for manual review through normal approved tools; no changes were integrated. Do not reconstruct or apply a redacted patch.'
        : redacted,
    ].join('\n');
  } catch {
    return 'The isolated worktree could not be inspected and was left in place.';
  }
}
