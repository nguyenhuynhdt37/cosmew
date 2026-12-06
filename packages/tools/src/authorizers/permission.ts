import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import type {PermissionDecision} from '@cosmew/contracts';
import {PROTECTED_STATE_READ_REASON} from '@cosmew/security';
import {
  sandboxConfig,
  type ApprovalDecision,
  type ApprovalRequest,
  type Audit,
  type ToolDispatcherOptions,
} from '../context';
import type {ActiveHookTurnContext, Authorization, PermissionGateway} from './types';

export function readDenialMessage(reason: string): string {
  return reason === PROTECTED_STATE_READ_REASON
    ? 'Cosmew protects its internal files. Use inspect_settings to view a safe summary or /mcp to manage MCP servers.'
    : `Access denied by policy (${reason}).`;
}

/** Shared approval and permission gate preserving PermissionRequest hook and session grant invariants. */
export class PermissionService implements PermissionGateway {
  readonly activeHookContext = new AsyncLocalStorage<ActiveHookTurnContext>();

  constructor(private readonly options: ToolDispatcherOptions) {}

  async requestUserApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<{answer: ApprovalDecision; blockedReason?: string}> {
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
    // Security invariant (AGENTS.md): PermissionRequest hooks NEVER grant approvals; even when a hook
    // outputs "allow", execution proceeds to normal user approval and policy revalidation.
    const answer = await this.options.approve(request, signal, onPromptUnavailable);
    return {answer};
  }

  async permission(
    decision: PermissionDecision,
    request: ApprovalRequest,
    grant: string,
    target: string,
    audit: Audit,
    deniedByPolicy: string,
    deniedByUser: string,
    signal?: AbortSignal,
    allowPrompt = true,
  ): Promise<Authorization> {
    const generation = this.options.grants.generationFor(request.capability);
    const scopeHash = createHash('sha256')
      .update(JSON.stringify([request.capability, grant]))
      .digest('hex');
    audit({target, phase: 'decided', decision: decision.effect, reason: decision.reason, scopeHash});
    if (decision.effect === 'deny')
      return {
        gate: {status: 'denied', code: 'DENIED', content: deniedByPolicy, target},
        denialReason: `denied by policy (${decision.reason})`,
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
    let promptUnavailable = false;
    const {answer, blockedReason} = await this.requestUserApproval(request, signal, () => {
      promptUnavailable = true;
    });
    signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'hook-blocked', scopeHash});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target},
        denialReason: 'blocked by a PermissionRequest hook',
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
    audit({target, phase: 'decided', decision: answer, reason: 'user', scopeHash});
    // Fail closed even if an injected approval adapter returns an unexpected value. `always` was
    // saved as a project rule by the adapter; it authorizes this call like `once` (ADR 0055).
    if (answer !== 'once' && answer !== 'session' && answer !== 'always')
      return {
        gate: {status: 'denied', code: 'DENIED', content: deniedByUser, target},
        denialReason: promptUnavailable ? 'no one to ask in non-interactive mode' : 'declined by you',
        viaSession: false,
        scopeHash,
      };
    if (answer === 'session') this.options.grants.grant(request.capability, grant);
    return {gate: null, viaSession: answer === 'session', scopeHash};
  }
}
