import type {Accessor, Setter} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import type {useRenderer} from '@opentui/solid';
import type {ActivityAnchor} from '../activity';
import type {TranscriptItem} from '../model';
import type {SearchIndex, SearchMatch} from '../search';
import type {TranscriptViewportProps} from '../types';
import type {useTranscriptViewport} from './use-virtual-window';

export type {TranscriptViewportProps};

export interface ViewportScrollInput {
  renderer: ReturnType<typeof useRenderer>;
  window: ReturnType<typeof useTranscriptViewport>;
  viewport: {
    sourceItems: Accessor<readonly TranscriptItem[]>;
    width: Accessor<number>;
    rows: Accessor<number>;
    detailed: Accessor<boolean>;
    verbose: Accessor<boolean>;
    showTurnDuration: Accessor<boolean | undefined>;
    isActive: Accessor<boolean>;
    leadingRows: Accessor<number>;
  };
  scrollState: {
    scroll: Accessor<ScrollBoxRenderable | undefined>;
    setScroll: Setter<ScrollBoxRenderable | undefined>;
    top: Accessor<number>;
    setTop: Setter<number>;
    viewRows: Accessor<number>;
    setViewRows: Setter<number>;
    setBack: Setter<number>;
    setLayoutRevision: Setter<number>;
  };
  anchors: {
    items: Map<string, Renderable>;
    prompts: Map<string, Renderable>;
    activities: Map<string, ActivityAnchor>;
  };
  selection: {
    focused: Accessor<string | undefined>;
    setFocused: Setter<string | undefined>;
  };
  search: {
    query: Accessor<string>;
    highlight: Accessor<{id: string; start: number; end: number; text: string} | undefined>;
    match: Accessor<SearchMatch | undefined>;
    index: Accessor<SearchIndex>;
  };
  callbacks: {
    onScrollBack: () => ((rows: number) => void) | undefined;
    onScrollInput: () => (() => void) | undefined;
  };
}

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
