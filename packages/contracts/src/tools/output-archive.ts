/** Redacted captured output only. Handles identify evidence; they never authorize access. */
export interface OutputArchiveScope {
  workspace: string;
  session: string;
  inheritedSessions?: readonly string[];
}
export interface OutputArchiveSource {
  tool: string;
  kind: 'read' | 'search' | 'command' | 'web' | 'mcp';
  target: string;
  /** Live MCP server/hub generation identity bound at capture time. */
  identity?: string;
  /** Producer already omitted bytes (for example command head/tail capture). */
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
  /** Metadata-only check for context projection. Actual retrieval must still authorize the caller. */
  has?(scope: OutputArchiveScope, outputId: string, permissionContext: string): boolean;
}
