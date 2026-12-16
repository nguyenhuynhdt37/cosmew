import {FutrynError} from '@cosmew/contracts';

export type WorktreeRefusal = 'not-a-repository' | 'git-unavailable' | 'no-commit' | 'create-failed';

export class WorktreeError extends FutrynError {
  constructor(readonly reason: WorktreeRefusal) {
    super(reason === 'create-failed' ? 'STORAGE' : 'UNSUPPORTED');
  }
}

export interface WorktreeInfo {
  /** Đường dẫn tuyệt đối chuẩn hoá của thư mục worktree (workspace và gốc ghi duy nhất của tiến trình con). */
  path: string;
  branch: string;
  baseCommit: string;
  /** Thư mục Git chung của repository chính; lệnh được phép đọc (không bao giờ được ghi). */
  gitCommonDir: string;
  repositoryRoot: string;
}

export interface WorktreeFinish {
  /** Trả về true khi worktree chứa thay đổi chưa commit hoặc commit mới vượt qua mốc gốc. */
  changed: boolean;
  /** Trả về true khi worktree (không đổi) và nhánh của nó đã bị xoá. */
  removed: boolean;
}

export interface PruneOrphanWorktreesOptions {
  /** Tuổi tối thiểu (ms) trước khi worktree không đổi bị coi là mồ côi. Mặc định 1 giờ. */
  maxAgeMs?: number;
  /** Các agent ID thuộc session đang chạy tuyệt đối không được dọn bỏ. */
  activeAgentIds?: ReadonlySet<string>;
  /** Hàm ghi đè đồng hồ tuỳ chọn (epoch ms) phục vụ kiểm thử tất định. */
  now?: number;
}

export interface PruneOrphanWorktreesResult {
  removed: string[];
  kept: string[];
}

export const DEFAULT_ORPHAN_WORKTREE_MAX_AGE_MS = 60 * 60 * 1000;

export interface GitWorktreesOptions {
  workspaceRoot: string;
  /**
   * Thư mục cha chứa các thư mục worktree theo từng repository. Host truyền một thư mục cạnh trạng thái
   * người dùng của Cosmew (`~/.futryn-worktrees`, ngang hàng thư mục state vì policy cấm tiến trình con
   * truy cập thư mục state); phương án fallback là thư mục riêng theo user trong temp OS, không dùng
   * đường dẫn cố định chung. Mọi cấp tạo hoặc dùng phải là thư mục thật thuộc user hiện tại
   * với quyền 0700 (từ chối symlink và chủ sở hữu khác).
   */
  baseDirectory?: string;
}

export interface WorktreeGitResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type WorktreeGitRunner = (cwd: string, args: string[], overrides?: string[]) => WorktreeGitResult;
