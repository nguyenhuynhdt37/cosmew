import type {BackgroundTask, BackgroundTaskEvent} from './background-tasks';

export interface CommandOutputChunk {
  stream: 'stdout' | 'stderr';
  text: string;
}

/**
 * Sandbox hiệu dụng cho một lệnh (ADR 0034, 0061). `read-only` và `workspace-write` được cưỡng chế
 * bởi OS sandbox, không bao giờ bằng cách parse lệnh. `unsandboxed` chạy riêng lệnh đó không có OS
 * sandbox; chỉ tồn tại khi sandbox bị tắt, lệnh thuộc danh sách ngoại lệ hoặc người dùng duyệt chính
 * xác lệnh đó, và runtime không hỗ trợ sẽ từ chối.
 */
export interface CommandSandbox {
  /**
   * `workspace-write` và `read-only` là OS sandbox. `danger-full-access` đánh dấu lệnh chạy với
   * `unsandboxed: true` (ADR 0061: tắt sandbox trong settings, lệnh thuộc danh sách ngoại lệ, hoặc
   * đã duyệt `dangerouslyDisableSandbox`); chỉ runtime liệt kê nó trong `capabilities().modes` mới
   * chạy được. Runtime không liệt kê chế độ này sẽ từ chối.
   */
  mode: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** Mạng không hạn chế. Chỉ lệnh chạy không sandbox mới có; lệnh trong sandbox dùng `proxyUrl`. */
  network: boolean;
  unsandboxed?: boolean;
  /** URL loopback của proxy lọc domain mà lệnh trong sandbox dùng để ra mạng. Vắng mặt: không có mạng. */
  proxyUrl?: string;
  /** Đường dẫn Unix domain socket trên host của proxy lọc domain nối cầu vào Linux bubblewrap `--unshare-net` (ADR 0123). */
  proxySocketPath?: string;
  /** Các thư mục tuyệt đối ngoài workspace được phép ghi file (`permissions.additionalDirectories`). */
  writableRoots?: string[];
  /** Các mẫu glob tuyệt đối mà lệnh không được đọc cũng không được ghi (`Read(...)` deny rule). */
  denyRead?: string[];
  /** Các mẫu glob tuyệt đối mà lệnh không được ghi (`Edit(...)` deny rule). */
  denyWrite?: string[];
}

/**
 * Một lệnh đã cấp quyền. `cwd` đã chuẩn hóa; `cwdRoots` có thể gồm đúng thư mục cwd bên ngoài
 * được duyệt cho lời gọi này, tách biệt với các gốc được phép ghi của OS sandbox.
 */
export interface CommandRequest {
  command: string;
  /** Metadata cấu thành đáng tin cậy; không bao giờ nhận từ tham số tool của model. */
  taskSessionId?: string;
  cwd: string;
  /**
   * Các thư mục bổ sung đã tin cậy cộng thêm cwd bên ngoài được cấp quyền cho lời gọi này.
   * Vẫn được đặt ngay cả khi bỏ qua `sandbox.writableRoots` (tắt sandbox, read-only hoặc lệnh
   * ngoại lệ). Runtime cho phép `cwd` nằm trong dự án hoặc các thư mục này. OS sandbox không đọc trường này.
   */
  cwdRoots?: string[];
  /** Thời hạn cứng: runtime chấm dứt toàn bộ cây tiến trình khi đến hạn này. */
  timeoutMs: number;
  maxOutputBytes: number;
  /** Host yêu cầu một bản ghi giới hạn riêng để lưu trữ bằng chứng đã cấp quyền. */
  captureOutput?: boolean;
  /** Thời gian chờ trước khi trả về session đang chạy (Codex yield_time_ms). Bỏ qua: chờ thoát hoặc hết hạn. */
  yieldTimeMs?: number;
  /** Mặc định `{mode:'read-only',network:false}` cho các runtime có trước ADR 0034. */
  sandbox?: CommandSandbox;
  /** Cấp phát pseudo-terminal thật bên trong sandbox (Codex `tty`). */
  tty?: boolean;
  /** Shell nằm trong danh sách được duyệt của runtime (Codex `shell`); mặc định bash. */
  shell?: 'bash' | 'sh';
  /** Khởi động login-shell chỉ từ hồ sơ tin cậy của image (Codex `login`). */
  login?: boolean;
  onOutput?: (chunk: CommandOutputChunk) => void;
}

export interface CommandLifecycle {
  leader: 'not-started' | 'exited' | 'unconfirmed';
  stopRequested: boolean;
  output: 'closed' | 'cut-off';
  /** Trạng thái terminated đòi hỏi xác nhận thoát từ một PID namespace đã kiểm chứng. */
  descendants: 'not-started' | 'unconfirmed' | 'terminated';
}

export interface CommandOutcome {
  kind: 'exited' | 'timeout' | 'cancelled' | 'spawn-failed' | 'running' | 'unconfirmed';
  sessionId?: string;
  exitCode: number | null;
  signal: string | null;
  output: string;
  /** Bằng chứng nội bộ giới hạn theo từng luồng. Đầu ra PTY được gộp vào stdout. */
  stdout?: string;
  stderr?: string;
  orphanWarning?: string;
  omittedBytes: number;
  /** Bản ghi nội bộ để dispatcher lọc sạch và lưu trữ. Không bao giờ phát ra luồng trực tiếp hay kết quả tool. */
  capturedOutput?: {stdout: string; stderr: string; omittedBytes: number};
  durationMs: number;
  lifecycle?: CommandLifecycle;
  /** Bản thân trình bọc sandbox gặp lỗi (profile sai, thiếu binary); lệnh chưa bao giờ chạy. */
  sandboxFailed?: boolean;
  /** Lệnh đã chạy và thất bại theo dấu hiệu giống bị sandbox chặn (Codex is_likely_sandbox_denied). */
  sandboxDenied?: boolean;
}

export type RuntimeAvailability = {ok: true} | {ok: false; reason: string};

/** Những gì một runtime khả dụng có thể cưỡng chế. Yêu cầu vượt phạm vi này bị từ chối, không hạ cấp. */
export interface CommandRuntimeCapabilities {
  modes: CommandSandbox['mode'][];
  network: boolean;
  tty: boolean;
  /** Runtime có thể chạy một lệnh đã duyệt tường minh mà không dùng sandbox (ADR 0053). */
  unsandboxed?: boolean;
  shells: NonNullable<CommandRequest['shell']>[];
  /** Các công cụ có sẵn bên trong image sandbox, dùng cho mô tả hiển thị với model. */
  tools: string[];
}

/** Thông tin khởi chạy của session thuộc sở hữu. Quyền ghi stdin được xét dựa trên đây (Codex stdin_approval). */
export interface CommandSessionInfo {
  cwd: string;
  command: string;
  /** Bị bỏ qua bởi các runtime trước ADR-0034: xử lý như session pipe khởi chạy chế độ read-only. */
  tty?: boolean;
  sandbox?: CommandSandbox;
  /** True ngay khi tiến trình bên dưới đã thoát và đang chờ thu thập đầu ra cuối. */
  ended?: boolean;
}

/**
 * Port thực thi được tiêm vào (ADR 0022/0034). Dispatcher quyết định và ghi audit; runtime chỉ
 * khởi chạy lệnh đã duyệt trong OS sandbox của mình. `id` thay đổi mỗi khi policy cố định của
 * runtime đổi, nên phê duyệt gắn với nó không thể dùng lại cho sandbox khác.
 */
/**
 * Tiến trình trợ giúp sống lâu (như language server, ADR 0043) do command runtime khởi chạy bên
 * trong OS sandbox: workspace chỉ đọc, không mạng, HOME/TMPDIR riêng. Dùng stdio thô, không PTY.
 */
export interface ServiceProcess {
  readonly pid: number | undefined;
  write(data: Uint8Array): void;
  onData(listener: (chunk: Uint8Array) => void): void;
  onExit(listener: (code: number | null) => void): void;
  /** Dừng nhóm tiến trình (SIGTERM, rồi SIGKILL). */
  kill(): void;
}

/** Bộ lọc stdin/stdout do host chuẩn bị. Dispatcher phải cấp quyền đúng argv trước khi chạy. */
export interface CommandFilterRequest {
  argv: [string, ...string[]];
  cwd: string;
  stdin: string;
  sandbox: CommandSandbox;
}

export type CommandFilterOutcome =
  | {kind: 'ok'; stdout: Uint8Array}
  | {kind: 'exited'; exitCode: number | null}
  | {kind: 'timeout' | 'oversized' | 'unavailable'};

export interface CommandRuntime {
  readonly id: string;
  /** Mô tả dễ đọc hiển thị trong hộp thoại xin duyệt. */
  readonly label: string;
  availability(): RuntimeAvailability;
  capabilities?(): CommandRuntimeCapabilities;
  run(request: CommandRequest, signal?: AbortSignal): Promise<CommandOutcome>;
  /** Chạy trực tiếp argv có giới hạn trong OS sandbox, không qua shell, PTY, luồng trực tiếp hay mạng. */
  runFilter?(request: CommandFilterRequest, signal?: AbortSignal): Promise<CommandFilterOutcome>;
  session?(id: string): CommandSessionInfo | undefined;
  writeStdin?(
    id: string,
    chars: string,
    yieldTimeMs: number,
    signal?: AbortSignal,
    interrupt?: 'SIGINT' | 'SIGTERM',
    onOutput?: (chunk: CommandOutputChunk) => void,
  ): Promise<CommandOutcome>;
  /** Lấy snapshot không tiêu thụ của các tác vụ nền đang chạy. Không bao giờ khởi tạo tiến trình. */
  backgroundTasks?(): BackgroundTask[];
  observeBackgroundTasks?(listener: (event: BackgroundTaskEvent) => void): () => void;
  /** Nhả session tiền cảnh đang chờ mà không làm thay đổi tiến trình hay thời hạn của nó. */
  backgroundCurrentTask?(sessionId?: string): BackgroundTask | undefined;
  /** Dừng một session hiện có thuộc sở hữu; trả false với tác vụ đã xong hoặc không rõ. */
  stopBackgroundTask?(id: string): Promise<boolean>;
  /** Đổi kích thước một session PTY thuộc sở hữu; từ chối với session pipe. */
  resize?(id: string, cols: number, rows: number): void;
  /**
   * Khởi chạy tiến trình trợ giúp trong sandbox (ADR 0043): luôn chỉ đọc và không mạng; `cwd` phải
   * là thư mục thuộc workspace. Undefined trên các runtime không có sandbox gốc.
   */
  spawnService?(argv: string[], cwd: string): ServiceProcess;
  /** Đóng nhận lệnh mới và dọn các phiên chạy sở hữu; không đảm bảo cô lập tiến trình con. */
  shutdown?(): Promise<void>;
}

/** Chỉ kiểm tra sự hiện diện của phụ thuộc, không phải bằng chứng cô lập OS sandbox. */
export interface SandboxDependenciesReport {
  platform: string;
  items: {name: 'seatbelt' | 'ripgrep' | 'bwrap' | 'socat'; ok: boolean; detail?: string}[];
}
