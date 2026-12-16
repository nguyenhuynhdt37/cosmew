export type ReportKind = 'status' | 'usage' | 'context';

export interface ReportState {
  /** Dòng đầu tiên hiển thị sau khi xuống dòng. */
  offset: number;
  /** Hiển thị phân tích đầy đủ thay vì bản tóm tắt. */
  details: boolean;
}

export interface UseUsageOptions {
  kind?: ReportKind;
  draft?: string;
  onClose(): void;
  isActive?: boolean;
}

export interface UsageState {
  readonly kind: ReportKind;
  /** Các dòng báo cáo thuần (cho caller headless, test); tính theo nhu cầu vì các panel tự vẽ giao diện riêng. */
  readonly rows: readonly string[];
  readonly details: boolean;
  readonly offset: number;
}

export interface UsageProps {
  state: UsageState;
  width?: number;
  visibleRows?: number;
}

export interface ContextDetailsViewProps {
  rows: readonly string[];
  offset: number;
  width?: number;
  visibleRows?: number;
}

export const REPORT_TITLES: Record<ReportKind, string> = {
  usage: 'Session usage',
  context: 'Context window',
  status: 'Session status',
};
