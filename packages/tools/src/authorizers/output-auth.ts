import type {ResolvedPath} from '@cosmew/workspace';
import type {Audit, ToolDispatcherOptions, ToolOutput} from '../context/types';
import type {PreparedTool} from '../handlers/types';
import {readTargetDecision, resolveWorkspacePath} from '../working-roots';
import {authorizeRead, revalidateRead} from './fs-read-auth';
import {authorizeMcp} from './mcp-auth';
import type {Authorization, AuthRuntime, PolicyHandler} from './types';

type PreparedOutput = Extract<PreparedTool, {kind: 'output'}>;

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
    const gate = await gateway.permission({
      decision: {effect, reason: 'tool-output-read'},
      request: {tool: 'tool_output', capability: 'fs.read', target: 'tool_output', reason: 'tool-output-read'},
      grant: 'tool_output',
      target: 'tool_output',
      audit,
      deniedByPolicy: 'Output retrieval denied by policy.',
      deniedByUser: 'Output retrieval denied by user.',
      signal,
    });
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
    // Đích chuẩn hoá đã ghi nhận là định danh phân quyền. Phân giải sang một tệp đọc được khác
    // không bao giờ được thay thế quyền của tệp đó cho bằng chứng đã lưu trữ.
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
    const authorization = await authorizeRead({options, gateway, tool: 'tool_output', file, audit, signal});
    if (authorization.gate) return authorization;
    if (!prepared.valid()) return deny();
    const again = resolveSource();
    if (!again || again.absolute !== file.absolute || again.kind !== file.kind) return targetChanged();
    const gate = revalidateRead({
      options,
      file,
      viaSession: authorization.viaSession,
      audit,
      allowPrompt: true,
      authorizedDecision: initialDecision,
    });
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
  // Không chạy lại lệnh/mạng: policy hiệu lực và grant không đổi gắn chặt dữ liệu đã thu.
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
    /* Đóng an toàn (fail closed) ở phía dưới. */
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
  return revalidateRead({
    options,
    file: source.file,
    viaSession: authorization.viaSession,
    audit,
    allowPrompt: true,
    authorizedDecision: source.decision,
  });
}

export const outputPolicyHandler: PolicyHandler<PreparedOutput> = {
  authorize(runtime, state, prepared) {
    return authorizeOutput(runtime, prepared, state.audit, state.signal);
  },
  revalidate(runtime, state, prepared, authorization) {
    if (!authorization.sourceRead) return null;
    const denied = revalidateOutputSource(runtime.options, prepared, authorization, state.audit);
    return denied ? state.finish(denied) : null;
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
