/** Chỉ chứa đầu ra thu giữ đã redact. Handle dùng định danh bằng chứng, không bao giờ cấp quyền truy cập. */
export interface OutputArchiveScope {
  workspace: string;
  session: string;
  inheritedSessions?: readonly string[];
}
export interface OutputArchiveSource {
  tool: string;
  kind: 'read' | 'search' | 'command' | 'web' | 'mcp';
  target: string;
  /** Định danh thế hệ của MCP server/hub đang chạy được gắn tại thời điểm thu giữ. */
  identity?: string;
  /** Producer đã lược bỏ bớt byte trước đó (ví dụ ghi phần đầu/đuôi của lệnh). */
  truncated: boolean;
}
export interface ArchivedToolOutput {
  outputId: string;
  source: OutputArchiveSource;
  content: string;
  permissionContext: string;
  sourceTruncated: boolean;
}
export interface ToolOutputArchive {
  put(scope: OutputArchiveScope, output: Omit<ArchivedToolOutput, 'outputId'>): string;
  get(scope: OutputArchiveScope, outputId: string): ArchivedToolOutput | undefined;
  /** Kiểm tra chỉ dựa trên metadata để chiếu ngữ cảnh. Lượt truy xuất thực tế vẫn phải kiểm quyền caller. */
  has?(scope: OutputArchiveScope, outputId: string, permissionContext: string): boolean;
}
