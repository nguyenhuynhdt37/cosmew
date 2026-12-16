export interface ReadPolicyContext {
  /** Đường dẫn tuyệt đối tới thư mục trạng thái riêng của Cosmew (metadata xác thực, session). */
  stateDirectory?: string;
}

export interface ExecSandbox {
  mode: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** Lệnh chạy ngoài OS sandbox (sandbox bị tắt, lệnh loại trừ hoặc đã duyệt vượt sandbox). */
  unsandboxed?: boolean;
}

export interface ExecPolicyContext extends ReadPolicyContext {
  /** Cấu hình sandbox hiệu lực được yêu cầu cho lệnh này. */
  sandbox?: ExecSandbox;
  /** Model đã yêu cầu `dangerouslyDisableSandbox` khi sandbox đang bật. */
  escalation?: boolean;
  /** `sandbox.allowUnsandboxedCommands` khác false. */
  unsandboxedAllowed?: boolean;
  /** `sandbox.autoAllowBashIfSandboxed`; mặc định là true. */
  autoAllow?: boolean;
  /** Lệnh khớp `sandbox.excludedCommands` (sẽ chạy ngoài sandbox). */
  excluded?: boolean;
  /** Phân loại kiểu Codex (ADR 0040), dùng để hiển thị và tách đoạn rule. */
  classification?: {dangerous: string | null; parserUnavailable?: boolean};
}

export interface WritePolicyContext extends ReadPolicyContext {
  /**
   * Đường dẫn nằm trong thư mục gốc được ghi (thư mục làm việc hoặc `additionalDirectories`). Thao tác
   * ghi tuân theo chế độ quyền; hồ sơ phân tích chỉ đọc của subagent không có thư mục nào.
   * Mặc định là true.
   */
  writable?: boolean;
}
