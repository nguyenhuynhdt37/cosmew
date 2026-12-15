import type {JSX} from '@opentui/solid';
import type {TranscriptItem as Item} from './model';
import type {TranscriptTailSource} from './use-transcript';

export interface TranscriptProps {
  items: readonly Item[];
  width?: number;
  isActive?: boolean;
  liveItems?: number;
  /** Change on session/reset; Static is append-only. */
  historyKey?: string;
  focusedId?: string;
  onFocusChange?: (id: string) => void;
  expandedByItem?: ReadonlyMap<string, ReadonlySet<string>>;
  animate?: boolean;
  /** Explicit bounded history inspection: 0 = newest page, disables Static. */
  historyOffset?: number;
  /**
   * Render every passed item in the live tree. IntegratedShell owns the single Static
   * transcript and passes only its live items here, so this path must not archive them.
   */
  bounded?: boolean;
  liveRows?: number;
  showSpinner?: boolean;
  tailStream?: TranscriptTailSource;
  /** Ctrl+O detailed transcript (see `useDetailedTranscript`). */
  detailed?: boolean;
  /** User `verbose` preference: expands tool output in normal view while keeping the composer visible. */
  verbose?: boolean;
  showTurnDuration?: boolean;
  showAll?: boolean;
  /** Virtual history owns its window and disables the legacy show-all window (B4/B7). */
  virtualScroll?: boolean;
  searchMatch?: {id: string; start: number; end: number; text: string};
  searchQuery?: string;
  model?: string;
  formatTime?: (ms: number) => string;
}

export interface TranscriptItemProps {
  item: Item;
  width?: number;
  focusedId?: string;
  expandedIds?: ReadonlySet<string>;
  animate?: boolean;
  /** Overrides the streaming tail with the host's live-row budget. */
  liveRows?: number;
  showSpinner?: boolean;
  tailStream?: TranscriptTailSource;
  /** Ctrl+O: every tool as `⏺ Bash(cmd)` with its full result, reasoning open and a `<time> <model>` header per answer. */
  detailed?: boolean;
  verbose?: boolean;
  showTurnDuration?: boolean;
  /** Model name for the detailed header when the item does not carry one. */
  searchMatch?: {id: string; start: number; end: number; text: string};
  searchQuery?: string;
  model?: string;
  /** Clock formatter for `done 11:00 PM` and the detailed header; injectable for tests. */
  formatTime?: (ms: number) => string;
}

export interface TranscriptViewportProps extends TranscriptProps {
  rows?: number;
  activityKeys?: boolean;
  children?: JSX.Element;
  trailing?: JSX.Element;
  onExitDetailed?: () => void;
  onOpenEditor?: () => void;
  onDumpScrollback?: () => void;
  editorName?: string;
  inline?: boolean;
  onActivityFocus?: (id: string | undefined) => void;
  onScrollBack?: (rows: number) => void;
  onScrollInput?: () => void;
  footerPrefix?: JSX.Element;
  viewerStatus?: string;
  working?: boolean;
  dialogWaiting?: boolean;
}
