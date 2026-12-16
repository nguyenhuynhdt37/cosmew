export type HistoryScope = 'session' | 'project' | 'everywhere';

export const HISTORY_SCOPES: readonly HistoryScope[] = ['session', 'project', 'everywhere'];

export interface HistoryProps {
  query: string;
  /** Vị trí con trỏ UTF-16 bên trong `query`; mặc định ở cuối chuỗi. */
  queryCursor?: number;
  scope?: HistoryScope;
  timestamps?: readonly string[];
  /** Các prompt khớp, xếp mới nhất trước (xem `filterHistory`). */
  matches: readonly string[];
  /** Tổng số bản ghi trước khi lọc theo `query` (để hiển thị bộ đếm `1/N`). */
  totalEntries?: number;
  selected?: number;
  width?: number;
  /** Thông báo một dòng thay thế phần trợ giúp phím (ví dụ "Not implemented"). */
  notice?: string;
  rows?: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
  onScroll?: (delta: number) => void;
  onScopeChange?: (scope: HistoryScope) => void;
  onClearQuery?: () => void;
}

export interface HistoryRowProps {
  entry: string;
  index: number;
  active: boolean;
  query: string;
  hasTimestamps: boolean;
  timestamp?: string;
  width: number;
  language: 'en' | 'vi';
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
}
