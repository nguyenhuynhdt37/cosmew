import type {PermissionDecision} from '@cosmew/contracts';
import {createHash} from 'node:crypto';
import {sandboxConfig, type ToolDispatcherOptions, type ToolOutput} from '../context/main';
import type {PreparedTool} from '../handlers/types';
import type {Authorization, InvokePolicyState, PolicyHandler} from './types';

type PreparedStateWrite = Extract<PreparedTool, {kind: 'state-write'}>;
type PreparedSettingsRead = Extract<PreparedTool, {kind: 'settings-read'}>;
type PreparedState = Extract<PreparedTool, {kind: 'state' | 'question'}>;
type PreparedAgent = Extract<PreparedTool, {kind: 'agent'}>;

const stateWriteSnapshots = new WeakMap<InvokePolicyState, {generation: number; policy?: 'allow' | 'ask' | 'deny'}>();
const agentAuthSnapshots = new WeakMap<
  InvokePolicyState,
  {
    generation: number;
    sessionId: string | undefined;
    agentPolicy?: 'allow' | 'ask' | 'deny';
    toolPolicy?: 'allow' | 'ask' | 'deny';
    grantKey?: string;
  }
>();

const isAgentToolDenied = (options: ToolDispatcherOptions, toolName: string): boolean =>
  options.toolPolicy?.('agent') === 'deny' || options.toolPolicy?.(toolName) === 'deny';

function denyGate(code: string, content: string, target?: string): Authorization {
  return {
    gate: {status: 'denied', code, content, ...(target !== undefined ? {target} : {})},
    viaSession: false,
  };
}

function stateWriteRestriction(options: ToolDispatcherOptions): ToolOutput | null {
  const analysis = options.analysisOnly?.();
  const config = sandboxConfig(options);
  if (!analysis && config.permissionMode !== 'plan' && !config.readOnly) return null;
  return {
    status: 'denied',
    code: 'MODE_RESTRICTED',
    content: `Memory write/delete is refused in ${analysis ? 'Plan/Review (analysis-only) mode' : config.permissionMode === 'plan' ? 'plan permission mode' : 'a read-only subagent'}. Nothing was written or deleted.`,
  };
}

function agentMessageRestriction(options: ToolDispatcherOptions): ToolOutput | null {
  const config = sandboxConfig(options);
  if (!options.analysisOnly?.() && config.permissionMode !== 'plan' && !config.readOnly) return null;
  return {
    status: 'denied',
    code: 'MODE_RESTRICTED',
    content: 'Subagent messages are refused in Plan/Review or read-only mode. Nothing was sent.',
  };
}

export const stateWritePolicyHandler: PolicyHandler<PreparedStateWrite> = {
  async authorize(runtime, state, prepared) {
    const restriction = stateWriteRestriction(runtime.options);
    if (restriction) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'memory-read-only'});
      return {gate: restriction, viaSession: false};
    }
    const policy = runtime.options.toolPolicy?.(state.call.name);
    if (policy === 'deny') {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'tool-policy'});
      return denyGate('DENIED', 'Memory edit denied by policy. Nothing was written or deleted.', prepared.target);
    }
    const generation = runtime.options.grants.generationFor('agent.state.write');
    stateWriteSnapshots.set(state, {generation, policy});
    // Luôn kiểm tra policy hiện hành kể cả sau khi đã duyệt theo phiên: rule deny của dự án phải thắng.
    // Adapter giải quyết policy sửa thường không cần hỏi; trường hợp không tin cậy sẽ hỏi.
    state.audit({target: prepared.target, phase: 'decided', decision: 'ask', reason: 'agent-state-edit'});
    const {answer, blockedReason, denialReason} = await runtime.gateway.requestUserApproval(
      {tool: state.call.name, capability: 'agent.state.write', target: prepared.target, reason: 'agent-state-edit'},
      state.signal,
    );
    state.signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return denyGate('HOOK_BLOCKED', blockedReason, prepared.target);
    }
    const postRestriction = stateWriteRestriction(runtime.options);
    if (postRestriction) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'memory-read-only'});
      return {gate: postRestriction, viaSession: false};
    }
    if (runtime.options.grants.generationFor('agent.state.write') !== generation) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'approval-revoked'});
      return denyGate(
        'APPROVAL_REVOKED',
        'Permissions changed while approval was pending. No changes were made. Request access again.',
        prepared.target,
      );
    }
    const currentPolicy = runtime.options.toolPolicy?.(state.call.name);
    if (currentPolicy === 'deny' || (currentPolicy === 'ask' && policy !== 'ask')) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return denyGate(
        'DENIED',
        'Memory edit denied by policy or the user. Nothing was written or deleted.',
        prepared.target,
      );
    }
    state.audit({
      target: prepared.target,
      phase: 'decided',
      decision: answer,
      reason: answer === 'deny' ? (denialReason ?? 'user') : 'user',
    });
    return {
      gate: ['once', 'session', 'always'].includes(answer)
        ? null
        : {
            status: 'denied',
            code: 'DENIED',
            content: 'Memory edit denied by policy or the user. Nothing was written or deleted.',
          },
      viaSession: false,
    };
  },
  prepareExecution(runtime, state) {
    const denied = stateWriteRestriction(runtime.options);
    if (denied) return state.finish(denied);
    const snapshot = stateWriteSnapshots.get(state);
    const currentPolicy = runtime.options.toolPolicy?.(state.call.name);
    if (currentPolicy === 'deny' || (snapshot && currentPolicy === 'ask' && snapshot.policy !== 'ask')) {
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: 'Memory edit denied by policy. Nothing was written or deleted.',
      });
    }
    if (snapshot && runtime.options.grants.generationFor('agent.state.write') !== snapshot.generation) {
      return state.finish({
        status: 'denied',
        code: 'APPROVAL_REVOKED',
        content: 'Permissions changed before execution. No changes were made. Request access again.',
      });
    }
    return null;
  },
};

export const settingsReadPolicyHandler: PolicyHandler<PreparedSettingsRead> = {
  async authorize(runtime, state, prepared) {
    const tool = state.call.name;
    const section = prepared.section;
    const decision: PermissionDecision = {
      effect: runtime.options.toolPolicy?.(tool) ?? 'allow',
      reason: 'settings-view',
    };
    const authorization = await runtime.gateway.permission({
      decision,
      request: {tool, capability: 'settings.read', target: section, reason: decision.reason},
      grant: section,
      target: section,
      audit: state.audit,
      deniedByPolicy: 'Settings view denied by the tool policy.',
      deniedByUser: 'Settings view denied by the user.',
      signal: state.signal,
    });
    return {...authorization, readDecision: decision};
  },
  prepareExecution(runtime, state, prepared, authorization) {
    const current = runtime.options.toolPolicy?.(state.call.name);
    if (
      current === 'deny' ||
      (current === 'ask' && authorization.readDecision?.effect !== 'ask') ||
      (authorization.viaSession && !runtime.options.grants.has('settings.read', prepared.section))
    ) {
      state.audit({target: prepared.section, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: 'Settings view access changed before execution.',
      });
    }
    return null;
  },
};

export const statePolicyHandler: PolicyHandler<PreparedState> = {
  authorize(_runtime, state, prepared) {
    state.audit({
      target: null,
      phase: 'decided',
      decision: 'allow',
      reason: prepared.kind === 'state' ? 'agent-state' : 'user-input',
    });
    return {gate: null, viaSession: false};
  },
};

export const agentPolicyHandler: PolicyHandler<PreparedAgent> = {
  async authorize(runtime, state, prepared) {
    const sessionId = runtime.options.sessionId?.();
    const agentPolicy = runtime.options.toolPolicy?.('agent');
    const toolPolicy = runtime.options.toolPolicy?.(state.call.name);
    const generation = runtime.options.grants.generationFor('agent.spawn');
    if (state.call.name !== 'agent_message') {
      if (isAgentToolDenied(runtime.options, state.call.name)) {
        state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'tool-policy'});
        return denyGate('DENIED', `${state.call.name} is denied by policy.`, prepared.target);
      }
      const grantKey = `${state.call.name}:${prepared.target}`;
      agentAuthSnapshots.set(state, {generation, sessionId, agentPolicy, toolPolicy, grantKey});
      if (agentPolicy === 'ask' || toolPolicy === 'ask') {
        return runtime.gateway.permission({
          decision: {effect: 'ask', reason: 'subagent'},
          request: {
            tool: state.call.name,
            capability: 'agent.spawn',
            target: prepared.target,
            reason: 'subagent',
            scopeKey: grantKey,
          },
          grant: grantKey,
          target: prepared.target,
          audit: state.audit,
          deniedByPolicy: `${state.call.name} is denied by policy.`,
          deniedByUser: `${state.call.name} permission declined.`,
          signal: state.signal,
        });
      }
      state.audit({target: prepared.target, phase: 'decided', decision: 'allow', reason: 'subagent'});
      return {gate: null, viaSession: false};
    }
    const restriction = agentMessageRestriction(runtime.options);
    if (restriction) return {gate: restriction, viaSession: false};
    if (agentPolicy === 'deny' || toolPolicy === 'deny') {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'tool-policy'});
      return denyGate('DENIED', 'Subagent messages are denied by policy. Nothing was sent.', prepared.target);
    }
    const scopeKey = createHash('sha256')
      .update(JSON.stringify({input: state.call.input, sessionId, workspace: runtime.options.workspace.root}))
      .digest('hex');
    agentAuthSnapshots.set(state, {generation, sessionId, agentPolicy, toolPolicy, grantKey: scopeKey});
    state.audit({target: prepared.target, phase: 'decided', decision: 'ask', reason: 'subagent-message'});
    const {answer, blockedReason, denialReason} = await runtime.gateway.requestUserApproval(
      {tool: state.call.name, capability: 'agent.spawn', target: prepared.target, reason: 'subagent-message', scopeKey},
      state.signal,
    );
    state.signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return denyGate('HOOK_BLOCKED', blockedReason, prepared.target);
    }
    if (runtime.options.grants.generationFor('agent.spawn') !== generation) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'approval-revoked'});
      return denyGate(
        'APPROVAL_REVOKED',
        'Permissions changed while approval was pending. Nothing was sent.',
        prepared.target,
      );
    }
    const currentAgentPolicy = runtime.options.toolPolicy?.('agent');
    const currentMessagePolicy = runtime.options.toolPolicy?.('agent_message');
    const changed =
      sessionId !== runtime.options.sessionId?.() ||
      currentAgentPolicy === 'deny' ||
      currentMessagePolicy === 'deny' ||
      (currentAgentPolicy === 'ask' && agentPolicy !== 'ask') ||
      (currentMessagePolicy === 'ask' && toolPolicy !== 'ask');
    const denied = agentMessageRestriction(runtime.options);
    if (denied) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mode-restricted'});
      return {gate: denied, viaSession: false};
    }
    if (changed) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content: 'Subagent message denied or its parent session changed. Nothing was sent.',
        },
        viaSession: false,
      };
    }
    state.audit({
      target: prepared.target,
      phase: 'decided',
      decision: answer,
      reason: answer === 'deny' ? (denialReason ?? 'user') : 'user',
    });
    return {
      gate: !['once', 'session', 'always'].includes(answer)
        ? {
            status: 'denied',
            code: 'DENIED',
            content: 'Subagent message denied or its parent session changed. Nothing was sent.',
          }
        : null,
      viaSession: false,
    };
  },
  prepareExecution(runtime, state, _prepared, authorization) {
    if (isAgentToolDenied(runtime.options, state.call.name)) {
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: `${state.call.name} is denied by policy.`,
      });
    }
    const snapshot = agentAuthSnapshots.get(state);
    if (snapshot) {
      const currentAgentPolicy = runtime.options.toolPolicy?.('agent');
      const currentToolPolicy = runtime.options.toolPolicy?.(state.call.name);
      if (
        snapshot.sessionId !== runtime.options.sessionId?.() ||
        (currentAgentPolicy === 'ask' && snapshot.agentPolicy !== 'ask') ||
        (currentToolPolicy === 'ask' && snapshot.toolPolicy !== 'ask') ||
        (authorization.viaSession && snapshot.grantKey && !runtime.options.grants.has('agent.spawn', snapshot.grantKey))
      ) {
        return state.finish({
          status: 'denied',
          code: 'DENIED',
          content: `${state.call.name} permission or session changed before execution.`,
        });
      }
      if (runtime.options.grants.generationFor('agent.spawn') !== snapshot.generation) {
        return state.finish({
          status: 'denied',
          code: 'APPROVAL_REVOKED',
          content: 'Permissions changed before execution. Request access again.',
        });
      }
    }
    if (state.call.name !== 'agent_message') return null;
    const denied = agentMessageRestriction(runtime.options);
    return denied ? state.finish(denied) : null;
  },
  tracksUntrackedCheckpoint: () => true,
};
