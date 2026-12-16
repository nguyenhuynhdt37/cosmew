import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import type {WorkspaceRoot} from './paths';

/** Những gì lệnh chạy trong sandbox không được thấy hay sửa bên trong điểm gắn workspace trực tiếp (ADR 0034). */
export interface ExecutionMasks {
  /** Các file bị thay bằng file rỗng chỉ đọc (bí mật). Tương đối theo workspace, phân tách bằng `/`. */
  hiddenFiles: string[];
  /** Các thư mục bị thay bằng thư mục rỗng chỉ đọc (trạng thái Cosmew, file tạm patch). */
  hiddenDirectories: string[];
  /** Các mục được gắn chỉ đọc đè lên nội dung thật (siêu dữ liệu Git). */
  readOnly: string[];
  entries: number;
}

export type MaskDecision = 'hide' | 'read-only' | 'keep';

/**
 * Duyệt workspace mà không đi theo symlink (kiểu Dirent lấy từ thư mục chứ không từ
 * đích) và phân loại từng mục. Không đi xuống thư mục ẩn hoặc chỉ đọc. Quá trình duyệt
 * có giới hạn; cây vượt ngưỡng hoặc đường dẫn không biểu diễn được thành đích gắn sẽ lỗi
 * đóng (fail-closed) thay vì khởi chạy với bí mật chưa được che.
 */
export function scanExecutionMasks(
  workspace: WorkspaceRoot,
  classify: (relative: string, directory: boolean) => MaskDecision,
  limits: {maxEntries: number; maxMasks: number} = {maxEntries: 250_000, maxMasks: 512},
  signal?: AbortSignal,
): ExecutionMasks {
  const masks: ExecutionMasks = {hiddenFiles: [], hiddenDirectories: [], readOnly: [], entries: 0};
  const unsafe = /[,"\n\r\u0000]/;
  const visit = (relative: string) => {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = readdirSync(relative ? join(workspace.root, relative) : workspace.root, {withFileTypes: true});
    } catch {
      throw new FutrynError('POLICY');
    }
    for (const entry of entries) {
      if (++masks.entries > limits.maxEntries) throw new FutrynError('BUDGET');
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      // Symlink không bao giờ là đích che phủ: runtime sẽ phân giải đích bên trong container.
      if (entry.isSymbolicLink()) continue;
      const directory = entry.isDirectory();
      const decision = classify(path, directory);
      if (decision !== 'keep') {
        if (unsafe.test(path)) throw new FutrynError('POLICY');
        if (decision === 'read-only') masks.readOnly.push(path);
        else if (directory) masks.hiddenDirectories.push(path);
        else if (entry.isFile()) masks.hiddenFiles.push(path);
        else throw new FutrynError('POLICY');
        if (masks.hiddenFiles.length + masks.hiddenDirectories.length + masks.readOnly.length > limits.maxMasks)
          throw new FutrynError('BUDGET');
        continue;
      }
      if (directory) visit(path);
    }
  };
  visit('');
  return masks;
}
