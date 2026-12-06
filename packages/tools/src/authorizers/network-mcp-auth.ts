import {permissionRuleDecision, uiProbeTool, type PermissionDecision} from '@cosmew/contracts';
import {isSensitiveConfigKey} from '@cosmew/security';
import type {ResolvedPath} from '@cosmew/workspace';
import {createHash} from 'node:crypto';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from '../context';
import type {PreparedTool} from '../handlers/types';
import {readTargetDecision, resolveWorkspacePath} from '../working-roots';
import {authorizeRead, revalidateRead} from './fs-auth';
import type {Authorization, AuthRuntime, InvokePolicyState, PolicyHandler} from './types';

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

type PreparedVerificationHttp = Extract<PreparedTool, {kind: 'verification-http'}>;
type PreparedOutput = Extract<PreparedTool, {kind: 'output'}>;
type PreparedWebSearch = Extract<PreparedTool, {kind: 'web-search'}>;
type PreparedWebFetch = Extract<PreparedTool, {kind: 'web-fetch'}>;
type PreparedStateWrite = Extract<PreparedTool, {kind: 'state-write'}>;
type PreparedSettingsRead = Extract<PreparedTool, {kind: 'settings-read'}>;
type PreparedVerificationPlan = Extract<PreparedTool, {kind: 'verification-plan'}>;
type PreparedVerificationQa = Extract<PreparedTool, {kind: 'verification-qa'}>;
type PreparedState = Extract<PreparedTool, {kind: 'state' | 'question'}>;
type PreparedAgent = Extract<PreparedTool, {kind: 'agent'}>;
type PreparedMcp = Extract<PreparedTool, {kind: 'mcp'}>;

async function authorizeWeb(
  runtime: AuthRuntime,
  tool: string,
  url: string,
  search: boolean,
  audit: Audit,
  signal?: AbortSignal,
  query?: string,
): Promise<Authorization> {
  const {options, gateway} = runtime;
  let target: URL;
  try {
    target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error();
  } catch {
    return {
      gate: {
        status: 'denied',
        code: 'DENIED',
        content: 'Only public HTTP(S) URLs without credentials are supported.',
      },
      viaSession: false,
    };
  }
  const origin = target.origin;
  const previewQuery = new URLSearchParams();
  let masked = false;
  for (const [key, value] of target.searchParams) {
    const visible = isSensitiveConfigKey(key) ? '[REDACTED]' : options.redact(value);
    previewQuery.append(key, visible);
    masked ||= visible !== value;
  }
  if (masked) target.search = previewQuery.toString();
  return gateway.permission(
    {effect: 'ask', reason: search ? 'web-search' : 'web-fetch'},
    {
      tool,
      capability: search ? 'network.search' : 'network.connect',
      target: origin,
      reason: search ? 'web-search' : 'web-fetch',
      scopeKey: origin,
      review: {
        target: options.redact(target.href.replaceAll('%5BREDACTED%5D', '[REDACTED]')).slice(0, 8192),
        ...(query === undefined ? {} : {arguments: options.redact(query).slice(0, 4096)}),
      },
    },
    origin,
    origin,
    audit,
    'Web access was denied by policy.',
    'The user denied web access.',
    signal,
  );
}

function isMcpCallDenied(options: ToolDispatcherOptions, tool: string, target: string): boolean {
  if (options.toolPolicy?.(tool) === 'deny') return true;
  if (target !== tool && options.toolPolicy?.(target) === 'deny') return true;
  const rules = options.permissionRules?.();
  if (!rules) return false;
  return (
    permissionRuleDecision(rules, {tool: 'Mcp', target}) === 'deny' ||
    permissionRuleDecision(rules, {tool: 'Tool', target: tool}) === 'deny'
  );
}

/** MCP tools can change remote state. Plan mode and a read-only agent never call them. */
async function authorizeMcp(
  runtime: AuthRuntime,
  tool: string,
  target: string,
  audit: Audit,
  signal?: AbortSignal,
  identity?: string,
  reviewArguments?: string,
  reviewTarget?: string,
): Promise<Authorization> {
  const {options, gateway} = runtime;
  const config = sandboxConfig(options);
  if (options.analysisOnly?.() || config.permissionMode === 'plan' || config.readOnly) {
    audit({target, phase: 'decided', decision: 'deny', reason: 'mcp-read-only'});
    return {
      gate: {
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: 'MCP tools are refused in plan mode and for a read-only agent. Nothing was called.',
        target,
      },
      viaSession: false,
    };
  }
  return gateway.permission(
    isMcpCallDenied(options, tool, target)
      ? {effect: 'deny', reason: 'mcp-policy'}
      : {effect: 'ask', reason: 'mcp-call'},
    {
      tool,
      capability: 'mcp.call',
      target,
      reason: 'mcp-call',
      scopeKey: `mcp:${target}:${identity ?? 'legacy'}`,
      ...(reviewArguments === undefined && reviewTarget === undefined
        ? {}
        : {
            review: {
              ...(reviewArguments === undefined ? {} : {arguments: reviewArguments}),
              ...(reviewTarget === undefined ? {} : {target: reviewTarget}),
            },
          }),
    },
    identity ? `${target}:${identity}` : target,
    target,
    audit,
    'MCP call denied by policy.',
    'The user denied this MCP tool.',
    signal,
  );
}

function revalidateMcp(
  options: ToolDispatcherOptions,
  tool: string,
  prepared: PreparedMcp,
  viaSession: boolean,
  audit: Audit,
): ToolOutput | null {
  const config = sandboxConfig(options);
  if (options.analysisOnly?.() || config.permissionMode === 'plan' || config.readOnly) {
    audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mcp-read-only'});
    return {
      status: 'denied',
      code: 'MODE_RESTRICTED',
      content: 'MCP tools are refused in plan mode and for a read-only agent. Nothing was called.',
      target: prepared.target,
    };
  }
  if (isMcpCallDenied(options, tool, prepared.target)) {
    audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mcp-policy'});
    return {
      status: 'denied',
      code: 'DENIED',
      content: 'MCP call denied by policy.',
      target: prepared.target,
    };
  }
  const grant = prepared.identity ? `${prepared.target}:${prepared.identity}` : prepared.target;
  if (viaSession && !options.grants.has('mcp.call', grant)) {
    audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
    return {
      status: 'denied',
      code: 'DENIED',
      content: 'MCP approval was revoked before execution. Nothing was called.',
      target: prepared.target,
    };
  }
  if (prepared.identity && options.mcp) {
    const mcpWithServers = options.mcp as typeof options.mcp & {
      servers?: () => readonly {name: string; identity: string}[];
    };
    const valid =
      tool === 'mcp_resource'
        ? mcpWithServers.servers
          ? mcpWithServers.servers().some(server => server.identity === prepared.identity)
          : true
        : options.mcp
            .tools()
            .some(spec => spec.name === tool && (!spec.identity || spec.identity === prepared.identity));
    if (!valid) {
      audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mcp-identity-changed'});
      return {
        status: 'denied',
        code: 'DENIED',
        content: 'The MCP server connection changed before execution. Nothing was called.',
        target: prepared.target,
      };
    }
  }
  return null;
}

async function authorizeOutput(
  runtime: AuthRuntime,
  prepared: PreparedOutput,
  audit: Audit,
  signal?: AbortSignal,
): Promise<Authorization> {
  const {options, gateway} = runtime;
  const deny = (): Authorization => {
    audit({target: null, phase: 'decided', decision: 'deny', reason: 'output-context-invalidated'});
    return {
      gate: {
        status: 'denied',
        code: 'DENIED',
        content: 'Output access was invalidated by changed permissions, revoked grants or session/workspace identity.',
      },
      viaSession: false,
    };
  };
  if (!prepared.valid()) return deny();
  const effect = options.outputArchive?.policy?.();
  if (effect && effect !== 'allow') {
    const gate = await gateway.permission(
      {effect, reason: 'tool-output-read'},
      {tool: 'tool_output', capability: 'fs.read', target: 'tool_output', reason: 'tool-output-read'},
      'tool_output',
      'tool_output',
      audit,
      'Output retrieval denied by policy.',
      'Output retrieval denied by user.',
      signal,
    );
    if (gate.gate) return gate;
    if (!prepared.valid()) return deny();
  }

  if (prepared.source.kind === 'read' || prepared.source.kind === 'search') {
    const targetChanged = (): Authorization => {
      audit({target: prepared.source.target, phase: 'decided', decision: 'deny', reason: 'output-source-changed'});
      return {
        gate: {
          status: 'denied',
          code: 'TARGET_CHANGED',
          content:
            'The archived source path changed or became unavailable. Read the source again under current permissions.',
        },
        viaSession: false,
      };
    };
    // The captured canonical target is the authorization identity. Resolving it to another
    // readable file must never substitute that file's permissions for the archived evidence.
    const resolveSource = (): ResolvedPath | undefined => {
      try {
        const file = resolveWorkspacePath(options, prepared.source.target);
        return file.relative === prepared.source.target ? file : undefined;
      } catch {
        return undefined;
      }
    };
    const file = resolveSource();
    if (!file) return targetChanged();
    const initialDecision = readTargetDecision(options, file);
    const authorization = await authorizeRead(options, gateway, 'tool_output', file, audit, signal);
    if (authorization.gate) return authorization;
    if (!prepared.valid()) return deny();
    const again = resolveSource();
    if (!again || again.absolute !== file.absolute || again.kind !== file.kind) return targetChanged();
    const gate = revalidateRead(options, file, authorization.viaSession, audit, true, undefined, initialDecision);
    return {gate, viaSession: authorization.viaSession, sourceRead: {file, decision: initialDecision}};
  }
  if (prepared.source.kind === 'mcp') {
    const identity = prepared.source.identity;
    if (identity && options.mcp) {
      const mcpWithServers = options.mcp as typeof options.mcp & {
        servers?: () => readonly {name: string; identity: string}[];
      };
      const identityValid =
        prepared.source.tool === 'mcp_resource'
          ? mcpWithServers.servers
            ? mcpWithServers.servers().some(server => server.identity === identity)
            : true
          : options.mcp
              .tools()
              .some(tool => tool.name === prepared.source.tool && (!tool.identity || tool.identity === identity));
      if (!identityValid) return deny();
    }
    const authorization = await authorizeMcp(
      runtime,
      prepared.source.tool,
      prepared.source.target,
      audit,
      signal,
      identity,
    );
    if (authorization.gate) return authorization;
    if (!prepared.valid()) return deny();
    return authorization;
  }
  // No command/network replay: the unchanged effective policy and grants bound the captured data.
  audit({target: null, phase: 'decided', decision: 'allow', reason: 'output-current-permission-context'});
  return {gate: null, viaSession: false};
}

function revalidateOutputSource(
  options: ToolDispatcherOptions,
  prepared: PreparedOutput,
  authorization: Authorization,
  audit: Audit,
): ToolOutput | null {
  const source = authorization.sourceRead!;
  let again: ResolvedPath | undefined;
  try {
    again = resolveWorkspacePath(options, prepared.source.target);
  } catch {
    /* Fail closed below. */
  }
  if (
    !again ||
    again.relative !== prepared.source.target ||
    again.absolute !== source.file.absolute ||
    again.kind !== source.file.kind
  ) {
    audit({target: prepared.source.target, phase: 'decided', decision: 'deny', reason: 'output-source-changed'});
    return {
      status: 'denied',
      code: 'TARGET_CHANGED',
      content:
        'The archived source path changed or became unavailable. Read the source again under current permissions.',
    };
  }
  return revalidateRead(options, source.file, authorization.viaSession, audit, true, undefined, source.decision);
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

export const verificationHttpPolicyHandler: PolicyHandler<PreparedVerificationHttp> = {
  async authorize(runtime, state, prepared) {
    const origin = new URL(prepared.url).origin;
    const decision = runtime.observer.verificationNetworkDecision(origin);
    const authorization = await runtime.gateway.permission(
      decision,
      {
        tool: 'verify_http',
        capability: 'network.connect',
        target: origin,
        reason: decision.reason,
        scopeKey: prepared.grantKey,
        review: {target: prepared.review.slice(0, 8192)},
      },
      prepared.grantKey,
      origin,
      state.audit,
      'Loopback verification denied by policy.',
      'Loopback verification declined.',
      state.signal,
    );
    return {...authorization, readDecision: decision};
  },
  prepareExecution(runtime, state, prepared, authorization) {
    const origin = new URL(prepared.url).origin;
    const grant = prepared.grantKey;
    const generation = runtime.options.grants.generationFor('network.connect');
    const revoked = 'approval was revoked or permissions changed';
    state.authorizeNetwork = () => {
      const rule = runtime.observer.probeDenyRule(state.call.name, prepared);
      const decision = runtime.observer.verificationNetworkDecision(origin);
      const allowed =
        !state.liveDenial &&
        !rule &&
        !runtime.observer.verificationRestriction(state.call.name) &&
        decision.effect !== 'deny' &&
        runtime.options.grants.generationFor('network.connect') === generation &&
        (authorization.readDecision?.effect !== 'allow' || decision.effect === 'allow') &&
        (!authorization.viaSession || runtime.options.grants.has('network.connect', grant));
      if (!allowed) state.setLiveDenial(rule);
      return allowed;
    };
    if (!state.authorizeNetwork()) {
      return state.blockProbe(prepared, revoked, state.liveDenial?.rule)!;
    }
    return null;
  },
  tracksUntrackedCheckpoint: prepared => prepared.mutates,
  afterExecute(_runtime, state, prepared, output) {
    if (state.liveDenial) {
      return {
        early: state.blockProbe(
          prepared,
          'approval was revoked or permissions changed',
          state.liveDenial.rule,
          output.code,
        )!,
      };
    }
    return output;
  },
};

export const outputPolicyHandler: PolicyHandler<PreparedOutput> = {
  authorize(runtime, state, prepared) {
    return authorizeOutput(runtime, prepared, state.audit, state.signal);
  },
  revalidate(runtime, state, prepared, authorization) {
    if (!authorization.sourceRead) return null;
    const denied = revalidateOutputSource(runtime.options, prepared, authorization, state.audit);
    return denied ? state.finishAuthorization(prepared, denied) : null;
  },
  prepareExecution(_runtime, state, prepared) {
    if (!prepared.valid()) {
      return state.finish({
        status: 'denied',
        code: 'DENIED',
        content: 'Output permission context changed before retrieval.',
      });
    }
    return null;
  },
};

export const webSearchPolicyHandler: PolicyHandler<PreparedWebSearch> = {
  authorize(runtime, state, prepared) {
    return authorizeWeb(runtime, state.call.name, prepared.target, true, state.audit, state.signal, prepared.query);
  },
};

export const webFetchPolicyHandler: PolicyHandler<PreparedWebFetch> = {
  beforeAuthorize(runtime, state, prepared) {
    prepared.authorize = async (url, fetchSignal) => {
      const gate = await authorizeWeb(runtime, state.call.name, url, false, state.audit, fetchSignal);
      if (gate.gate) return false;
      fetchSignal?.throwIfAborted();
      const route = runtime.resolveRoute(state.call.name);
      return 'handler' in route && route.handler === state.resolvedHandler;
    };
  },
  authorize() {
    return {gate: null, viaSession: false};
  },
};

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
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content: 'Memory edit denied by policy. Nothing was written or deleted.',
          target: prepared.target,
        },
        viaSession: false,
      };
    }
    const generation = runtime.options.grants.generationFor('agent.state.write');
    stateWriteSnapshots.set(state, {generation, policy});
    // Always consult current policy, even after a session approval: project deny rules must win.
    // The adapter resolves normal edit policy without a prompt; untrusted asks.
    state.audit({target: prepared.target, phase: 'decided', decision: 'ask', reason: 'agent-state-edit'});
    const {answer, blockedReason} = await runtime.gateway.requestUserApproval(
      {tool: state.call.name, capability: 'agent.state.write', target: prepared.target, reason: 'agent-state-edit'},
      state.signal,
    );
    state.signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target: prepared.target},
        viaSession: false,
      };
    }
    const postRestriction = stateWriteRestriction(runtime.options);
    if (postRestriction) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'memory-read-only'});
      return {gate: postRestriction, viaSession: false};
    }
    if (runtime.options.grants.generationFor('agent.state.write') !== generation) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'approval-revoked'});
      return {
        gate: {
          status: 'denied',
          code: 'APPROVAL_REVOKED',
          content: 'Permissions changed while approval was pending. No changes were made. Request access again.',
          target: prepared.target,
        },
        viaSession: false,
      };
    }
    const currentPolicy = runtime.options.toolPolicy?.(state.call.name);
    if (currentPolicy === 'deny' || (currentPolicy === 'ask' && policy !== 'ask')) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content: 'Memory edit denied by policy or the user. Nothing was written or deleted.',
          target: prepared.target,
        },
        viaSession: false,
      };
    }
    state.audit({target: prepared.target, phase: 'decided', decision: answer, reason: 'user'});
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
    const authorization = await runtime.gateway.permission(
      decision,
      {tool, capability: 'settings.read', target: section, reason: decision.reason},
      section,
      section,
      state.audit,
      'Settings view denied by the tool policy.',
      'Settings view denied by the user.',
      state.signal,
    );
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

export const verificationPlanPolicyHandler: PolicyHandler<PreparedVerificationPlan> = {
  async authorize(runtime, state) {
    const tool = 'verification_plan';
    const decision: PermissionDecision = {
      effect: runtime.options.toolPolicy?.(tool) ?? 'allow',
      reason: 'verification-plan',
    };
    const authorization = await runtime.gateway.permission(
      decision,
      {tool, capability: 'agent.state.write', target: tool, reason: decision.reason},
      tool,
      tool,
      state.audit,
      'Verification proposals are denied by the tool policy.',
      'Verification proposal permission declined.',
      state.signal,
    );
    return {...authorization, readDecision: decision};
  },
  prepareExecution(runtime, state, _prepared, authorization) {
    const policy = runtime.options.toolPolicy?.(state.call.name);
    if (
      policy === 'deny' ||
      (policy === 'ask' && authorization.readDecision?.effect !== 'ask') ||
      (authorization.viaSession && !runtime.options.grants.has('agent.state.write', state.call.name))
    ) {
      state.audit({target: state.call.name, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return state.finish({status: 'denied', code: 'DENIED', content: 'Verification proposal permission changed.'});
    }
    return null;
  },
};

export const verificationQaPolicyHandler: PolicyHandler<PreparedVerificationQa> = {
  async authorize(runtime, state) {
    const tool = 'verify_qa';
    if (runtime.observer.verificationQaRestricted()) {
      state.audit({target: tool, phase: 'decided', decision: 'deny', reason: 'verification-policy'});
      return {
        gate: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Proactive QA verification is not available in read-only, Plan, or Review mode.',
        },
        viaSession: false,
      };
    }
    const decision: PermissionDecision = {
      effect: runtime.options.toolPolicy?.(tool) ?? 'allow',
      reason: 'verification-qa',
    };
    const authorization = await runtime.gateway.permission(
      decision,
      {tool, capability: 'agent.spawn', target: tool, reason: decision.reason},
      tool,
      tool,
      state.audit,
      'Proactive QA verification is denied by the tool policy.',
      'Proactive QA verification permission declined.',
      state.signal,
    );
    return {...authorization, readDecision: decision};
  },
  prepareExecution(runtime, state, _prepared, authorization) {
    const policy = runtime.options.toolPolicy?.(state.call.name);
    if (
      runtime.observer.verificationQaRestricted() ||
      policy === 'deny' ||
      (policy === 'ask' && authorization.readDecision?.effect !== 'ask') ||
      (authorization.viaSession && !runtime.options.grants.has('agent.spawn', state.call.name))
    ) {
      state.audit({target: state.call.name, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return state.finish({status: 'denied', code: 'DENIED', content: 'Proactive QA verification permission changed.'});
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
        return {
          gate: {
            status: 'denied',
            code: 'DENIED',
            content: `${state.call.name} is denied by policy.`,
            target: prepared.target,
          },
          viaSession: false,
        };
      }
      const grantKey = `${state.call.name}:${prepared.target}`;
      agentAuthSnapshots.set(state, {generation, sessionId, agentPolicy, toolPolicy, grantKey});
      if (agentPolicy === 'ask' || toolPolicy === 'ask') {
        const auth = await runtime.gateway.permission(
          {effect: 'ask', reason: 'subagent'},
          {
            tool: state.call.name,
            capability: 'agent.spawn',
            target: prepared.target,
            reason: 'subagent',
            scopeKey: grantKey,
          },
          grantKey,
          prepared.target,
          state.audit,
          `${state.call.name} is denied by policy.`,
          `${state.call.name} permission declined.`,
          state.signal,
        );
        return auth;
      }
      state.audit({target: prepared.target, phase: 'decided', decision: 'allow', reason: 'subagent'});
      return {gate: null, viaSession: false};
    }
    const restriction = agentMessageRestriction(runtime.options);
    if (restriction) return {gate: restriction, viaSession: false};
    if (agentPolicy === 'deny' || toolPolicy === 'deny') {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'tool-policy'});
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content: 'Subagent messages are denied by policy. Nothing was sent.',
          target: prepared.target,
        },
        viaSession: false,
      };
    }
    const scopeKey = createHash('sha256')
      .update(
        JSON.stringify({
          input: state.call.input,
          sessionId,
          workspace: runtime.options.workspace.root,
        }),
      )
      .digest('hex');
    agentAuthSnapshots.set(state, {generation, sessionId, agentPolicy, toolPolicy, grantKey: scopeKey});
    state.audit({target: prepared.target, phase: 'decided', decision: 'ask', reason: 'subagent-message'});
    const {answer, blockedReason} = await runtime.gateway.requestUserApproval(
      {
        tool: state.call.name,
        capability: 'agent.spawn',
        target: prepared.target,
        reason: 'subagent-message',
        scopeKey,
      },
      state.signal,
    );
    state.signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target: prepared.target},
        viaSession: false,
      };
    }
    if (runtime.options.grants.generationFor('agent.spawn') !== generation) {
      state.audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'approval-revoked'});
      return {
        gate: {
          status: 'denied',
          code: 'APPROVAL_REVOKED',
          content: 'Permissions changed while approval was pending. Nothing was sent.',
          target: prepared.target,
        },
        viaSession: false,
      };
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
    state.audit({target: prepared.target, phase: 'decided', decision: answer, reason: 'user'});
    return {
      gate:
        denied ??
        (changed || !['once', 'session', 'always'].includes(answer)
          ? {
              status: 'denied',
              code: 'DENIED',
              content: 'Subagent message denied or its parent session changed. Nothing was sent.',
            }
          : null),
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

export const mcpPolicyHandler: PolicyHandler<PreparedMcp> = {
  beforeAuthorize(runtime, state, prepared) {
    const uiTool = uiProbeTool(state.call.name);
    const uiSession = uiTool ? runtime.options.sessionId?.() : undefined;
    const uiTracked = !!(uiTool && runtime.observer.isUiTrackedTool(state.call.name));
    state.uiSession = uiSession;
    state.uiTracked = uiTracked;
    state.uiReview = runtime.observer.uiApprovalContext(state.call.name, prepared, uiTracked, uiSession);
  },
  authorize(runtime, state, prepared) {
    return authorizeMcp(
      runtime,
      state.call.name,
      prepared.target,
      state.audit,
      state.signal,
      prepared.identity,
      prepared.reviewArguments,
      state.uiReview?.target,
    );
  },
  revalidate(runtime, state, prepared, authorization) {
    const denied = revalidateMcp(runtime.options, state.call.name, prepared, authorization.viaSession, state.audit);
    if (denied) return state.finishAuthorization(prepared, denied);
    if (state.uiReview?.valid && (state.uiSession !== runtime.options.sessionId?.() || !state.uiReview.valid())) {
      state.audit({target: state.call.name, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return state.finishAuthorization(prepared, {
        status: 'denied',
        code: 'DENIED',
        content: 'The selected UI target changed before execution. Focus the intended target and retry.',
      });
    }
    return null;
  },
  tracksUntrackedCheckpoint: () => true,
  beginExecution(runtime, state, prepared) {
    state.mcpHooks = runtime.observer.beginMcp(
      state.call.name,
      state.call.id,
      state.effectiveInput,
      prepared,
      !!state.uiTracked,
      state.verification,
    );
  },
  finallyExecution(runtime, state, _prepared, output) {
    if (!state.mcpHooks) return;
    const permitted =
      (!!state.verification || !!state.uiTracked) &&
      !state.signal?.aborted &&
      !runtime.observer.verificationRestriction(state.call.name);
    const browserProbe = state.mcpHooks.browser?.(state.verification && permitted ? output : undefined);
    const uiRoute = state.uiTracked && permitted && output ? runtime.resolveRoute(state.call.name) : undefined;
    const uiProbe = state.mcpHooks.ui?.(
      uiRoute &&
        'handler' in uiRoute &&
        uiRoute.handler === state.resolvedHandler &&
        state.uiSession === runtime.options.sessionId?.()
        ? output
        : undefined,
    );
    const probe = browserProbe ?? uiProbe;
    if (state.observation && probe) state.observation.probe = probe;
  },
};
