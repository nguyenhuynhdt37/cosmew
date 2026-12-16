import {readdirSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';

/**
 * Các góc nhìn workspace chỉ đọc cho TUI: danh sách chọn `@file` và báo cáo `/diff`. Cả hai không phải
 * tool và không gửi tới model; tên tệp và nội dung không tin cậy đều được làm sạch trước khi hiển thị.
 */

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.cosmew',
  '.hannes',
  '.futryn',
  'dist',
  '.DS_Store',
  '.codegraph',
]);

/** Tệp workspace cho bộ chọn `@file`: giới hạn độ sâu và số lượng, bỏ qua các thư mục build/VCS phổ biến. */
export function scanWorkspaceFiles(workspaceRoot: string, query?: string, limit = 250): string[] {
  const root = resolve(workspaceRoot);
  const results: string[] = [];
  const q = query?.trim().toLowerCase() ?? '';

  const walk = (dir: string, depth: number) => {
    if (depth > 5 || results.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(dir, {withFileTypes: true});
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      const relPath = relative(root, fullPath).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        if (!q || relPath.toLowerCase().includes(q)) {
          results.push(relPath);
        }
      }
    }
  };

  walk(root, 0);
  return results.sort();
}

export {computeWorkspaceGitDiff, refreshWorkspaceGitDiff} from '@cosmew/workspace';
