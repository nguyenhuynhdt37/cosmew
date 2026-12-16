import type {DiffLine} from './diff-logic';
export interface DiffProps {
  diff: string;
  maxLines?: number;
  expanded?: boolean;
  onToggle?: () => void;
  isActive?: boolean;
  width?: number;
}
type DiffViewInput = {diff: string; lines?: never} | {diff?: never; lines: readonly DiffLine[]};
export type DiffViewProps = DiffViewInput & {
  /** Chiều rộng toàn bộ hàng bao gồm cả lề số dòng. */
  width: number;
  /**
   * `update`: ` 1 -hello` / ` 1 +HELLO` / ` 2  world` kèm màu nền thêm/xoá.
   * `new`: các dòng đánh số của file mới tạo, không có cột dấu và không tô nền.
   */
  variant?: 'update' | 'new';
  /** Số hàng logic hiển thị trước `… +N lines`; hiển thị mọi hàng nếu bỏ trống. */
  maxLines?: number;
  offset?: number;
  viewportRows?: number;
  onRowCount?: (count: number) => void;
  language?: string;
  showHunks?: boolean;
  foldHint?: boolean;
  tailLines?: number;
  windowRows?: boolean;
};
