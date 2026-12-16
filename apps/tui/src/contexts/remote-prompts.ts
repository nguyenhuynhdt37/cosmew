import {
  CosmewError,
  type PermissionResolutionScope,
  type PlanApprovalResolution,
  type UserAnswers,
} from '@cosmew/contracts';
import type {CosmewClient, RemoteCosmewClient} from '@cosmew/sdk';
import {interceptClientCalls, isRemoteClient} from '../platform/client-call';

type Pending<T> = {
  resolve(value: T): void;
  reject(error: Error): void;
  answer?: Promise<unknown>;
};
function deferred<T>() {
  let entry!: Pending<T>;
  const promise = new Promise<T>((resolve, reject) => {
    entry = {resolve, reject};
  });
  return {entry, promise};
}

/** Kết nối hộp thoại tính năng hiện có với prompt ngược từ backend, đảm bảo đúng một quyết định cho mỗi yêu cầu. */
export function installRemotePrompts(client: CosmewClient): () => void {
  if (!isRemoteClient(client)) return () => {};
  const remote = client as CosmewClient & Pick<RemoteCosmewClient, 'call' | 'setUiHandlers' | 'onBackendExited'>;
  const permissions = new Map<string, Pending<PermissionResolutionScope | 'dismiss'>>();
  const questions = new Map<string, Pending<UserAnswers | null>>();
  const plans = new Map<string, Pending<PlanApprovalResolution>>();
  let active = true;
  let finish!: () => void;
  const stopped = new Promise<void>(resolve => {
    finish = resolve;
  });
  let stopExit = () => {};
  let timer: ReturnType<typeof setInterval> | undefined;
  let pruning = false;
  const watch = () => {
    timer ??= setInterval(() => {
      if (pruning) return;
      void prune();
    }, 250);
  };
  const cancelled = () => new CosmewError('CANCELLED');

  // Các RPC đọc đóng vai trò rào chắn: host áp dụng câu trả lời ngược và đẩy
  // snapshot kết quả trước khi hộp thoại được đọc trạng thái chờ hoặc đóng.
  const acknowledge = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
    const deadline = Date.now() + 5000;
    await Promise.resolve();
    while (active) {
      const value = await Promise.race([
        read(),
        stopped.then(() => {
          throw cancelled();
        }),
      ]);
      if (done(value)) return value;
      if (Date.now() >= deadline) throw new CosmewError('TIMEOUT');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw cancelled();
  };
  const answer = <T>(entry: Pending<T>, value: T, ack: () => Promise<unknown>) => {
    if (!entry.answer) {
      entry.resolve(value);
      entry.answer = ack();
    }
    return entry.answer;
  };
  const stopIntercepting = interceptClientCalls(client, (method, args) => {
    if (method === 'resolvePermission' || method === 'dismissPermissionDialog') {
      const id = String(args[0]);
      const entry = permissions.get(id);
      if (!entry) return;
      const request = remote.listPendingPermissions().find(item => item.approvalId === id);
      if (method === 'resolvePermission' && request && args[1] !== request.scopeHash)
        return Promise.reject(new CosmewError('POLICY'));
      const decision = method === 'resolvePermission' ? (args[2] as PermissionResolutionScope) : 'dismiss';
      return answer(entry, decision, async () => {
        try {
          const records = await acknowledge(
            () => remote.call('listPermissions'),
            rows => !rows.some(row => row.approvalId === id && row.status === 'pending'),
          );
          const resolved = records.find(row => row.approvalId === id);
          const expected = decision === 'dismiss' || decision === 'deny' ? 'denied' : `approved_${decision}`;
          if (!resolved || resolved.status !== expected) throw new CosmewError('POLICY');
          return {
            approvalId: id,
            scopeHash: resolved.scopeHash,
            decision: decision === 'dismiss' ? 'deny' : decision,
            resolvedAt: new Date().toISOString(),
          };
        } finally {
          permissions.delete(id);
        }
      });
    }
    if (method === 'answerQuestion' || method === 'dismissQuestion') {
      const id = String(args[0]);
      const entry = questions.get(id);
      if (!entry) return;
      return answer(entry, method === 'answerQuestion' ? (args[1] as UserAnswers) : null, async () => {
        try {
          await acknowledge(
            () => remote.call('listPendingQuestions'),
            rows => !rows.some(row => row.questionId === id),
          );
        } finally {
          questions.delete(id);
        }
      });
    }
    if (method === 'resolvePlanApproval') {
      const id = remote.pendingPlanApproval()?.id;
      const entry = id ? plans.get(id) : undefined;
      if (!id || !entry) return;
      return answer(entry, args[0] as PlanApprovalResolution, async () => {
        try {
          await acknowledge(
            () => remote.call('pendingPlanApproval'),
            pending => pending?.id !== id,
          );
        } finally {
          plans.delete(id);
        }
      });
    }
  });
  remote.setUiHandlers({
    onPermissionPrompt: request => {
      const {entry, promise} = deferred<PermissionResolutionScope | 'dismiss'>();
      permissions.get(request.approvalId)?.reject(cancelled());
      permissions.set(request.approvalId, entry);
      watch();
      return promise;
    },
    onQuestionPrompt: request => {
      const {entry, promise} = deferred<UserAnswers | null>();
      questions.get(request.questionId)?.reject(cancelled());
      questions.set(request.questionId, entry);
      watch();
      return promise;
    },
    onPlanApproval: proposal => {
      const {entry, promise} = deferred<PlanApprovalResolution>();
      plans.get(proposal.id)?.reject(cancelled());
      plans.set(proposal.id, entry);
      watch();
      return promise;
    },
  });
  const prune = async () => {
    if (!active || pruning) return;
    if (!permissions.size && !questions.size && !plans.size) {
      clearInterval(timer);
      timer = undefined;
      return;
    }
    pruning = true;
    try {
      // Truy vấn trực tiếp backend thay vì diễn giải một snapshot đẩy có thể đã cũ.
      await remote.call('listPendingPermissions');
      if (!active) return;
      const pendingPermissions = new Set(remote.listPendingPermissions().map(item => item.approvalId));
      const pendingQuestions = new Set(remote.listPendingQuestions().map(item => item.questionId));
      const pendingPlan = remote.pendingPlanApproval()?.id;
      for (const [id, entry] of permissions)
        if (!entry.answer && !pendingPermissions.has(id)) {
          entry.reject(cancelled());
          permissions.delete(id);
        }
      for (const [id, entry] of questions)
        if (!entry.answer && !pendingQuestions.has(id)) {
          entry.reject(cancelled());
          questions.delete(id);
        }
      for (const [id, entry] of plans)
        if (!entry.answer && pendingPlan !== id) {
          entry.reject(cancelled());
          plans.delete(id);
        }
    } catch {
      /* Thoát/hủy backend sẽ từ chối các handler đang chờ. */
    } finally {
      pruning = false;
    }
  };
  // Lệnh hủy từ backend có thể đến sau sự kiện tương tác cuối. Chỉ dọn
  // các callback đã đăng ký; bộ đếm thời gian không bao giờ tự quyết định quyền.

  const dispose = () => {
    if (!active) return;
    active = false;
    finish();
    clearInterval(timer);
    timer = undefined;
    stopIntercepting();
    for (const entries of [permissions, questions, plans]) {
      for (const entry of entries.values()) entry.reject(cancelled());
      entries.clear();
    }
    try {
      remote.setUiHandlers({});
    } catch {
      // Transport có thể đang đóng trong quá trình dọn dẹp.
    } finally {
      stopExit();
    }
  };
  stopExit = remote.onBackendExited(dispose);
  return dispose;
}
