import type {TranscriptViewportProps} from '../types';

export type {TranscriptViewportProps};

export interface ViewportDetailedBarProps {
  width: number;
  isActive: boolean;
  searching: boolean;
  legend: boolean;
  query: string;
  onQueryChange: (value: string) => void;
  matchCount: number;
  currentMatch: number;
  building: boolean;
  editorName?: string;
  viewerStatus?: string;
  working?: boolean;
  dialogWaiting?: boolean;
  inline?: boolean;
  itemCount: number;
  showAll: boolean;
  onExitDetailed?: () => void;
  onToggleShowAll: () => void;
  onOpenEditor?: () => void;
  onOpenSearch: () => void;
  onCloseSearch: (keep: boolean) => void;
  onToggleHelp: () => void;
  onNextMatch: () => void;
  onPreviousMatch: () => void;
}
