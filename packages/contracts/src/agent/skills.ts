export const SKILL_VISIBILITIES = ['on', 'name-only', 'user-invocable-only', 'off'] as const;
export type SkillVisibility = (typeof SKILL_VISIBILITIES)[number];

/** S3 / ADR 0056: danh mục không chứa nội dung; metadata không bao giờ cấp quyền. */
export interface SkillMetadata {
  name: string;
  description: string;
  path: string;
  directory: string;
  shortPath: string;
  source: 'project' | 'user' | 'system';
  disableModelInvocation: boolean;
  visibility?: SkillVisibility;
  argumentHint?: string;
  /** Phân biệt skill `SKILL.md` với lệnh prompt `.cosmew/.claude/commands/*.md` (ADR 0124). */
  kind?: 'skill' | 'command';
  /** ID plugin đã cài khi skill hoặc lệnh bắt nguồn từ một plugin người dùng (ADR 0125). */
  pluginId?: string;
}
export interface SkillDiagnostic {
  path?: string;
  code: string;
}
export interface SkillsReport {
  skills: SkillMetadata[];
  errors: SkillDiagnostic[];
  warnings: SkillDiagnostic[];
}
/** Core chỉ nhìn thấy port được tiêm này. Phần thân văn bản là dữ liệu phạm vi người dùng, cục bộ theo turn. */
export interface SkillsPort {
  /** Tên phương thức kế thừa: metadata danh mục cho ngữ cảnh người dùng/dự án không tin cậy, không bao giờ là ModelRequest.instructions. */
  instructions(): string;
  loadPrompt(prompt: string, signal?: AbortSignal): Promise<string[]>;
}
