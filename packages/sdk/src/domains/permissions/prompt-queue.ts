import {createHash} from 'node:crypto';
import {
  CosmewError,
  DOMAIN_PATTERN,
  isSafeAlwaysRule,
  permissionPromptRequestSchema,
  permissionPromptResolutionSchema,
  type PermissionPromptRequest,
  type PermissionPromptResolution,
  type PermissionResolutionScope,
} from '@cosmew/contracts';
import {
  MAX_PERMISSION_ENTRIES,
  type EnqueuePermissionInput,
  type PermissionDenialReason,
  type PermissionGateHost,
  type PermissionGateState,
  type PermissionWaiterDenialReason,
} from './types';

function scheduleAfterMicrotasks(hops: number, callback: () => void): void {
  if (hops <= 0) {
    callback();
    return;
  }
  queueMicrotask(() => scheduleAfterMicrotasks(hops - 1, callback));
}

function denyRequest(state: PermissionGateState, request: PermissionPromptRequest): void {
  if (request.status !== 'pending') return;
  request.status = 'denied';
  // Đánh thức mọi tool call đang chờ prompt này; session đã xoá không bao giờ cấp quyền.
  const waiter = state.permissionWaiters.get(request.approvalId);
  state.permissionWaiters.delete(request.approvalId);
  waiter?.(
    {
      approvalId: request.approvalId,
      scopeHash: request.scopeHash,
      decision: 'deny',
      resolvedAt: new Date().toISOString(),
    },
    'approval-revoked',
  );
}

/** Thay đổi policy làm mọi prompt cấp quyền đang chờ trở nên lỗi thời, không bao giờ duyệt. */
export function denyPendingPermissions(
  host: PermissionGateHost,
  state: PermissionGateState,
  capability?: string,
): void {
  if (capability === undefined) host.cancelPlanApproval();
  for (const {request} of state.permissions.values()) {
    if (capability !== undefined && request.capability !== capability) continue;
    // Prompt tin cậy gắn với nội dung tệp, không liên quan tới policy vừa thay đổi.
    if (request.capability === 'settings.trust') continue;
    denyRequest(state, request);
  }
  prunePermissions(state);
}

export function deleteSessionPermissions(state: PermissionGateState, sessionId: string): void {
  for (const [approvalId, entry] of [...state.permissions.entries()]) {
    if (entry.sessionId !== sessionId || entry.request.capability === 'settings.trust') continue;
    denyRequest(state, entry.request);
    state.permissions.delete(approvalId);
  }
}

export function expireRequest(state: PermissionGateState, request: PermissionPromptRequest): void {
  if (request.status === 'pending') request.status = 'expired';
  const trust = state.trustPrompts.get(request.approvalId);
  if (trust) {
    state.trustPrompts.delete(request.approvalId);
    if (request.capability === 'settings.trust') state.trustOffered.delete(trust.key);
  }
  const waiter = state.permissionWaiters.get(request.approvalId);
  if (waiter) {
    state.permissionWaiters.delete(request.approvalId);
    waiter(
      {
        approvalId: request.approvalId,
        scopeHash: request.scopeHash,
        decision: 'deny',
        resolvedAt: new Date().toISOString(),
      },
      'expired',
    );
  }
}

export function expireStaleRequests(state: PermissionGateState, excludeApprovalId?: string): boolean {
  const now = Date.now();
  let changed = false;
  for (const {request} of state.permissions.values()) {
    if (request.approvalId === excludeApprovalId) continue;
    if (request.status === 'pending' && Date.parse(request.expiresAt) <= now) {
      expireRequest(state, request);
      changed = true;
    }
  }
  return changed;
}

function evictTerminalPermissions(state: PermissionGateState): void {
  for (const [approvalId, entry] of state.permissions) {
    if (state.permissions.size <= MAX_PERMISSION_ENTRIES) break;
    if (entry.request.status === 'pending') continue;
    state.permissions.delete(approvalId);
    state.trustPrompts.delete(approvalId);
  }
}

export function prunePermissions(state: PermissionGateState, excludeApprovalId?: string): void {
  if (state.permissions.size <= MAX_PERMISSION_ENTRIES) return;
  evictTerminalPermissions(state);
  if (state.permissions.size > MAX_PERMISSION_ENTRIES && expireStaleRequests(state, excludeApprovalId)) {
    evictTerminalPermissions(state);
  }
}

export function listPermissions(host: PermissionGateHost, state: PermissionGateState): PermissionPromptRequest[] {
  if (expireStaleRequests(state)) prunePermissions(state);
  const currentSessionId = host.currentSessionId();
  return [...state.permissions.values()]
    .filter(
      entry =>
        entry.request.capability === 'settings.trust' ||
        entry.sessionId === undefined ||
        entry.sessionId === currentSessionId,
    )
    .map(entry => entry.request)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function listPendingPermissions(
  host: PermissionGateHost,
  state: PermissionGateState,
): PermissionPromptRequest[] {
  return listPermissions(host, state).filter(p => p.status === 'pending');
}

export function enqueuePermissionRequest(
  host: PermissionGateHost,
  state: PermissionGateState,
  input: EnqueuePermissionInput,
): PermissionPromptRequest {
  const now = new Date();
  const domainRule =
    input.capability === 'network.connect' &&
    input.alwaysRule?.startsWith('domain:') &&
    DOMAIN_PATTERN.test(input.alwaysRule.slice(7));
  const rule = input.alwaysRule && (domainRule || isSafeAlwaysRule(input.alwaysRule)) ? input.alwaysRule : undefined;
  // Prompt tin cậy settings lưu mã băm nội dung chứ không phải rule, nên vẫn có `always`.
  const bypassesSandbox = input.commandSandbox === 'escape' || input.commandSandbox === 'excluded';
  const offered = (input.decisions ?? ['once', 'session']).filter(
    decision => decision !== 'always' || (!bypassesSandbox && (rule || input.capability === 'settings.trust')),
  );
  const expires = new Date(now.getTime() + (input.ttlMs ?? 300_000));
  const scopeHash = createHash('sha256')
    .update(
      JSON.stringify([
        input.capability,
        input.action,
        input.target,
        ...(input.scopeKey ? [input.scopeKey] : []),
        // Subagent chỉ kế thừa grant phiên `fs.read` từ agent cha (Wave 2 S5a).
        ...(input.subagent && input.capability !== 'fs.read' ? [`subagent:${input.subagent.agentId}`] : []),
      ]),
    )
    .digest('hex');
  const sanitizedTarget = host.ports.sanitizeText(input.target);
  const target = sanitizedTarget.length > 1024 ? `${sanitizedTarget.slice(0, 1023)}…` : sanitizedTarget;
  const sanitizedReviewTarget =
    input.review?.target === undefined ? undefined : host.ports.sanitizeText(input.review.target);
  const req = permissionPromptRequestSchema.parse({
    approvalId: crypto.randomUUID(),
    capability: input.capability,
    action: host.ports.sanitizeText(input.action),
    target: target || (input.target.length > 1024 ? '…' : ''),
    riskLevel: input.riskLevel ?? 'medium',
    reason: host.ports.sanitizeText(input.reason),
    ...(input.commandSandbox ? {commandSandbox: input.commandSandbox} : {}),
    ...(input.review
      ? {
          review: {
            ...(sanitizedReviewTarget === undefined
              ? {}
              : {
                  target:
                    sanitizedReviewTarget.length > 8192
                      ? `${sanitizedReviewTarget.slice(0, 8191)}…`
                      : sanitizedReviewTarget,
                }),
            ...(input.review.cwd === undefined ? {} : {cwd: host.ports.sanitizeText(input.review.cwd).slice(0, 4096)}),
            ...(input.review.justification === undefined
              ? {}
              : {
                  justification: host.ports.sanitizeText(input.review.justification).slice(0, 2048),
                }),
            ...(input.review.arguments === undefined
              ? {}
              : {
                  arguments: host.ports.sanitizeText(input.review.arguments).slice(0, 4096),
                }),
            outsideWorkspace: input.review.outsideWorkspace,
          },
        }
      : {}),
    scopeHash: scopeHash.length >= 8 ? scopeHash : scopeHash.padEnd(8, '_'),
    createdAt: now.toISOString(),
    expiresAt: expires.toISOString(),
    diffPreview: input.diffPreview ? host.ports.sanitizeText(input.diffPreview) : undefined,
    decisions: offered.length ? offered : ['once'],
    ...(rule && offered.includes('always') ? {alwaysRule: host.ports.sanitizeText(rule)} : {}),
    ...(input.subagent
      ? {
          subagent: {
            agentId: input.subagent.agentId,
            agentType: host.ports.sanitizeText(input.subagent.agentType),
            description: host.ports.sanitizeText(input.subagent.description),
          },
        }
      : {}),
    status: state.sessionGrants.has(scopeHash) && offered.includes('session') ? 'approved_session' : 'pending',
  });
  const currentSessionId = host.currentSessionId();
  const entrySessionId = input.capability === 'settings.trust' ? undefined : currentSessionId;
  state.permissions.set(req.approvalId, {request: req, sessionId: entrySessionId});
  prunePermissions(state, req.approvalId);
  const sessionId = currentSessionId ?? '';
  if (req.status === 'pending') {
    // Trì hoãn thông báo tới khi requestPermission gắn xong waiter. Subscriber có thể
    // giải quyết yêu cầu đồng bộ (consumer không giao diện không có bộ hẹn giờ polling).
    queueMicrotask(() => {
      if (req.status !== 'pending') return;
      host.emitReactiveEvent('permission', `${req.action} → ${req.target}`);
      if (req.status === 'pending') host.emitInteraction({type: 'permission.requested', request: req}, sessionId);
    });
  }
  return req;
}

export function resolvePermission(
  host: PermissionGateHost,
  state: PermissionGateState,
  approvalId: string,
  scopeHash: string,
  decision: PermissionResolutionScope,
  addAllowRule: (rule: string) => void,
): PermissionPromptResolution {
  const req = state.permissions.get(approvalId)?.request;
  if (!req) throw new CosmewError('NOT_FOUND');
  if (req.scopeHash !== scopeHash) throw new CosmewError('POLICY');
  if (req.status !== 'pending') throw new CosmewError('POLICY');
  if (Date.parse(req.expiresAt) <= Date.now()) {
    expireRequest(state, req);
    prunePermissions(state);
    host.notifyStateChange();
    throw new CosmewError('POLICY');
  }
  // Chỉ chấp nhận các phương án mà prompt đã đưa ra.
  if (decision !== 'deny' && !req.decisions.includes(decision)) throw new CosmewError('POLICY');
  const trust = state.trustPrompts.get(approvalId);
  if (decision === 'always' && !trust) {
    // Lưu rule Allow (hoặc tên miền cho phép) trước: nếu không lưu được thì không duyệt gì.
    if (!req.alwaysRule) throw new CosmewError('POLICY');
    if (req.capability === 'network.connect' && req.alwaysRule.startsWith('domain:')) {
      const domain = req.alwaysRule.slice(7);
      if (!DOMAIN_PATTERN.test(domain)) throw new CosmewError('POLICY');
      state.settingsPort.addAllowedDomain('local', domain);
    } else {
      if (!isSafeAlwaysRule(req.alwaysRule)) throw new CosmewError('POLICY');
      addAllowRule(req.alwaysRule);
    }
  }
  req.status =
    decision === 'once'
      ? 'approved_once'
      : decision === 'session'
        ? 'approved_session'
        : decision === 'always'
          ? 'approved_always'
          : 'denied';
  if (decision === 'session' && !trust) {
    state.sessionGrants.set(req.scopeHash, req.capability);
  }
  if (trust) {
    state.trustPrompts.delete(approvalId);
    if (decision === 'always' || decision === 'session')
      state.settingsPort.trust(trust.path, trust.hash, decision === 'always');
    host.notifyStateChange();
  }
  const resolution = permissionPromptResolutionSchema.parse({
    approvalId,
    scopeHash,
    decision,
    resolvedAt: new Date().toISOString(),
  });
  const waiter = state.permissionWaiters.get(approvalId);
  if (waiter) {
    state.permissionWaiters.delete(approvalId);
    waiter(resolution);
  }
  prunePermissions(state);
  host.emitReactiveEvent(decision === 'deny' ? 'error' : 'done', `Permission ${req.status}`);
  if (decision === 'deny' && waiter) {
    // Chờ chuỗi microtask của ToolDispatcher.audit() (2 hops) và SandboxProxy.onEvent() (4 hops)
    // hoàn tất ghi tool_audit trước khi đẩy snapshot mới qua Remote IPC.
    scheduleAfterMicrotasks(5, () => host.notifyStateChange());
  }
  return resolution;
}

/**
 * Đóng hộp thoại quyền mà không duyệt tường minh LUÔN từ chối hoặc giữ ở trạng thái chờ an toàn;
 * việc đóng hộp thoại không bao giờ cấp quyền.
 */
export function dismissPermissionDialog(
  host: PermissionGateHost,
  state: PermissionGateState,
  approvalId: string,
): PermissionPromptResolution {
  const req = state.permissions.get(approvalId)?.request;
  if (!req) throw new CosmewError('NOT_FOUND');
  if (req.status === 'pending') {
    return resolvePermission(host, state, approvalId, req.scopeHash, 'deny', () => {});
  }
  return {
    approvalId: req.approvalId,
    scopeHash: req.scopeHash,
    decision: 'deny',
    resolvedAt: new Date().toISOString(),
  };
}

/** Hiện prompt và chờ câu trả lời; chế độ quyền không bao giờ tự động giải quyết. */
export function askPermission(
  host: PermissionGateHost,
  state: PermissionGateState,
  input: EnqueuePermissionInput,
  signal?: AbortSignal,
  onDenialReason?: (reason: PermissionDenialReason) => void,
): Promise<PermissionResolutionScope> {
  if (signal?.aborted) return Promise.resolve('deny');
  const request = enqueuePermissionRequest(host, state, input);
  if (request.status === 'approved_session') return Promise.resolve('session');
  return new Promise(resolve => {
    const settle = (decision: PermissionResolutionScope, denialReason?: PermissionWaiterDenialReason) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (decision === 'deny' && denialReason) onDenialReason?.(denialReason);
      resolve(decision);
    };
    const expire = () => {
      const hadWaiter = state.permissionWaiters.has(request.approvalId);
      expireRequest(state, request);
      prunePermissions(state);
      host.notifyStateChange();
      if (!hadWaiter) settle('deny', 'expired');
    };
    const onAbort = () => {
      if (request.status === 'pending') dismissPermissionDialog(host, state, request.approvalId);
      else expire();
    };
    const timer = setTimeout(expire, Math.max(0, Date.parse(request.expiresAt) - Date.now()));
    signal?.addEventListener('abort', onAbort, {once: true});
    state.permissionWaiters.set(request.approvalId, (resolution, denialReason) =>
      settle(resolution.decision, denialReason),
    );
  });
}
