import {permissionRuleDecision} from '@cosmew/contracts';
import {sandboxConfig, type Audit, type ToolDispatcherOptions, type ToolOutput} from '../context/main';
import type {PreparedTool} from '../handlers/types';
import type {Authorization, AuthRuntime, PolicyHandler} from './types';

type PreparedMcp = Extract<PreparedTool, {kind: 'mcp'}>;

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

/** Tool MCP có thể thay đổi trạng thái từ xa. Chế độ plan và agent chỉ đọc không bao giờ gọi chúng. */
export async function authorizeMcp(
  runtime: AuthRuntime,
  tool: string,
  target: string,
  audit: Audit,
  signal?: AbortSignal,
  identity?: string,
  reviewArguments?: string,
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
  return gateway.permission({
    decision: isMcpCallDenied(options, tool, target)
      ? {effect: 'deny', reason: 'mcp-policy'}
      : {effect: 'ask', reason: 'mcp-call'},
    request: {
      tool,
      capability: 'mcp.call',
      target,
      reason: 'mcp-call',
      scopeKey: `mcp:${target}:${identity ?? 'legacy'}`,
      ...(reviewArguments === undefined ? {} : {review: {arguments: reviewArguments}}),
    },
    grant: identity ? `${target}:${identity}` : target,
    target,
    audit,
    deniedByPolicy: 'MCP call denied by policy.',
    deniedByUser: 'The user denied this MCP tool.',
    signal,
  });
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

export const mcpPolicyHandler: PolicyHandler<PreparedMcp> = {
  authorize(runtime, state, prepared) {
    return authorizeMcp(
      runtime,
      state.call.name,
      prepared.target,
      state.audit,
      state.signal,
      prepared.identity,
      prepared.reviewArguments,
    );
  },
  revalidate(runtime, state, prepared, authorization) {
    const denied = revalidateMcp(runtime.options, state.call.name, prepared, authorization.viaSession, state.audit);
    return denied ? state.finish(denied) : null;
  },
  tracksUntrackedCheckpoint: () => true,
};
