import {isSafeAlwaysRule, type SubagentPromptAttribution} from '@cosmew/contracts';
import {APPROVAL_KIND_FOR_REASON} from '@cosmew/security';
import type {ApprovalRequest} from '@cosmew/tools';
import type {WorkspaceRoot} from '@cosmew/workspace';
import {
  buildFallbackPermissionInput,
  buildProcessPermissionInput,
  buildSpecialToolInput,
  buildWritePermissionInput,
  offer,
  type PermissionInput,
} from './approval-reasons';

/**
 * Cách hiển thị yêu cầu quyền tool và runtime cho người dùng. Bản thân quyết định do
 * hộp thoại quyền của client, các rule dự án và chế độ quyền xử lý (ADR 0027/0028).
 */

function buildCapabilityInput(request: ApprovalRequest): PermissionInput {
  // Một bảng duyệt chung cho mọi tool (ADR 0040): lý do từ policy sẽ nêu rõ loại quyền.
  const kind = APPROVAL_KIND_FOR_REASON[request.reason];
  switch (request.capability) {
    case 'settings.read':
      return {
        capability: 'settings.read',
        kind: 'read',
        ruleTool: 'Tool',
        ruleTarget: request.tool,
        requiresApproval: true,
        action: 'View Cosmew settings summary',
        target: request.target,
        reason: 'Shows selected configuration details with sensitive values omitted.',
        riskLevel: 'low',
      };
    case 'agent.state.write':
      return {
        capability: request.capability,
        kind: 'edit',
        ruleTool: 'Tool',
        ruleTarget: request.target,
        action: 'Edit project memory',
        target: request.target,
        reason: 'Saves or deletes durable agent state for this project.',
        riskLevel: 'medium',
        ...offer(null),
      };
    case 'mcp.call': {
      const rule = isSafeAlwaysRule(request.target) ? request.target : null;
      return {
        capability: 'mcp.call',
        kind: 'other',
        ruleTool: 'Mcp',
        ruleTarget: request.target,
        action: `Call ${request.target}`.slice(0, 200),
        target: request.target,
        reason: 'Calls a tool on a user-configured MCP server. The result is untrusted data.',
        riskLevel: 'medium',
        scopeKey: request.scopeKey,
        ...offer(rule),
      };
    }
    case 'network.search':
      return {
        capability: 'network.search',
        kind: 'read',
        ruleTool: 'WebSearch',
        ruleTarget: 'web_search',
        action: 'Search the public web',
        target: request.target,
        reason: 'Sends the query to the configured search provider.',
        scopeKey: request.scopeKey,
        riskLevel: 'low',
      };
    case 'fs.write':
      return buildWritePermissionInput(request, kind);
    case 'process.execute':
      return buildProcessPermissionInput(request, kind);
    default:
      return buildFallbackPermissionInput(request);
  }
}

/** Yêu cầu hộp thoại cho một tool call của Cosmew (đọc bí mật, áp patch, chạy lệnh hoặc nhập terminal). */
export function toolPermissionRequest(request: ApprovalRequest, subagent?: SubagentPromptAttribution): PermissionInput {
  const input = buildSpecialToolInput(request) ?? buildCapabilityInput(request);
  return {
    ...(request.review ? {review: request.review} : {}),
    ...input,
    ...(subagent ? {subagent} : {}),
  };
}

/** Cách một grant theo phiên được liệt kê trong `/permissions`. */
export function grantLabel(grant: {capability: string; target: string}, workspace: WorkspaceRoot): string {
  if (grant.capability === 'process.execute') return commandGrantLabel(grant.target, workspace);
  if (grant.capability === 'fs.write') {
    return grant.target.startsWith('image:')
      ? 'Image write ' + grant.target.slice(6, 18)
      : 'Exact patch ' + grant.target.slice(6, 18);
  }
  if (grant.capability === 'mcp.call') {
    const colon = grant.target.indexOf(':');
    return `MCP ${colon > 0 ? grant.target.slice(0, colon) : grant.target}`;
  }
  if (grant.capability === 'network.connect' || grant.capability === 'network.search') return grant.target;
  const rel = workspace.relativeOf(grant.target);
  return rel.startsWith('..') ? grant.target : rel;
}

/** `$ cmd` (kèm `in dir` khi không ở thư mục gốc) cho một grant lệnh theo phiên. */
function commandGrantLabel(target: string, workspace: WorkspaceRoot): string {
  try {
    const {exec, cwd} = JSON.parse(target) as {exec: string; cwd: string};
    const dir = workspace.relativeOf(cwd);
    const displayExec = exec.length > 200 ? `${exec.slice(0, 199)}…` : exec;
    return `$ ${displayExec}${dir === '.' ? '' : ` (in ${dir})`}`;
  } catch {
    return '$ (command)';
  }
}
