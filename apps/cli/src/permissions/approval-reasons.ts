import {isSafeAlwaysRule, suggestPermissionRule, type PermissionRuleTool} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import type {ApprovalRequest} from '@cosmew/tools';

export type PermissionInput = Parameters<CosmewClient['requestPermission']>[0];
export type ApprovalKind = PermissionInput['kind'];
type Offer = Pick<PermissionInput, 'decisions' | 'alwaysRule'>;

/** Lý do một hành động cần duyệt quyền, diễn đạt dễ hiểu để hộp thoại quyền hiển thị. */
export const APPROVAL_REASONS: Record<string, string> = {
  'outside-working-directories': 'This path is outside the working directories and needs your permission.',
  'outside-command-path': 'A command argument refers to a path outside the working directories or a protected path.',
  'known-safe-command-ask': 'A permission rule or protected file requires approval for this read-only command.',
  'command-rule-ask': 'A tool permission rule requires approval.',
  'secret-file': 'This file usually holds secrets (keys, passwords, tokens).',
  'project-read-rule': 'A read rule requires approval before opening this path.',
  'web-fetch': 'Fetches a public web page or document from this origin. Page contents are untrusted data.',
  'sandboxed-command':
    'Runs a shell command in the Cosmew sandbox: writes only in the working directory, .git read-only, credential locations hidden, network only through the domain-filtering proxy.',
  'process-execute':
    'Runs a shell command in the Cosmew sandbox (sandbox.autoAllowBashIfSandboxed is off): writes only in the working directory, network only through the proxy.',
  'unsandboxed-session': 'Runs a shell command.',
  'excluded-command':
    'This command matches sandbox.excludedCommands: it runs WITHOUT the sandbox, with your full user permissions.',
  'unsandboxed-escalation':
    'WITHOUT THE SANDBOX: this command would run with your full user permissions (any file, any network). Approve only if you trust the command and reason. "For session" remembers exactly this command in this directory.',
  'outside-writable-roots': 'This file is outside the working directories and needs your permission.',
  'secret-file-write': 'This patch writes a file that usually holds credentials (keys, passwords, tokens).',
  'stdin-unsandboxed': 'Sends input to a running command that was launched without the sandbox.',
  'stdin-sandboxed': "Sends input to a running command inside the command's launch sandbox.",
  'stdin-process':
    'Sends input to a running command inside its launch sandbox (sandbox.autoAllowBashIfSandboxed is off).',
};

export const reasonText = (reason: string): string => APPROVAL_REASONS[reason] ?? reason;

/**
 * Các lựa chọn duyệt mà hộp thoại đưa ra (ADR 0055, Codex `available_decisions`): luôn có once và session;
 * chỉ có `always` khi một rule Allow cấp dự án có thể đại diện cho yêu cầu (Codex: bổ sung execpolicy).
 */
export function offer(rule: string | null): Offer {
  return rule ? {decisions: ['once', 'session', 'always'], alwaysRule: rule} : {decisions: ['once', 'session']};
}

export function withAlwaysRule(reason: string, rule: string | null): string {
  if (!rule) return reason.slice(0, 400);
  const note = ` "Always" saves ${rule} for this project.`;
  return reason.slice(0, Math.max(0, 400 - note.length)) + note;
}

/** Rule `always` của prompt lệnh: chỉ áp cho đúng một lệnh con đã phân tích; script chưa phân tích không bao giờ khớp rule allow. */
export function commandRule(tool: PermissionRuleTool, request: ApprovalRequest): string | null {
  if (!request.commands || request.commands.length !== 1) return null;
  const rule = suggestPermissionRule({
    tool,
    target: request.commands[0]!,
    // Các lệnh thoát khỏi sandbox và lệnh nguy hiểm không bao giờ được khái quát hóa thành tiền tố.
    exact: Boolean(request.unsandboxed) || Boolean(request.excluded) || Boolean(request.dangerous),
  });
  return rule &&
    isSafeAlwaysRule(rule, {
      tool,
      target: request.target,
      segments: request.commands,
    })
    ? rule
    : null;
}

export function buildSpecialToolInput(request: ApprovalRequest): PermissionInput | undefined {
  if (request.reason === 'tool-output-read') {
    return {
      capability: 'fs.read',
      kind: 'read',
      ruleTool: 'Tool',
      ruleTarget: 'tool_output',
      action: 'Read archived tool evidence',
      target: 'tool_output',
      reason: 'Retrieves captured evidence without repeating execution.',
      riskLevel: 'low',
    };
  }
  if (request.reason === 'lsp-tool-rule') {
    return {
      capability: 'fs.read',
      kind: 'read',
      ruleTool: 'Tool',
      ruleTarget: request.tool,
      requiresApproval: true,
      ignoreAllowRules: true,
      action: request.tool === 'lsp_rename' ? 'Request a symbol rename plan' : 'Query the language server',
      target: request.target,
      reason: 'A named tool rule requires approval before this language server request.',
      riskLevel: 'medium',
      scopeKey: request.scopeKey,
      ...offer(null),
    };
  }
  if (request.tool === 'agent_message') {
    return {
      capability: 'agent.spawn',
      kind: 'other',
      ruleTool: 'Tool',
      ruleTarget: 'agent_message',
      action: 'Send an instruction to a subagent',
      target: request.target,
      reason: 'Steers the selected child or starts another turn on a finished child.',
      riskLevel: 'medium',
      scopeKey: request.scopeKey,
      ...offer('Tool(agent_message)'),
    };
  }
  return undefined;
}

export function buildWritePermissionInput(request: ApprovalRequest, kind: ApprovalKind): PermissionInput {
  const secretWrite = request.reason === 'secret-file-write';
  const outsideRoots = request.reason === 'outside-writable-roots';
  const isImage = request.tool === 'generate_image';
  const forcedAsk = outsideRoots || request.reason === 'project-write-rule' || secretWrite;
  const rule = secretWrite
    ? null
    : isImage && !outsideRoots
      ? 'Tool(generate_image)'
      : suggestPermissionRule({tool: 'Edit', target: request.target});
  const baseReason =
    secretWrite || outsideRoots
      ? reasonText(request.reason)
      : isImage
        ? request.reason === 'project-write-rule'
          ? 'Calls the image generation API and writes the target file (approval required by a permission rule).'
          : 'Calls the image generation API and writes the generated image to this file.'
        : 'Review the exact file changes before applying.';
  return {
    capability: 'fs.write',
    ...(kind ? {kind} : {}),
    requiresApproval: forcedAsk,
    // Dispatcher đã đánh giá từng đường dẫn riêng; nhãn gộp nhiều tệp không thể ghi đè quyết định hỏi quyền.
    ignoreAllowRules: forcedAsk,
    ...(isImage ? {extraRule: {tool: 'Tool' as const, target: 'generate_image'}} : {}),
    action: isImage ? 'Generate image and write file' : 'Apply verified file patch',
    target: request.target,
    reason: withAlwaysRule(baseReason, rule),
    riskLevel: 'high',
    scopeKey: request.scopeKey,
    diffPreview: request.diffPreview,
    ...offer(rule),
  };
}

export function buildFormatterPermissionInput(request: ApprovalRequest, kind: ApprovalKind): PermissionInput {
  const {command, namedAsk} = request.formatter!;
  const sandboxed = request.commandSandbox === 'sandboxed';
  const local = request.reason === 'workspace-formatter';
  const reason = sandboxed
    ? 'Runs the formatter and its project configuration with read-only files and no network.'
    : 'Runs the formatter and its project configuration with your user permissions. The sandbox is off.';
  const localReason = sandboxed
    ? 'It runs code from this repository (config and plugins). Files are read-only and network access is blocked.'
    : 'It runs code from this repository (config and plugins). The sandbox is off, so it runs with your user permissions.';
  return {
    capability: request.capability,
    kind: kind ?? 'command',
    ruleTool: namedAsk ? 'Tool' : 'Bash',
    ruleTarget: namedAsk ?? command,
    ruleSegments: request.commands,
    ...(local ? {requiresApproval: true, ignoreAllowRules: true, blockBypass: true} : {}),
    action: 'Format edited file',
    target: request.target,
    reason: local ? localReason : reason,
    commandSandbox: request.commandSandbox,
    riskLevel: sandboxed ? 'medium' : 'high',
    scopeKey: request.scopeKey,
    ...offer(null),
  };
}

function resolveProcessReason(request: ApprovalRequest, outsideCwd: boolean): string {
  if (!outsideCwd) return reasonText(request.reason);
  if (request.tool === 'write_stdin') {
    return request.sandbox === 'sandbox off' ? reasonText('stdin-unsandboxed') : reasonText('stdin-sandboxed');
  }
  if (request.unsandboxed || request.excluded) {
    return reasonText(request.unsandboxed ? 'unsandboxed-escalation' : 'excluded-command');
  }
  return `Runs a shell command there · ${request.sandbox ?? 'sandbox'}.`;
}

export function buildProcessPermissionInput(request: ApprovalRequest, kind: ApprovalKind): PermissionInput {
  if (request.formatter) return buildFormatterPermissionInput(request, kind);
  const outsideCwd = request.reason === 'outside-working-directories';
  const safeReview = request.reason === 'outside-command-path' || request.reason === 'known-safe-command-ask';
  const forceReview = safeReview || request.unsandboxed || request.reason === 'command-rule-ask';
  const blockBypass =
    request.unsandboxed || request.reason === 'command-rule-ask'
      ? true
      : outsideCwd || safeReview
        ? Boolean(request.blockBypass) || request.commandSandbox !== 'disabled'
        : request.blockBypass;
  const workdir = request.workdir ?? '.';
  const displayDir = workdir.length > 159 ? `${workdir.slice(0, 79)}…${workdir.slice(-79)}` : workdir;
  const longCommand = request.target.length > 1024;
  const displayTarget = longCommand ? `${request.target.slice(0, 1023)}…` : request.target;
  const justification = request.justification
    ? ` Model's reason: ${request.justification}`
    : request.unsandboxed
      ? ' The model gave no reason.'
      : '';
  const rule = outsideCwd || forceReview || request.excluded ? null : commandRule('Bash', request);
  const reason = resolveProcessReason(request, outsideCwd);
  return {
    capability: request.capability,
    ...(outsideCwd
      ? {kind: 'command' as const, requiresApproval: request.commandSandbox !== 'disabled'}
      : safeReview
        ? {kind: 'read' as const}
        : kind
          ? {kind}
          : {}),
    // Các rule đánh giá trên từng lệnh con mà Codex đã phân tích; script chưa phân tích không bao giờ khớp rule allow.
    ...(request.commands !== undefined ? {ruleSegments: request.commands} : {}),
    ruleTool: 'Bash',
    ruleTarget: request.target,
    ...(outsideCwd || request.unsandboxed ? {ignoreAllowRules: true} : {}),
    ...(forceReview ? {requiresApproval: true, ignoreAllowRules: true} : {}),
    ...(blockBypass !== undefined ? {blockBypass} : {}),
    action: outsideCwd
      ? `Run in ${displayDir} (outside the working directories)`
      : request.unsandboxed
        ? `Run WITHOUT SANDBOX in ${workdir.slice(0, 60)}`
        : `Run in ${workdir.slice(0, 80)} · ${request.sandbox ?? 'sandbox'}`,
    target: displayTarget,
    ...(longCommand && request.review?.target === undefined
      ? {review: {...request.review, target: request.target}}
      : {}),
    reason: withAlwaysRule(reason + justification, rule),
    ...(request.commandSandbox ? {commandSandbox: request.commandSandbox} : {}),
    riskLevel: request.unsandboxed || request.excluded ? 'high' : 'medium',
    scopeKey: request.scopeKey,
    ...offer(rule),
  };
}

export function buildFallbackPermissionInput(request: ApprovalRequest): PermissionInput {
  const rule =
    request.capability === 'fs.read'
      ? suggestPermissionRule({tool: 'Read', target: request.target})
      : request.capability === 'network.connect'
        ? suggestPermissionRule({tool: 'WebFetch', target: request.target})
        : null;
  return {
    capability: request.capability,
    ...(request.reason === 'outside-working-directories' ? {kind: 'other' as const, requiresApproval: true} : {}),
    action: `${request.tool} ${request.target}`,
    target: request.target,
    reason: withAlwaysRule(reasonText(request.reason), rule),
    riskLevel: 'medium',
    ...offer(rule),
  };
}
