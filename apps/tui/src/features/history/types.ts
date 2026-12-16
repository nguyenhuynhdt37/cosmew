export type HistoryScope = 'session' | 'project' | 'everywhere';

export interface HistoryProps {
  query: string;
  scope?: HistoryScope;
  timestamps?: readonly string[];
  /** Các prompt khớp, xếp mới nhất trước (xem `filterHistory`). */
  matches: readonly string[];
  selected?: number;
  width?: number;
  /** Thông báo một dòng thay thế phần trợ giúp phím (ví dụ "Not implemented"). */
  notice?: string;
  rows?: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
  onScroll?: (delta: number) => void;
}

export interface HistoryRowProps {
  entry: string;
  index: number;
  active: boolean;
  query: string;
  hasTimestamps: boolean;
  timestamp?: string;
  width: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
}
