import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import type {WorkspaceRoot} from './paths';
import {gitArgs, gitEnvironment, trustedGitExecutable} from '../git/trusted-git';

export interface FileListing {
  /** Đường dẫn tương đối theo workspace dùng dấu phân tách `/`, đã sắp xếp. */
  files: string[];
  /** Trả về true khi quá trình duyệt dừng lại do chạm `maxEntries` hoặc quá hạn. */
  incomplete: boolean;
}

/**
 * Cấu hình repository là dữ liệu không tin cậy: `core.fsmonitor` chỉ định chương trình Git chạy khi liệt kê
 * file, nên repository mở ra có thể chạy mã ngoài sandbox. Vì vậy bước liệt kê gọi
 * binary Git hệ thống đáng tin với fsmonitor/hooks/config toàn cục-hệ thống/giao thức đều tắt và
 * từ chối bare repository ngầm định (ADR 0037).
 */
function runTrustedGit(
  workspace: WorkspaceRoot,
  args: string[],
  options: {stdin?: Buffer; stdout: 'pipe' | 'ignore'; stderr: 'pipe' | 'ignore'; literalPathspecs?: boolean},
): {exitCode: number; stdout: string; stderr: string} | null {
  const executable = trustedGitExecutable(workspace.root);
  if (!executable) return null;
  // `git check-ignore` từ chối `--literal-pathspecs` (`pathspec magic not supported by this command`);
  // giữ lại mọi cờ tăng cường bảo mật khác từ `gitArgs`.
  const argv = options.literalPathspecs
    ? gitArgs({args})
    : gitArgs({args}).filter(arg => arg !== '--literal-pathspecs');
  try {
    const result = Bun.spawnSync([executable, ...argv], {
      cwd: workspace.root,
      env: gitEnvironment(),
      ...(options.stdin ? {stdin: options.stdin} : {}),
      stdout: options.stdout,
      stderr: options.stderr,
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout ? Buffer.from(result.stdout).toString('utf8') : '',
      stderr: result.stderr ? Buffer.from(result.stderr).toString('utf8') : '',
    };
  } catch {
    return null;
  }
}

/** Thư mục phụ thuộc, sản phẩm build và VCS không bao giờ được coi là phạm vi dự án (đánh giá bảo mật W1.5). */
export const VENDORED_DIRECTORIES: readonly string[] = [
  'node_modules',
  'vendor',
  '.git',
  'dist',
  'build',
  'target',
  '.venv',
];

/**
 * Xác định thư mục tương đối theo workspace có phải nội dung bên thứ ba hay bị ignore không: bất kỳ phân đoạn nào
 * thuộc thư mục vendored, hoặc Git (chạy với các cờ bảo mật trên) báo bị ignore. Văn bản repository
 * ở đó không bao giờ trở thành chỉ dẫn dự án. Khi Git lỗi (không phải repo, thiếu git) chỉ còn
 * danh sách vendored.
 */
export function ignoredDirectory(workspace: WorkspaceRoot, relative: string): boolean {
  if (relative === '.' || !relative) return false;
  const segments = relative.split('/');
  if (segments.some(segment => VENDORED_DIRECTORIES.includes(segment.toLowerCase()))) return true;
  const git = runTrustedGit(workspace, ['check-ignore', '-q', '--', `${relative}/`], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  return git?.exitCode === 0;
}

/**
 * Phiên bản chạy theo lô của `ignoredDirectory`: kiểm tra nhiều thư mục tương đối với tối đa một lần gọi
 * `git check-ignore --stdin -z` tăng cường bảo mật thay vì spawn Git cho từng thư mục.
 */
export function ignoredDirectories(workspace: WorkspaceRoot, relatives: readonly string[]): Set<string> {
  const ignored = new Set<string>();
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const relative of relatives) {
    if (!relative || relative === '.' || seen.has(relative)) continue;
    seen.add(relative);
    const segments = relative.split('/');
    if (segments.some(segment => VENDORED_DIRECTORIES.includes(segment.toLowerCase()))) ignored.add(relative);
    else candidates.push(relative);
  }
  if (!candidates.length) return ignored;
  const git = runTrustedGit(workspace, ['check-ignore', '--stdin', '-z'], {
    stdin: Buffer.from(candidates.map(item => `${item}/\0`).join(''), 'utf8'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (!git) return ignored;
  if (git.exitCode === 0) {
    for (const raw of git.stdout.split('\0')) {
      if (!raw) continue;
      ignored.add(raw.endsWith('/') ? raw.slice(0, -1) : raw);
    }
  } else if (git.exitCode !== 1 && !git.stderr.startsWith('fatal: not a git repository (')) {
    // Git huỷ cả lô nếu gặp một đường dẫn xấu (vd vượt qua symlink); không bao giờ để điều đó
    // làm mất trạng thái ignore của các mục khác: kiểm tra riêng từng ứng viên giống helper đơn lẻ.
    for (const relative of candidates) if (ignoredDirectory(workspace, relative)) ignored.add(relative);
  }
  return ignored;
}

/**
 * Các file mà tool được tìm kiếm: file đã track và untracked chưa bị ignore lấy từ Git khi gốc là
 * repository, ngược lại duyệt cây bỏ qua `.git` và không bao giờ đi theo thư mục symlink.
 */
export function listWorkspaceFiles(
  workspace: WorkspaceRoot,
  options: {directory?: string; maxEntries?: number; deadline?: number} = {},
): FileListing {
  const maxEntries = options.maxEntries ?? 50000;
  const deadline = options.deadline ?? Date.now() + 30000;
  const directory = options.directory === undefined ? undefined : workspace.resolve(options.directory);
  if (directory && directory.kind !== 'directory') return {files: [], incomplete: false};
  const prefix = directory && directory.relative !== '.' ? directory.relative : '';
  const git = runTrustedGit(
    workspace,
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', ...(prefix ? ['--', prefix + '/'] : [])],
    {
      stdout: 'pipe',
      stderr: 'ignore',
      literalPathspecs: true,
    },
  );
  if (git?.exitCode === 0) {
    const all = git.stdout.split('\0').filter(Boolean);
    const files = [...new Set(all)].filter(path => !path.split('/').some(part => part.toLowerCase() === '.git')).sort();
    return {files: files.slice(0, maxEntries), incomplete: files.length > maxEntries};
  }
  const files: string[] = [];
  let incomplete = false;
  const walk = (dir: string, prefix: string) => {
    if (incomplete) return;
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= maxEntries || Date.now() > deadline) {
        incomplete = true;
        return;
      }
      if (entry.name.toLowerCase() === '.git' || entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (entry.isFile()) files.push(rel);
    }
  };
  walk(directory?.absolute ?? workspace.root, prefix);
  return {files: files.sort(), incomplete};
}
