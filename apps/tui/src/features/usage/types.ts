export type ReportKind = 'status' | 'usage' | 'context';

export interface ReportState {
  /** First visible wrapped row. */
  offset: number;
  /** Show the full breakdown instead of the summary. */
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
  /** Plain report rows (headless callers, tests); computed on demand, the panels draw their own views. */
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
