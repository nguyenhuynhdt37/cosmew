import type {CommandClassification} from '@cosmew/security';
import type {
  CommandRuntime,
  CommandOutputChunk,
  CommandSandbox,
  ImageGenerationRequest,
  ImageModelCandidate,
  ImageSelectionSource,
  ToolDescriptor,
  PermissionDecision,
  OutputArchiveSource,
  readVisibilityFor,
  SubagentEvent,
} from '@cosmew/contracts';
import type {ResolvedPath, WriteTarget} from '@cosmew/workspace';
import type {PatchPlan, ApplyPatchRuntime} from '../runtimes/apply-patch';
import type {SettingsViewSection, ToolOutput} from '../context/types';

/** Chỉ giữ các kiểu thực thi cần cho built-in đã đăng ký. Không dùng plugin hay runtime port tuỳ ý. */
export type PreparedTool = {
  execute(
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent) => void,
    callId?: string,
    readVisibility?: ReturnType<typeof readVisibilityFor>,
  ): ToolOutput | Promise<ToolOutput>;
} & (
  | {kind: 'patch'; plan: PatchPlan; runtime: ApplyPatchRuntime}
  | {kind: 'read'; file: ResolvedPath; revalidate?: () => ResolvedPath; readDecision?: PermissionDecision}
  /** Trạng thái session của agent (plan): không tác động workspace, không cần duyệt; có audit (ADR 0042). */
  | {kind: 'state'}
  | {kind: 'settings-read'; section: SettingsViewSection}
  | {kind: 'output'; source: OutputArchiveSource; valid(): boolean}
  /** Thay đổi memory bền vững; cấp quyền như thao tác sửa file, không phải đường dẫn workspace. */
  | {kind: 'state-write'; target: string}
  /** Câu hỏi gửi người dùng: không tác động workspace; câu trả lời là văn bản (ADR 0042). */
  | {kind: 'question'}
  /** Uỷ quyền subagent (Wave 2 S5a): tool con tuân thủ cùng bất biến dispatcher/policy. */
  | {kind: 'agent'; target: string; agentType: string}
  /** Tool MCP do người dùng cấu hình. Đích thực thi là `mcp__server__tool`. */
  | {kind: 'mcp'; target: string; identity?: string; reviewArguments?: string}
  | {kind: 'web-search'; target: string; query: string}
  | {kind: 'web-fetch'; url: string; authorize?: (url: string, signal?: AbortSignal) => Promise<boolean>}
  | {
      kind: 'image-write';
      target: string;
      destination: WriteTarget;
      referenceFiles?: readonly ResolvedPath[];
      request: ImageGenerationRequest;
      overwrite: boolean;
      preview?: {candidate: ImageModelCandidate; source: ImageSelectionSource} | null;
      /** Do `imageWritePolicyHandler` đặt để kiểm tra lại chế độ, policy và grant ngay trước khi ghi đĩa. */
      revalidateBeforeWrite?: () => ToolOutput | null;
    }
  /** Phân giải bất đồng bộ trước bước policy (LSP rename hỏi server trước, ADR 0043). */
  | {kind: 'deferred'; file: ResolvedPath; resolve(signal?: AbortSignal): Promise<PreparedTool | ToolOutput>}
  | {kind: 'search'; file: ResolvedPath; reason: 'listing' | 'search-skips-secrets'}
  | {
      kind: 'command';
      file: ResolvedPath;
      command: string;
      workdir: string;
      outsideCwd: boolean;
      label: string;
      runtime: CommandRuntime;
      runtimeId: string;
      executionKey?: string;
      sessionId?: string;
      toolName?: string;
      observedCommand?: string;
      /** Sandbox hiệu lực của lần khởi chạy; stdin dùng lại sandbox khởi chạy của session đó. */
      sandbox?: CommandSandbox;
      justification?: string;
      /** Bật `dangerouslyDisableSandbox` khi sandbox đang kích hoạt (ADR 0061). */
      escalation?: boolean;
      /** Do orchestrator đặt: lệnh khớp `sandbox.excludedCommands` và chạy ngoài sandbox. */
      excluded?: boolean;
      stdin?: {chars: string; interrupt: boolean; tty: boolean; launch: CommandSandbox};
      /** Chuỗi phạm vi grant gắn vào thay vì `command` (stdin gắn theo session, không theo dữ liệu nhập). */
      grantCommand?: string;
      /** Shell mà `exec_command` dùng để chạy script (Codex phân loại theo `<shell> -c <script>`). */
      shell?: string;
      /** Phân loại kiểu Codex (ADR 0040), tính một lần ở bước cấp quyền. */
      classification?: CommandClassification;
      /** Lệnh trực tiếp thuần từ đơn, đủ điều kiện áp dụng policy đọc và khởi chạy runtime có bảo vệ. */
      safeCommands?: string[][];
      safeTargets?: string;
      programLaunch?: boolean;
      authorizedEffect?: PermissionDecision['effect'];
      login?: boolean;
      escapeRequested?: boolean;
    }
);
export interface ToolHandler {
  readonly descriptor: ToolDescriptor;
  available(): boolean;
  /** Bước phát hiện mang tính tham khảo có thể hoãn các kiểm tra tốn kém sang lúc thực thi. */
  discoverable?(): boolean;
  /** Tool đã đăng ký có thể tạm không khả dụng nhưng không bị coi là chưa biết (vd cổng exec đang đóng). */
  unavailable?: ToolOutput;
  prepare(input: unknown, userSkill?: boolean): PreparedTool | ToolOutput;
}
