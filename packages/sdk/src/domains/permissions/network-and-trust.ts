import {
  COMMAND_RULE_TOOLS,
  CosmewError,
  domainAllowed,
  permissionModeDecision,
  permissionRuleDecision,
  type PermissionKind,
  type PermissionResolutionScope,
  type PermissionRuleEffect,
  type PermissionRuleSet,
  type PermissionRuleTool,
} from '@cosmew/contracts';
import {askPermission, enqueuePermissionRequest, expireStaleRequests, prunePermissions} from './prompt-queue';
import {permissionRules, workspaceRelative} from './settings-and-rules';
import {
  NETWORK_ANSWER_TTL_MS,
  PLAN_REFUSED_KINDS,
  strongest,
  type PermissionDenialReason,
  type PermissionGateHost,
  type PermissionGateState,
  type RequestPermissionInput,
} from './types';

/** Bật hoặc giữ lại các tool workspace cho client này (TUI bật sau khi người dùng đồng ý tin cậy thư mục). */
export function setToolsEnabled(host: PermissionGateHost, state: PermissionGateState, enabled: boolean): void {
  if (!enabled) {
    host.cancelPlanApproval();
    state.workspacePrepAbort?.abort();
    state.workspacePrepAbort = null;
    state.workspacePrep = null;
  }
  state.toolsAllowed = enabled;
  if (enabled && host.ports.prepareWorkspace && !state.workspacePrep) {
    const controller = new AbortController();
    state.workspacePrepAbort = controller;
    const prep = Promise.resolve()
      .then(() =>
        host.ports.prepareWorkspace!(controller.signal, () => {
          if (!controller.signal.aborted && state.toolsAllowed) host.notifyStateChange();
        }),
      )
      .catch(() => undefined);
    state.workspacePrep = prep;
  }
  host.notifyStateChange();
  if (enabled) reviewSettingsTrust(host, state);
}

export async function awaitWorkspacePrep(state: PermissionGateState, signal: AbortSignal): Promise<void> {
  if (!state.toolsAllowed || !state.workspacePrep) return;
  const prep = state.workspacePrep;
  if (signal.aborted) throw new CosmewError('CANCELLED');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(new CosmewError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    prep.then(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Cho biết workspace chuẩn hoá này đã nhận đồng thuận thư mục tương tác bền vững hay chưa. */
export function workspaceTrusted(host: PermissionGateHost): boolean {
  return host.ports.settings.read().trustedWorkspaces?.includes(host.ports.workspace) ?? false;
}

/** Lưu bền vững đồng thuận thư mục tường minh và bật các tool workspace cho lần khởi chạy này. */
export function trustWorkspace(host: PermissionGateHost, state: PermissionGateState): void {
  const workspace = host.ports.workspace;
  host.ports.settings.update(settings => {
    const trusted = new Set(settings.trustedWorkspaces ?? []);
    trusted.add(workspace);
    settings.trustedWorkspaces = [...trusted].sort();
  });
  setToolsEnabled(host, state, true);
}

/** Phê duyệt tệp settings repository đang chờ sau khi người dùng rà soát (`/permissions`). */
export function approvePendingSettings(
  host: PermissionGateHost,
  state: PermissionGateState,
  path: string,
  persist: boolean,
): void {
  const pending = state.settingsPort.snapshot().pendingTrust.find(entry => entry.path === path);
  if (!pending) throw new CosmewError('NOT_FOUND');
  state.settingsPort.trust(pending.path, pending.hash, persist);
  host.notifyStateChange();
}

/**
 * Đề nghị duyệt mọi tệp settings repository có nội dung nới quyền, mỗi lần một bản nội dung khớp chính xác (ADR 0061).
 */
export function reviewSettingsTrust(host: PermissionGateHost, state: PermissionGateState): void {
  if (!state.toolsAllowed || !state.trustPromptsEnabled) return;
  if (expireStaleRequests(state)) prunePermissions(state);
  for (const pending of state.settingsPort.snapshot().pendingTrust) {
    const key = `${pending.path}\0${pending.hash}`;
    if (state.trustOffered.has(key)) continue;
    state.trustOffered.add(key);
    const grants = pending.grants.join('; ');
    const request = enqueuePermissionRequest(host, state, {
      capability: 'settings.trust',
      action: `Trust repository ${pending.scope} settings`,
      target: pending.path,
      reason: `Repository settings are untrusted until you approve them. This file would: ${grants}`.slice(0, 400),
      review: {arguments: pending.grants.join('\n')},
      riskLevel: 'high',
      scopeKey: `settings:${pending.hash}`,
      decisions: ['session', 'always'],
    });
    state.trustPrompts.set(request.approvalId, {path: pending.path, hash: pending.hash, key});
  }
}

const DEFAULT_PERMISSION_KINDS: Record<string, PermissionKind> = {
  'fs.read': 'secret',
  'fs.write': 'edit',
  'process.execute': 'command',
  'network.connect': 'network',
};

const DEFAULT_RULE_TOOLS: Record<string, PermissionRuleTool> = {
  'process.execute': 'Bash',
  'fs.write': 'Edit',
  'fs.read': 'Read',
  'network.connect': 'WebFetch',
  'network.search': 'WebSearch',
  'mcp.call': 'Mcp',
};

function evaluateRequestRule(
  host: PermissionGateHost,
  rules: PermissionRuleSet,
  input: RequestPermissionInput,
  tool: PermissionRuleTool,
  commandRule: boolean,
): PermissionRuleEffect | undefined {
  const {ruleTarget, ruleSegments, extraRule, ignoreAllowRules} = input;
  // Rule cho phép chỉ xét đối tượng có cấu trúc (lệnh thật hoặc đường dẫn thật), không xét nhãn hiển thị.
  const judged: PermissionRuleSet = ignoreAllowRules ? {allow: [], ask: rules.ask, deny: rules.deny} : rules;
  const target =
    ruleTarget === null || (tool === 'Tool' && ruleTarget === undefined) ? null : (ruleTarget ?? input.target);
  const relative = (value: string, ruleNamespace: PermissionRuleTool) =>
    ruleNamespace === 'Read' || ruleNamespace === 'Edit' ? workspaceRelative(host, value) : value;
  let ruled: PermissionRuleEffect | undefined;
  if (target !== null) {
    ruled = permissionRuleDecision(judged, {
      tool,
      target: relative(target, tool),
      ...(commandRule && ruleSegments !== undefined ? {segments: ruleSegments} : {}),
    });
  } else {
    // Mặc định đóng chặt: rule deny/ask vẫn áp lên chuỗi tốt nhất hiện có, và yêu cầu không xác minh được
    // không bao giờ lọt qua rule deny/ask của tool nhờ chế độ thoáng như bypass.
    ruled =
      permissionRuleDecision(
        {allow: [], ask: rules.ask, deny: rules.deny},
        {tool, target: relative(input.target, tool)},
      ) ??
      ([...rules.deny, ...rules.ask].some(rule => rule === tool || rule.startsWith(tool + '(')) ? 'ask' : undefined);
  }
  // Rule lưu trước khi có `WebSearch` gọi tên tool là `Tool(web_search)`; chúng vẫn tiếp tục hoạt động.
  if (input.capability === 'network.search' && target !== null) {
    ruled = strongest(ruled, permissionRuleDecision(judged, {tool: 'Tool', target: 'web_search'}));
  }
  if (extraRule) {
    ruled = strongest(
      ruled,
      permissionRuleDecision(judged, {tool: extraRule.tool, target: relative(extraRule.target, extraRule.tool)}),
    );
  } else if (input.capability === 'fs.write' && input.action.startsWith('Generate image')) {
    ruled = strongest(ruled, permissionRuleDecision(judged, {tool: 'Tool', target: 'generate_image'}));
  }
  return ruled;
}

/**
 * Quyết định một yêu cầu (ADR 0061): rule deny, rồi `plan` (từ chối ghi và thực thi), rồi
 * rule ask/allow, rồi chế độ quyền; bất cứ gì còn ở mức `ask` sẽ hỏi người dùng.
 */
export function requestPermission(
  host: PermissionGateHost,
  state: PermissionGateState,
  input: RequestPermissionInput,
  signal?: AbortSignal,
  onPromptUnavailable?: () => void,
  onDenialReason?: (reason: PermissionDenialReason) => void,
): Promise<PermissionResolutionScope> {
  if (signal?.aborted) return Promise.resolve('deny');
  reviewSettingsTrust(host, state);
  // Chế độ chỉ xử lý phần policy để lại là `ask`; một lệnh fs.read đi tới đây là tệp bí mật.
  const {
    kind: explicitKind,
    ruleTarget,
    ruleSegments: _ruleSegments,
    ruleTool,
    extraRule: _extraRule,
    ignoreAllowRules,
    requiresApproval,
    blockBypass,
    ...prompt
  } = input;
  const kind: PermissionKind = explicitKind ?? DEFAULT_PERMISSION_KINDS[input.capability] ?? 'other';
  const tool: PermissionRuleTool = ruleTool ?? DEFAULT_RULE_TOOLS[input.capability] ?? 'Tool';
  const commandRule = COMMAND_RULE_TOOLS.includes(tool);
  const ruled = evaluateRequestRule(host, permissionRules(state), input, tool, commandRule);
  const mode = state.permissionModeValue;
  const explicitCommandApproval =
    blockBypass ?? (input.capability === 'process.execute' && requiresApproval && ignoreAllowRules);
  let decision: 'allow' | 'ask' | 'deny';
  if (ruled === 'deny') decision = 'deny';
  // Chế độ Plan từ chối mọi thao tác ghi và thực thi bất kể rule allow quy định gì.
  else if (mode === 'plan' && PLAN_REFUSED_KINDS.has(kind)) decision = 'deny';
  else if (explicitCommandApproval) decision = 'ask';
  else {
    decision = ruled ?? (requiresApproval ? 'ask' : permissionModeDecision(mode, kind));
    if (decision === 'ask' && mode === 'bypassPermissions' && ruled !== 'ask') decision = 'allow';
  }
  if (decision !== 'ask') {
    if (decision === 'deny') {
      onDenialReason?.(ruled === 'deny' ? 'policy-rule' : 'mode-restricted');
    }
    host.emitReactiveEvent(
      decision === 'allow' ? 'done' : 'error',
      `Permission ${decision === 'allow' ? 'approved' : 'denied'} by ${ruled ? 'rule' : `${mode} mode`}: ${input.action}`,
    );
    return Promise.resolve(decision === 'allow' ? 'once' : 'deny');
  }
  if (!state.promptsAvailable) {
    onDenialReason?.('prompt-unavailable');
    onPromptUnavailable?.();
    return Promise.resolve('deny');
  }
  // Với bản xem trước lệnh, làm sạch toàn bộ chuỗi trước để cắt ngắn không làm tách đôi bí mật.
  if (commandRule && ruleTarget && ruleTarget.length > 1024 && prompt.target === `${ruleTarget.slice(0, 1023)}…`)
    prompt.target = ruleTarget;
  return askPermission(host, state, prompt, signal, onDenialReason);
}

/** Cổng kiểm soát mạng của sandbox (ADR 0061): lệnh có được phép kết nối tới host này không? */
export function authorizeNetwork(
  host: PermissionGateHost,
  state: PermissionGateState,
  hostName: string,
  port: number,
  signal?: AbortSignal,
  onDenialReason?: (reason: PermissionDenialReason) => void,
): Promise<boolean> {
  const name = hostName.toLowerCase().replace(/\.$/, '');
  const snapshot = state.settingsPort.snapshot();
  const verdict = permissionRuleDecision(snapshot.rules, {tool: 'WebFetch', target: name});
  if (verdict === 'deny') {
    onDenialReason?.('policy-rule');
    return Promise.resolve(false);
  }
  if (state.permissionModeValue === 'plan') {
    onDenialReason?.('mode-restricted');
    return Promise.resolve(false);
  }
  if (verdict !== 'ask' && (verdict === 'allow' || domainAllowed(name, snapshot.sandbox.allowedDomains)))
    return Promise.resolve(true);
  const cached = state.networkOnce.get(name);
  if (cached && Date.now() - cached.at < NETWORK_ANSWER_TTL_MS) {
    if (!cached.allowed) onDenialReason?.(cached.denialReason ?? 'policy-rule');
    return Promise.resolve(cached.allowed);
  }
  const pending = state.networkAsks.get(name);
  if (pending) {
    return pending.then(result => {
      if (!result.allowed) onDenialReason?.(result.denialReason ?? 'policy-rule');
      return result.allowed;
    });
  }
  let denialReason: PermissionDenialReason | undefined;
  const ask = requestPermission(
    host,
    state,
    {
      capability: 'network.connect',
      kind: 'network',
      action: `Allow network access to ${name}`,
      target: `${name}:${port}`,
      reason:
        'A sandboxed command is connecting to this host through the Cosmew proxy. "Always" saves it to sandbox.network.allowedDomains of the local settings.',
      riskLevel: 'medium',
      scopeKey: `network:${name}`,
      decisions: ['once', 'session', 'always'],
      alwaysRule: `domain:${name}`,
      ruleTool: 'WebFetch',
      ruleTarget: name,
    },
    signal,
    undefined,
    reason => {
      denialReason = reason;
    },
  ).then(
    answer => {
      state.networkAsks.delete(name);
      const allowed = answer !== 'deny';
      const reason = allowed ? undefined : denialReason;
      if (answer === 'once' || answer === 'deny') {
        state.networkOnce.set(name, {allowed, at: Date.now(), ...(reason ? {denialReason: reason} : {})});
      }
      return {allowed, denialReason: reason};
    },
    error => {
      state.networkAsks.delete(name);
      throw error;
    },
  );
  state.networkAsks.set(name, ask);
  return ask.then(result => {
    if (!result.allowed && result.denialReason) onDenialReason?.(result.denialReason);
    return result.allowed;
  });
}
