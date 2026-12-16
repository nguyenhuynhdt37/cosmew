export type ProjectInstructionKind = 'instruction' | 'import' | 'rule';

/** Hướng dẫn dự án là ngữ cảnh yêu cầu ở phạm vi người dùng, không bao giờ là sự cấp quyền. */
export interface ProjectContextOptions {
  workingDirectory?: string;
  maxBytes?: number;
  maxFileBytes?: number;
}
export interface ProjectInstructionSource {
  path: string;
  canonicalPath: string;
  scope: string;
  hash: string;
  bytes: number;
  fileBytes: number;
  truncated: boolean;
  /** Loại nguồn gốc của tệp chỉ dẫn này (Contract 1.69, ADR 0124). */
  kind?: ProjectInstructionKind;
  /** Mẫu glob đường dẫn tùy chọn cho các tệp quy tắc theo đường dẫn (`.cosmew/rules/*.md`). */
  paths?: string[];
}
export interface ProjectContextDiagnostic {
  code: string;
  path?: string;
}
export interface ProjectContextReport {
  root: string;
  workingDirectory: string | null;
  sources: ProjectInstructionSource[];
  diagnostics: ProjectContextDiagnostic[];
  budgetBytes: number;
  usedBytes: number;
  fingerprint: string;
  loadedAt: string;
}
export interface ProjectContextSnapshot extends ProjectContextReport {
  /** Một tin nhắn ngữ cảnh người dùng đầy đủ có giới hạn; rỗng khi không nạp được nội dung nào. */
  content: string;
}
export interface ProjectContextPort {
  /** Giá trị null nghĩa là workspace chưa được phê duyệt; không được phép thực hiện quét tìm. */
  load(signal?: AbortSignal): Promise<ProjectContextSnapshot | null>;
}
export type ProjectInstructionReadResult =
  | {status: 'ok'; content: string; canonicalPath: string; fileBytes: number; truncated: boolean}
  | {status: 'missing' | 'denied' | 'error'; code: string};
export interface ProjectInstructionReader {
  read(
    path: string,
    maxBytes: number,
    signal?: AbortSignal,
    kind?: ProjectInstructionKind,
  ): Promise<ProjectInstructionReadResult>;
}
