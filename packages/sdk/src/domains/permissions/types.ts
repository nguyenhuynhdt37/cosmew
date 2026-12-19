import type {
  InteractionEvent,
  PermissionKind,
  PermissionMode,
  PermissionPromptRequest,
  PermissionPromptResolution,
  PermissionRuleEffect,
  PermissionRuleTool,
  PermissionSettingsPort,
  SubagentPromptAttribution,
} from '@cosmew/contracts';
import type {ReactiveAgentEventKind} from '../types/client-types';
import type {CosmewBackendPorts} from '../types/ports';

export type PermissionDenialReason =
  'policy-rule' | 'mode-restricted' | 'prompt-unavailable' | 'expired' | 'approval-revoked';

export type PermissionWaiterDenialReason = 'expired' | 'approval-revoked';

export interface EnqueuePermissionInput {
  capability: PermissionPromptRequest['capability'];
  action: string;
  target: string;
  riskLevel?: PermissionPromptRequest['riskLevel'];
  reason: string;
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  review?: PermissionPromptRequest['review'];
  diffPreview?: string;
  ttlMs?: number;
  scopeKey?: string;
  /** Các lựa chọn phê duyệt mà prompt này đưa ra; mặc định là once + session. */
  decisions?: PermissionPromptRequest['decisions'];
  /** Rule Allow mức dự án mà lựa chọn `always` sẽ lưu; thiếu nó sẽ không hiện `always`. */
  alwaysRule?: string;
  /** Thông tin quy thuộc subagent khi yêu cầu đến từ một subagent lồng nhau (Wave 2 S5a). */
  subagent?: SubagentPromptAttribution;
}

export interface RequestPermissionInput {
  capability: PermissionPromptRequest['capability'];
  action: string;
  target: string;
  reason: string;
  riskLevel?: PermissionPromptRequest['riskLevel'];
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  review?: PermissionPromptRequest['review'];
  scopeKey?: string;
  diffPreview?: string;
  kind?: PermissionKind;
  /** Vẫn hỏi kể cả trong acceptEdits. Với lệnh shell, kết hợp ignoreAllowRules để hỏi cả trong bypass. */
  requiresApproval?: boolean;
  /** Các lựa chọn phê duyệt được đưa ra (ADR 0055); mặc định là once + session. */
  decisions?: PermissionPromptRequest['decisions'];
  /** Rule (hoặc `domain:host`) mà câu trả lời `always` sẽ lưu lại. */
  alwaysRule?: string;
  /** Không gian tên rule dùng để xét yêu cầu này. Mặc định là tool tương ứng với capability. */
  ruleTool?: PermissionRuleTool;
  /** Lệnh/đường dẫn có cấu trúc chính xác để so rule; null sẽ bỏ qua rule (chỉ hiển thị). Mặc định là `target`. */
  ruleTarget?: string | null;
  /** Bash: danh sách lệnh con đã phân tích cho rule, hoặc null với script không phân tích được (ADR 0040). */
  ruleSegments?: string[] | null;
  /** Rule tool bổ sung được đánh giá song song với rule chính (kết quả chặt hơn thắng: deny > ask > allow). */
  extraRule?: {tool: PermissionRuleTool; target: string};
  /** Rule allow không bao giờ duyệt yêu cầu này (vượt khỏi sandbox); rule deny và ask vẫn áp dụng. */
  ignoreAllowRules?: boolean;
  /**
   * Khi `true`, yêu cầu vẫn hỏi người dùng ngay cả ở `bypassPermissions`; khi `false`, cho phép
   * `bypassPermissions` tự duyệt nếu không có rule `ask`/`deny` khớp; khi `undefined`, giữ hành vi
   * tương thích ngược cho `process.execute && requiresApproval && ignoreAllowRules`.
   */
  blockBypass?: boolean;
  /** Thông tin quy thuộc subagent khi yêu cầu đến từ một subagent lồng nhau (Wave 2 S5a). */
  subagent?: SubagentPromptAttribution;
}

export interface PermissionGateHost {
  readonly ports: CosmewBackendPorts;
  currentSessionId(): string | undefined;
  currentAccountId(): string | null;
  cancelPlanApproval(): void;
  abortSubagentMessages(): void;
  notifyStateChange(): void;
  emitReactiveEvent(kind: ReactiveAgentEventKind, detail?: string): void;
  emitInteraction(event: InteractionEvent, sessionId?: string): void;
}

export interface PermissionGateState {
  permissionModeValue: PermissionMode;
  readonly settingsPort: PermissionSettingsPort;
  readonly trustOffered: Set<string>;
  readonly networkOnce: Map<string, {allowed: boolean; at: number; denialReason?: PermissionDenialReason}>;
  readonly networkAsks: Map<string, Promise<{allowed: boolean; denialReason?: PermissionDenialReason}>>;
  readonly trustPrompts: Map<string, {path: string; hash: string; key: string}>;
  trustPromptsEnabled: boolean;
  promptsAvailable: boolean;
  sandboxBlockedOperations: number;
  readonly sandboxDeniedCalls: Set<string>;
  readonly permissions: Map<string, {request: PermissionPromptRequest; sessionId: string | undefined}>;
  readonly sessionGrants: Map<string, string>;
  readonly permissionWaiters: Map<
    string,
    (resolution: PermissionPromptResolution, denialReason?: PermissionWaiterDenialReason) => void
  >;
  toolsAllowed: boolean;
  workspacePrep: Promise<void> | null;
  workspacePrepAbort: AbortController | null;
  elevatedFor: string | null | undefined;
  guarding: boolean;
}

/** Chọn phán quyết chặt hơn giữa hai kết quả rule (deny > ask > allow). */
export function strongest(
  a: PermissionRuleEffect | undefined,
  b: PermissionRuleEffect | undefined,
): PermissionRuleEffect | undefined {
  const rank = {deny: 3, ask: 2, allow: 1} as const;
  return (a ? rank[a] : 0) >= (b ? rank[b] : 0) ? a : b;
}

/** Các loại thao tác bị chế độ `plan` từ chối ngay lập tức (ADR 0061). */
export const PLAN_REFUSED_KINDS: ReadonlySet<PermissionKind> = new Set([
  'edit',
  'sandboxed-command',
  'command',
  'escalation',
  'network',
]);

/** Thời gian ghi nhớ quyết định once/deny cho một host để các kết nối cùng lệnh không hỏi lại. */
export const NETWORK_ANSWER_TTL_MS = 30_000;
export const MAX_PERMISSION_ENTRIES = 100;
