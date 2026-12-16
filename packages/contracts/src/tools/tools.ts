import {z} from 'zod';
import {lessonToolEvidenceSchema} from '../agent/lessons';
import type {SubagentEvent} from '../agent/subagent-events';
import {attachmentSchema, type ToolCall} from '../core/primitives';
import type {HookRanEvent} from '../hooks/types';
import type {CommandOutputChunk} from './command-runtime';

/**
 * TOOLS1 (ADR 0017): các tool chỉ đọc trong workspace. Descriptor không chứa mã thực thi;
 * dispatcher trong `@cosmew/tools` là điểm thực thi duy nhất và `@cosmew/security` ra quyết định.
 */
export const toolCapabilitySchema = z.enum([
  'fs.read',
  'fs.write',
  'process.execute',
  /** Trạng thái session do agent tự quản lý: kế hoạch, bộ nhớ (wave 1, ADR 0042). */
  'agent.state',
  /** Chỉnh sửa bền vững trạng thái agent (ghi/xóa memory, ADR 0057). */
  'agent.state.write',
  /** Đặt câu hỏi cho người dùng (ADR 0042). */
  'user.input',
  /** Truy vấn language server (ADR 0043). */
  'code.intel',
  /** Tải và tìm kiếm web (ADR 0044). */
  'network.fetch',
  'network.search',
  'mcp.call',
  /** Thực thi subagent được ủy thác (Wave 2 S5). */
  'agent.spawn',
]);
export type ToolCapability = z.infer<typeof toolCapabilitySchema>;
/**
 * Các năng lực chế độ Plan và Review được phép dùng (mục 4 kế hoạch): đọc, phân tích mã nguồn,
 * trạng thái riêng của agent, đặt câu hỏi và các lượt đọc bên ngoài không thay đổi workspace.
 */
export const ANALYSIS_CAPABILITIES: readonly ToolCapability[] = [
  'fs.read',
  'code.intel',
  'agent.state',
  'user.input',
  'network.search',
  'network.fetch',
  'agent.spawn',
];
export const analysisCapability = (capability: ToolCapability | undefined): boolean =>
  capability !== undefined && ANALYSIS_CAPABILITIES.includes(capability);

/** `update_plan` (ADR 0042): lược đồ Codex + `cancelled` (OpenCode) + `activeForm` (Claude Code). */
export const planStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'cancelled']);
export const planItemSchema = z.strictObject({
  step: z.string().min(1).max(500),
  status: planStatusSchema,
  activeForm: z.string().min(1).max(200).optional(),
});
export const planStateSchema = z.strictObject({
  explanation: z.string().max(2000).optional(),
  items: z.array(planItemSchema).max(50),
  updatedAt: z.string().datetime(),
});
export type PlanItem = z.infer<typeof planItemSchema>;

/** Duyệt kế hoạch tường minh (ADR 0071, ADR 0166). Lịch sử đã lưu không bao giờ khôi phục quyền thực thi. */
export const planProposalSchema = z.strictObject({
  id: z.string().uuid(),
  sessionId: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  plan: z.string().min(1).max(32000),
  createdAt: z.string().datetime(),
  /** Vắng mặt ở các dòng dữ liệu cũ hoặc host không lưu bền vững artifact. */
  path: z.string().min(1).optional(),
  revision: z.number().int().positive().optional(),
  status: z.enum(['draft', 'proposed', 'approved', 'feedback', 'cancelled']),
  source: z.enum(['agent', 'user']).optional(),
  resolution: z.enum(['acceptEdits', 'manual']).optional(),
  feedback: z.string().max(4000).optional(),
});
export type PlanProposal = z.infer<typeof planProposalSchema>;
export type PlanApprovalResolution =
  'acceptEdits' | 'manual' | {feedback: string} | {mode: 'manual' | 'acceptEdits'; feedback: string};
export type PlanApprovalOutcome =
  | {kind: 'approved'; mode: 'acceptEdits' | 'manual'; plan?: string; feedback?: string}
  | {kind: 'feedback'; feedback: string; plan?: string}
  | {kind: 'unavailable'; reason: string};

/**
 * `request_user_input` (ADR 0042): lược đồ Codex (1–3 câu hỏi, `header` ≤ 24 ký tự, các lựa chọn gồm
 * nhãn + mô tả, mục "Other" tự do do client thêm) cộng thêm trường `multiple` của OpenCode.
 */
export const userQuestionSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9_]{1,64}$/),
  header: z.string().min(1).max(24),
  question: z.string().min(1).max(500),
  options: z
    .array(z.strictObject({label: z.string().min(1).max(80), description: z.string().max(300)}))
    .min(1)
    .max(6),
  multiple: z.boolean().optional(),
});
export type UserQuestion = z.infer<typeof userQuestionSchema>;
export interface PendingQuestion {
  questionId: string;
  questions: UserQuestion[];
  createdAt: string;
}
/** Tương ứng `RequestUserInputResponse` của Codex: câu trả lời theo mã câu hỏi (nhãn hoặc chữ người dùng nhập). */
export type UserAnswers = Record<string, {answers: string[]}>;
export type UserInputOutcome =
  {kind: 'answered'; answers: UserAnswers} | {kind: 'dismissed'} | {kind: 'unavailable'; reason: string};
export type PlanState = z.infer<typeof planStateSchema>;

export interface ToolDescriptor {
  name: string;
  description: string;
  /** JSON Schema cho các tham số, cung cấp cho model. */
  inputSchema: Record<string, unknown>;
  capability: ToolCapability;
  /**
   * Tương ứng `supports_parallel_tool_calls` của Codex (tools/router.rs → tools/parallel.rs): chỉ tool
   * khai báo tường minh mới được chạy song song cùng tool khác. Vắng mặt nghĩa là độc quyền;
   * không bao giờ suy diễn tính an toàn đồng thời từ tên hay năng lực.
   */
  parallel?: boolean;
}

/**
 * Các tool có kết quả thành công là biên nhận thay đổi file (`{status, changes[{path, action, diff}]}`,
 * ADR 0038). Chúng dùng chung cơ chế duyệt, xác thực lại và biên nhận của apply_patch để mọi bên
 * lưu trữ, hiển thị hay theo dõi bằng chứng ghi đều xử lý thống nhất.
 */
export const FILE_CHANGE_TOOLS = ['apply_patch', 'edit', 'multiedit', 'write', 'lsp_rename'] as const;
export const isFileChangeTool = (name: string): boolean => (FILE_CHANGE_TOOLS as readonly string[]).includes(name);

/** Kết quả đánh giá một đích theo policy. Deny thắng ask, ask thắng allow. */
export interface PermissionDecision {
  effect: 'allow' | 'ask' | 'deny';
  /** Lý do ổn định cho máy đọc, ví dụ `outside-workspace`, `secret-file`, `default-allow`. */
  reason: string;
}

export const toolResultSchema = z.strictObject({
  lessonEvidence: lessonToolEvidenceSchema.optional(),
  /** Bằng chứng producer chuẩn hóa đã redact chỉ dùng trên host, trước khi host cắt/gắn tham chiếu lưu trữ (ADR 0083). */
  evidenceDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  /** Handle lưu trữ mới do host cấp; không bao giờ nhận từ producer. */
  evidenceOutputId: z.string().uuid().optional(),
  /** Media cho model (ADR 0041); tối đa 8 mục mỗi kết quả. */
  attachments: z.array(attachmentSchema).max(8).optional(),
  /** Ràng buộc cấp quyền mang tính lịch sử, không bao giờ là grant tái sử dụng. */
  authorizationScopeHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  callId: z.string().min(1).max(200),
  name: z.string().min(1).max(100),
  status: z.enum(['ok', 'denied', 'error']),
  /** Văn bản giới hạn đã redact trả về cho model. */
  content: z.string().max(65536),
  /** S3: thư mục của skill đã phát hiện, chỉ mang tính thông tin, không phải grant truy cập. */
  skillDirectory: z.string().max(4096).optional(),
  /** Đích tương đối theo workspace hiển thị cho người dùng (không bao giờ là đường dẫn tuyệt đối bên ngoài). */
  target: z.string().max(1024).optional(),
  truncated: z.boolean().optional(),
  /** Mã lỗi an toàn cho `denied` / `error`. */
  code: z.string().max(64).optional(),
  /** exec_command (ADR 0022): mã thoát của lệnh; null khi bị kết thúc bởi tín hiệu. */
  exitCode: z.number().int().nullable().optional(),
  /** exec_command: thời gian chạy thực tế theo đồng hồ tường của tiến trình. */
  sessionId: z.string().uuid().optional(),
  durationMs: z.number().int().min(0).optional(),
});
export type ToolResult = z.infer<typeof toolResultSchema>;

/** Bằng chứng request trên bộ nhớ. Không bao giờ đi vào tham số tool của model hay vào journal. */
export interface ReadVisibilitySnapshot {
  /** Duy nhất cho session trực tiếp và nhánh phả hệ agent này. */
  scope: object;
  /** Chỉ chứng thực một producer nguyên vẹn. Archive ID tùy chọn cần biên nhận truy xuất hiện hành. */
  visible(callId: string, bodyHash: string): {outputId?: string} | undefined;
  /** Chỉ cho phép trích dẫn các producer này nếu host có thể giữ chúng đi kèm phép chiếu. */
  retain(callIds: readonly string[]): boolean;
  /** Dựng tạm phép chiếu chỉ dành cho model trong khi trả về trang đầy đủ đã cấp quyền từ invoke. */
  project?(bodyHash: string, content: string, dependencies: readonly string[]): boolean;
}

const readVisibilityByCall = new WeakMap<ToolCall, {sessionId: string; snapshot: ReadVisibilitySnapshot}>();

/** Gắn với đối tượng lời gọi do ToolPort chuyển tiếp, kể cả khi đi qua các lớp bọc policy. */
export async function withReadVisibility(
  call: ToolCall,
  sessionId: string,
  snapshot: ReadVisibilitySnapshot,
  invoke: (bound: ToolCall) => Promise<ToolResult>,
): Promise<ToolResult> {
  const bound = {...call};
  readVisibilityByCall.set(bound, {sessionId, snapshot});
  try {
    return await invoke(bound);
  } finally {
    readVisibilityByCall.delete(bound);
  }
}

export function readVisibilityFor(call: ToolCall) {
  return readVisibilityByCall.get(call);
}

/** Những gì `core` nhìn thấy: danh sách descriptor cung cấp và một lời gọi để chạy. */
export interface ToolPort {
  descriptors(): ToolDescriptor[];
  /** Tên các tool đã đăng ký, sẵn dùng lúc chạy nhưng bị ẩn khỏi `descriptors()` do policy hoặc tải lười. */
  hiddenToolNames?(): readonly string[];
  /** Kiểm tra archive còn giữ có thể tham chiếu trong ngữ cảnh này hay không. Không cấp quyền truy xuất. */
  outputArchiveAvailable?(outputId: string): boolean;
  invoke(
    call: ToolCall,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
  ): Promise<ToolResult>;
}
