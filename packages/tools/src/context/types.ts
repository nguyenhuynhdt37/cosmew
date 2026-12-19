import type {
  Attachment,
  ToolResult,
  ToolOutputArchive,
  OutputArchiveScope,
  MemoriesPort,
  CommandRuntime,
  CommandOutcome,
  PermissionMode,
  PlanState,
  PlanApprovalOutcome,
  UserInputOutcome,
  UserQuestion,
  PermissionRuleRequest,
  PermissionRuleSet,
  PermissionPromptRequest,
  ReadVisibilitySnapshot,
  SubagentExecutionPort,
  HookPort,
  CheckpointFile,
  ImageGenerationPort,
} from '@cosmew/contracts';
import type {SessionGrants} from '@cosmew/security';
import type {LspManager} from '@cosmew/code-intel';
import type {SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';

export interface FormatterOverride {
  id: string;
  extensions?: string[];
  command?: string[];
  disabled?: boolean;
}

export interface FormatterConfig {
  enabled: boolean;
  autoFormat(): boolean;
  overrides: readonly FormatterOverride[];
  commandPolicy?(command: string, segments: string[]): 'allow' | 'ask' | 'deny' | undefined;
}

export type ReadVisibilityPort = (callId: string, sessionId: string) => ReadVisibilitySnapshot | undefined;

export interface ReadCursorReceipt {
  line: number;
  next?: string;
  publish(): boolean;
}

/**
 * Phản hồi cho prompt duyệt quyền (ADR 0055, 0061): `session` có hiệu lực cả phiên; `always` là
 * rule Allow đã được approval adapter lưu lại — với dispatcher, nó cấp quyền đúng lệnh gọi hiện tại
 * tương tự `once`.
 */
export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';
export type ApprovalDenialReason =
  'user' | 'policy-rule' | 'mode-restricted' | 'prompt-unavailable' | 'expired' | 'approval-revoked';
export const SETTINGS_VIEW_SECTIONS = ['mcp', 'model', 'appearance', 'permissions'] as const;
export type SettingsViewSection = (typeof SETTINGS_VIEW_SECTIONS)[number];

export interface ApprovalRequest {
  tool: string;
  capability:
    | 'agent.state.write'
    | 'agent.spawn'
    | 'fs.read'
    | 'fs.write'
    | 'process.execute'
    | 'network.connect'
    | 'network.search'
    | 'mcp.call'
    | 'settings.read';
  /** Đích tương đối theo workspace, hoặc lệnh chính xác cho `process.execute`. */
  target: string;
  reason: string;
  /** Với lệnh shell: thư mục làm việc chuẩn hoá (tương đối theo workspace) và sandbox. */
  workdir?: string;
  sandbox?: string;
  /** Lý do lệnh khởi chạy shell mang sandbox hiệu lực này. Vắng mặt với dữ liệu nhập terminal. */
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  /** Chi tiết chỉ để hiển thị, tách biệt khỏi đích phân quyền, rule và grant. */
  review?: PermissionPromptRequest['review'];
  scopeKey?: string;
  diffPreview?: string;
  /** Lệnh yêu cầu chạy một lần KHÔNG có sandbox (`dangerouslyDisableSandbox`, ADR 0061). */
  unsandboxed?: boolean;
  /** Lệnh chạy ngoài sandbox vì khớp danh sách loại trừ đã cấu hình. */
  excluded?: boolean;
  /** Đúng khi lệnh khớp bộ nhận diện lệnh nguy hiểm (`forced-rm`), phục vụ hiển thị. */
  dangerous?: boolean;
  /** Lệnh shell: các lệnh con đã phân tích cho rule dự án, null khi script không phân tích được (ADR 0040). */
  commands?: string[] | null;
  /** Yêu cầu formatter truyền argv trực tiếp. Rule khớp theo lệnh, còn target là nhãn hiển thị. */
  formatter?: {command: string; namedAsk?: 'exec_command' | 'formatter'};
  /** Lý do model cung cấp hiển thị cho người dùng khi xin thêm quyền. */
  justification?: string;
  /** Khi `true`, yêu cầu hỏi quyền không thể bị chế độ `bypassPermissions` tự duyệt (rule ask, đường dẫn nhạy cảm, thoát sandbox). */
  blockBypass?: boolean;
}

/** Một bản ghi trong dấu vết audit tool. `requested` được ghi trước mọi prompt hay thực thi. */
export interface ToolAuditRecord {
  at: string;
  callId: string;
  tool: string;
  target: string | null;
  phase: 'requested' | 'decided' | 'completed';
  decision?: 'allow' | 'ask' | 'deny' | ApprovalDecision;
  reason?: string;
  outcome?: ToolResult['status'];
  code?: string;
  scopeHash?: string;
  conversation?: string | null;
}

export type ToolOutput = Omit<ToolResult, 'callId' | 'name'> & {
  /** Core có thể thay trang đọc đầy đủ bằng thông báo nếu ghi kho lưu trữ thành công. */
  archiveReadProjection?: true;
  /** Chỉ dùng cho Read gốc. Kiểm tra và xuất bản con trỏ diễn ra ở ranh giới kết quả cuối. */
  readCursor?: ReadCursorReceipt;
  /** Đường dẫn nội bộ từ handler đã chuẩn bị nhưng dừng trước khi tạo kế hoạch. */
  lessonPaths?: string[];
  commandObservation?: {
    output: string;
    stdout?: string;
    stderr?: string;
    orphanWarning?: string;
    truncated: boolean;
  };
  commandCapture?: NonNullable<CommandOutcome['capturedOutput']> & {incomplete: boolean};
};

export type Audit = (record: Omit<ToolAuditRecord, 'at' | 'callId' | 'tool'>) => void;

export interface CheckpointRestore {
  changes: CheckpointFile[];
  trustedRootsOnly?: boolean;
  beforeWrite?: (inverse: CheckpointFile[]) => boolean;
  afterWrite?: (output: ToolOutput) => void;
}

export interface ToolDispatcherOptions {
  /** Tạo biên nhận host đã redact cho bộ học bài học tuỳ chọn. */
  lessonsEnabled?: () => boolean;
  /** Chỉ cung cấp bản chiếu host an toàn, có giới hạn. Không bao giờ đưa tài liệu settings thô. */
  settingsView?: (section: SettingsViewSection) => object;
  /** Hội thoại chủ quản được ghi nhận lúc khởi chạy lệnh, bao gồm cả subagent. */
  sessionId?: () => string | undefined;
  /** Chứng thực host tuỳ chọn cho caller nằm ngoài luồng gọi TurnTools cốt lõi. */
  readVisibility?: ReadVisibilityPort;
  checkpoints?: {
    capture(changes: CheckpointFile[]): void;
    restore(id: string): CheckpointRestore;
    untrackedEffect?(): void;
  };
  workspace: WorkspaceRoot;
  outputArchive?: {
    store: ToolOutputArchive;
    scope(): OutputArchiveScope;
    /**
     * PHẢI tạo dấu vân tay cho toàn bộ cấu hình policy nguồn/tool hiệu lực, gồm cả policy biến đổi
     * được giữ trong closure readPolicy tuỳ chỉnh. Kết quả tìm kiếm không liệt kê từng tệp nguồn,
     * nên mọi rule thay đổi phải làm đổi dấu vân tay này. Dispatcher đồng thời băm phạm vi grant/thu
     * hồi, sandbox và chế độ; tái xác thực đọc nguồn trực tiếp chỉ bổ sung chứ không thay thế nó.
     */
    permissionContext(): string;
    policy?(): 'allow' | 'ask' | 'deny' | undefined;
  };
  /** Các tệp kỹ năng chính xác đã phát hiện; không đọc tuỳ tiện ngoài workspace. */
  skills?: SkillCatalog;
  memories?: MemoriesPort;
  /** Ràng buộc luồng Plan/Review, được kiểm tra lại sau khi chờ người dùng duyệt. */
  analysisOnly?: () => boolean;
  grants: SessionGrants;
  /** Trả về 'deny' khi prompt bị bỏ qua hoặc huỷ. Thông báo khi không có UI để hỏi hoặc khi từ chối không phải do người dùng. */
  approve(
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
    onDenialReason?: (reason: ApprovalDenialReason) => void,
  ): Promise<ApprovalDecision>;
  /** Redact mọi đầu ra; tiền tố chưa đủ phải giữ lại mọi hậu tố nghi khớp một phần bí mật đã đăng ký. */
  redact(text: string, incomplete?: boolean): string;
  /** Bộ redact có trạng thái cho con trỏ Read, giữ nguyên ngắt dòng gốc. Đăng ký bí mật mới làm vô hiệu nó. */
  redactStream?(): {push(chunk: string): string; finish(): string; isCurrent(): boolean};
  audit?(record: ToolAuditRecord): void;
  stateDirectory?: string;
  /** Quyết định thuần theo read-rule hiện hành của dự án; các cổng chặn deny/bí mật tích hợp luôn giữ nguyên. */
  readPolicy?(relative: string, absolute: string): 'allow' | 'ask' | 'deny' | undefined;
  /** Rule Edit hiện hành, gồm cả đích chuẩn hoá bên ngoài; các giới hạn đường dẫn cứng vẫn giữ nguyên. */
  writePolicy?(relative: string, absolute: string): 'allow' | 'ask' | 'deny' | undefined;
  /** Rule hiện hành theo tên tool, được kiểm tra lại sau khi duyệt agent_message. */
  toolPolicy?(tool: string): 'allow' | 'ask' | 'deny' | undefined;
  /** Các rule quyền đã gộp hiệu lực dùng cho bộ lọc khám phá vô điều kiện. */
  permissionRules?(): PermissionRuleSet | undefined;
  /** Quyết định rule Bash trực tiếp cho cơ chế cấp quyền lệnh do dispatcher quản lý. */
  commandPolicy?(request: PermissionRuleRequest): 'allow' | 'ask' | 'deny' | undefined;
  /** Hạn thời gian tìm kiếm; mặc định 30 giây. */
  searchDeadlineMs?: number;
  /**
   * Tệp thực thi ripgrep cho grep (ADR 0038). Bỏ trống: dùng `rg` tin cậy trên PATH nếu có; `null`:
   * luôn dùng bộ tìm tích hợp. Không bao giờ dùng đường dẫn nằm trong workspace.
   */
  ripgrep?: string | null;
  /** Runtime chạy lệnh (ADR 0022). Nếu thiếu sẽ không cung cấp exec_command; trạng thái sandbox chặn lệnh trong sandbox. */
  commands?: CommandRuntime;
  formatter?: FormatterConfig;
  /**
   * Sandbox lệnh đã cấu hình (ADR 0034). Được đọc ở bước chuẩn bị, cấp quyền và tái xác thực, nên
   * thay đổi trước lúc chạy sẽ làm vô hiệu yêu cầu chờ. Mặc định chỉ đọc, hỏi theo yêu cầu.
   */
  sandbox?: () => SandboxConfig;
  /** Cổng mạng sandbox (ADR 0061, ADR 0123); nếu thiếu, lệnh trong sandbox chỉ truy cập được loopback. */
  proxy?: {ensure(): Promise<string>; ensureUnix?(): Promise<string>};
  /** Định danh của turn đang chạy, khi composition root theo dõi. */
  turnId?: () => string | undefined;
  /** Các language server (ADR 0043); chỉ cung cấp `lsp`/`lsp_rename` khi chúng khả dụng. */
  codeIntel?: LspManager;
  /** Kiểm tra khuyến nghị tuỳ chọn cho danh sách mô tả tool. Lệnh gọi vẫn qua cổng khả dụng LSP thực. */
  codeIntelDiscoverable?: () => boolean;
  /** Các thao tác web công khai, chỉ được nối dây bởi composition root. */
  web?: {
    search?(query: string, numResults: number, signal?: AbortSignal): Promise<string>;
    searchEndpoint?: string | (() => string);
    imageGeneration?: ImageGenerationPort;
  };
  /**
   * Các tool MCP (ADR 0068) và tài nguyên (ADR 0119) do người dùng cấu hình, chỉ nối bởi composition
   * root. Tên theo dạng `mcp__server__tool`. Dispatcher kiểm quyền từng lượt trước khi gọi `call`.
   */
  mcp?: {
    /** Token phiên bản gọn nhẹ tuỳ chọn, thay đổi mỗi khi danh mục tool MCP trực tiếp biến đổi. */
    toolsVersion?(): string;
    tools(): readonly {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      readOnlyHint?: boolean;
      identity?: string;
      configurationOrigin?: 'plugin';
    }[];
    call(
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<
      | string
      | {
          text: string;
          isError?: boolean;
          attachments?: Attachment[];
        }
    >;
    servers?(): readonly {name: string; identity: string}[];
    listResources?(
      server: string,
      signal?: AbortSignal,
    ): Promise<
      readonly {
        server: string;
        uri: string;
        name: string;
        description?: string;
        mimeType?: string;
        size?: number;
      }[]
    >;
    listResourceTemplates?(
      server: string,
      signal?: AbortSignal,
    ): Promise<
      readonly {
        server: string;
        uriTemplate: string;
        name: string;
        description?: string;
        mimeType?: string;
      }[]
    >;
    readResource?(
      server: string,
      uri: string,
      signal?: AbortSignal,
    ): Promise<string | {text: string; attachments?: Attachment[]}>;
  };
  /**
   * Trạng thái session riêng của agent (ADR 0042), thuộc quyền composition root. Các tool cần nó
   * chỉ được cung cấp khi đã được nối dây.
   */
  agentState?: {
    updatePlan?(plan: PlanState): void;
    canEnterPlanMode?(): boolean;
    enterPlanMode?(input?: {reason?: string; title?: string}): {mode: 'plan'; path?: string};
    canWritePlan?(): boolean;
    savePlanDraft?(plan: string, title?: string): {path?: string; revision: number};
    getPlanDraft?(): {plan: string; title?: string; path?: string; revision?: number} | null;
    canProposePlan?(): boolean;
    proposePlan?(plan: string, signal?: AbortSignal, title?: string): Promise<PlanApprovalOutcome>;
    /** Hỏi người dùng (ADR 0042); trả `unavailable` nếu không có UI, và khi abort thì lệnh gọi bị huỷ. */
    askUser?(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome>;
    /** Người dùng có thể trả lời lúc này không; chỉ cung cấp tool khi có (không bao giờ ở chế độ không tương tác). */
    canAskUser?(): boolean;
  };
  /** Cổng thực thi subagent lồng nhau (Wave 2 S5a), do composition root nối dây. */
  subagents?: SubagentExecutionPort;
  /** Các lifecycle hook đã tin cậy (`PreToolUse`, `PostToolUse`, ADR 0120). Không bao giờ cấp quyền. */
  hooks?: HookPort;
}

/**
 * Cấu hình sandbox của session, đọc lại theo mỗi lệnh gọi (ADR 0061): `sandbox.enabled`,
 * `autoAllowBashIfSandboxed`, `excludedCommands`, `allowUnsandboxedCommands`, các
 * `additionalDirectories` được ghi, chế độ quyền và glob đường dẫn của rule deny `Read`/`Edit`.
 * `readOnly` thu hẹp hồ sơ subagent xuống OS sandbox không thể ghi workspace.
 */
export interface SandboxConfig {
  enabled: boolean;
  readOnly?: boolean;
  autoAllowBash: boolean;
  excludedCommands: string[];
  allowUnsandboxed: boolean;
  additionalDirectories: string[];
  /** Lệnh có thể dùng mạng thông qua proxy lọc tên miền. */
  network: boolean;
  permissionMode: PermissionMode;
  denyRead?: string[];
  denyWrite?: string[];
  /** Policy đọc hiệu lực có ít nhất một rule Read deny hoặc ask, ngay cả khi sandbox đang tắt. */
  hasReadRestrictions?: boolean;
}

/** Khi chưa cấu hình sandbox, dispatcher hoạt động chỉ đọc: không gì có thể ghi hay thoát ra ngoài. */
export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = {
  enabled: true,
  readOnly: true,
  autoAllowBash: true,
  excludedCommands: [],
  allowUnsandboxed: false,
  additionalDirectories: [],
  network: false,
  permissionMode: 'default',
};
