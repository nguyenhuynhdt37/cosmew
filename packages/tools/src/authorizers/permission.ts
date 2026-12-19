import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {PROTECTED_STATE_READ_REASON} from '@cosmew/security';
import {
  sandboxConfig,
  type ApprovalDecision,
  type ApprovalDenialReason,
  type ApprovalRequest,
  type ToolDispatcherOptions,
} from '../context/main';
import type {ActiveHookTurnContext, Authorization, PermissionCheckParams, PermissionGateway} from './types';

export function readDenialMessage(reason: string): string {
  return reason === PROTECTED_STATE_READ_REASON
    ? 'Cosmew protects its internal files. Use inspect_settings to view a safe summary or /mcp to manage MCP servers.'
    : `Access denied by policy (${reason}).`;
}

/** Cổng duyệt và kiểm quyền dùng chung bảo toàn bất biến của hook PermissionRequest và session grant. */
export class PermissionService implements PermissionGateway {
  readonly activeHookContext = new AsyncLocalStorage<ActiveHookTurnContext>();

  constructor(private readonly options: ToolDispatcherOptions) {}

  async requestUserApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<{answer: ApprovalDecision; blockedReason?: string; denialReason?: ApprovalDenialReason}> {
    const ctx = this.activeHookContext.getStore();
    if (ctx?.enabled && this.options.hooks) {
      const permOutcome = await this.options.hooks.run(
        {
          event: 'PermissionRequest',
          sessionId: this.options.sessionId?.(),
          turnId: this.options.turnId?.(),
          cwd: this.options.workspace.root,
          permissionMode: sandboxConfig(this.options).permissionMode,
          toolName: ctx.toolName,
          toolUseId: ctx.toolUseId,
          toolInput: ctx.getHookInput(),
          permissionReason: request.reason,
          permissionTarget: request.target,
        },
        signal,
      );
      for (const ev of permOutcome.events) ctx.onEvent?.(ev);
      if (permOutcome.action === 'block') {
        return {
          answer: 'deny',
          blockedReason:
            permOutcome.reason || `Permission request for ${ctx.toolName} was denied by a PermissionRequest hook.`,
        };
      }
      if (permOutcome.additionalContext) ctx.addPermissionContext(permOutcome.additionalContext);
    }
    // Bất biến bảo mật (AGENTS.md): hook PermissionRequest KHÔNG BAO GIỜ tự cấp duyệt; ngay cả khi hook
    // trả về "allow", luồng vẫn đi tiếp tới bước người dùng duyệt và tái xác thực policy.
    let denialReason: ApprovalDenialReason | undefined;
    const answer = await this.options.approve(
      request,
      signal,
      () => {
        denialReason ??= 'prompt-unavailable';
        onPromptUnavailable?.();
      },
      reason => {
        denialReason = reason;
      },
    );
    return {answer, ...(answer === 'deny' && denialReason ? {denialReason} : {})};
  }

  async permission(params: PermissionCheckParams): Promise<Authorization> {
    const {decision, request, grant, target, audit, deniedByPolicy, deniedByUser, signal, allowPrompt = true} = params;
    const generation = this.options.grants.generationFor(request.capability);
    const scopeHash = createHash('sha256')
      .update(JSON.stringify([request.capability, grant]))
      .digest('hex');
    audit({target, phase: 'decided', decision: decision.effect, reason: decision.reason, scopeHash});
    if (decision.effect === 'deny')
      return {
        gate: {status: 'denied', code: 'DENIED', content: deniedByPolicy, target},
        viaSession: false,
        scopeHash,
      };
    if (decision.effect === 'allow') return {gate: null, viaSession: false, scopeHash};
    if (this.options.grants.has(request.capability, grant)) return {gate: null, viaSession: true, scopeHash};
    if (!allowPrompt)
      return {
        gate: {
          status: 'denied',
          code: 'APPROVAL_REQUIRED',
          content: 'Automatic instruction loading requires an existing permission grant.',
          target,
        },
        viaSession: false,
        scopeHash,
      };
    const {answer, blockedReason, denialReason} = await this.requestUserApproval(request, signal);
    signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'hook-blocked', scopeHash});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target},
        viaSession: false,
        scopeHash,
      };
    }
    if (this.options.grants.generationFor(request.capability) !== generation) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'approval-revoked', scopeHash});
      return {
        gate: {
          status: 'denied',
          code: 'APPROVAL_REVOKED',
          content: 'Permissions changed while approval was pending. No changes were made. Request access again.',
          target,
        },
        viaSession: false,
        scopeHash,
      };
    }
    audit({
      target,
      phase: 'decided',
      decision: answer,
      reason: answer === 'deny' ? (denialReason ?? 'user') : 'user',
      scopeHash,
    });
    // Đóng an toàn ngay cả khi approval adapter được tiêm trả về giá trị lạ. `always` đã được adapter
    // lưu thành rule dự án; nó cấp quyền cho lệnh gọi hiện tại tương đương `once` (ADR 0055).
    if (answer !== 'once' && answer !== 'session' && answer !== 'always')
      return {
        gate: {status: 'denied', code: 'DENIED', content: deniedByUser, target},
        viaSession: false,
        scopeHash,
      };
    if (answer === 'session') this.options.grants.grant(request.capability, grant);
    return {gate: null, viaSession: answer === 'session', scopeHash};
  }
}
