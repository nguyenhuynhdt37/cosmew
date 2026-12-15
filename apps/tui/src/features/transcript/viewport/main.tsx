/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, Show} from 'solid-js';
import type {Renderable, ScrollBoxRenderable} from '@opentui/core';
import {useRenderer, type JSX} from '@opentui/solid';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTranslateText} from '../../../contexts/ui-language';
import {PromptAnchors, SearchAnchors, TranscriptMeasurements, TranscriptToggleKey} from '../contexts';
import {ActivityNavigation, type ActivityAnchor} from '../activity';
import {ScrollCoordinates} from '../../../ui/primitives/windowed-rows';
import {Transcript, type TranscriptProps} from '../main';
import {useTranscriptViewport} from './use-virtual-window';
import {useViewportSearch} from './use-viewport-search';
import {useSelectionDrag} from './use-selection-drag';
import {useViewportScroll} from './use-viewport-scroll';
import {useViewportKeys} from './use-viewport-keys';
import {ViewportDetailedBar} from './detailed-bar';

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

/** Native sticky scroll, logical placeholders and the detailed viewer share one central keymap. */
export function TranscriptViewport(props: TranscriptViewportProps) {
  const terminal = useTerminalSize();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const width = () => props.width ?? terminal().columns;
  const rows = () => Math.max(1, props.rows ?? terminal().rows - 8);
  const sourceItems = createMemo(() => props.items);
  const [leading, setLeading] = createSignal<Renderable>();
  const leadingRows = () => {
    const node = leading();
    return node && !node.isDestroyed ? node.height : 0;
  };
  const [scroll, setScroll] = createSignal<ScrollBoxRenderable>();
  const [container, setContainer] = createSignal<Renderable>();
  createEffect(() => {
    const node = container();
    if (!node || node.isDestroyed) return;
    // OpenTUI's numeric dimension setter disables shrinking. Reapply it after
    // a width change so opening a side panel cannot expand this flex child to
    // the transcript's full content height and paint over the composer.
    node.width = width();
    node.height = props.inline ? 'auto' : (props.rows ?? 'auto');
    node.flexShrink = props.inline ? 0 : 1;
  });
  const [layoutRevision, setLayoutRevision] = createSignal(0);
  const [top, setTop] = createSignal(0);
  const [viewRows, setViewRows] = createSignal(rows());
  const [back, setBack] = createSignal(0);
  const renderer = useRenderer();
  const draggingSelection = useSelectionDrag(renderer);

  const [showAll, setShowAll] = createSignal(false);
  const [legend, setLegend] = createSignal(false);
  const [focused, setFocused] = createSignal<string>();
  const [expanded, setExpanded] = createSignal<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  const anchors = new Map<string, Renderable>();
  const prompts = new Map<string, Renderable>();
  const activities = new Map<string, ActivityAnchor>();
  createEffect(() => props.onActivityFocus?.(focused()));
  const expandHint = useBindingLabel('Transcript', 'transcript:toggleItem');
  const bottomKey = useBindingLabel('Scroll', 'scroll:bottom');
  const toggle = (itemId: string, id: string) =>
    setExpanded(previous => {
      const next = new Map(previous),
        ids = new Set(next.get(itemId));
      if (ids.has(id)) ids.delete(id);
      else ids.add(id);
      next.set(itemId, ids);
      setFocused(id);
      return next;
    });

  const search = useViewportSearch({
    sourceItems,
    width,
    detailed: () => !!props.detailed,
    working: () => !!props.working,
    onScrollInput: () => props.onScrollInput,
    onRevealMatch: found => scrollCtrl.revealMatch(found),
  });

  const window = useTranscriptViewport({
    items: () => sourceItems(),
    width,
    detailed: () => !!props.detailed,
    verbose: () => !!props.verbose,
    rows: () => (props.inline ? undefined : viewRows()),
    scrollTop: () => (back() > 0 ? top() - leadingRows() : undefined),
    anchors,
    highlightedId: () => search.highlight()?.id,
    showTurnDuration: () => props.showTurnDuration !== false,
  });

  const scrollCtrl = useViewportScroll({
    renderer,
    sourceItems,
    width,
    rows,
    detailed: () => !!props.detailed,
    verbose: () => !!props.verbose,
    showTurnDuration: () => props.showTurnDuration,
    isActive: () => props.isActive !== false,
    onScrollBack: () => props.onScrollBack,
    onScrollInput: () => props.onScrollInput,
    window,
    anchors,
    prompts,
    activities,
    leadingRows,
    scroll,
    setScroll,
    top,
    setTop,
    viewRows,
    setViewRows,
    setBack,
    setLayoutRevision,
    focused,
    setFocused,
    query: search.query,
    highlight: search.highlight,
    match: search.match,
    index: search.index,
  });

  createEffect(() => {
    props.detailed;
    scrollCtrl.resetAnchor();
    setShowAll(false);
    setLegend(false);
    search.reset();
  });

  useViewportKeys({
    active: () => props.isActive !== false && !search.searching(),
    inline: () => !!props.inline,
    detailed: () => !!props.detailed,
    activityKeys: () => props.activityKeys !== false,
    viewRows,
    move: scrollCtrl.move,
    scrollTop: scrollCtrl.scrollTop,
    bottom: scrollCtrl.bottom,
    toggleShowAll: () => {
      if (props.inline) setShowAll(value => !value);
    },
    toggleLegend: () => {
      setLegend(value => !value);
    },
    exitDetailed: () => {
      props.onExitDetailed?.();
    },
    openSearch: () => {
      props.onScrollInput?.();
      search.setSearching(true);
    },
    cycleMatch: search.cycle,
    jumpPrompt: scrollCtrl.prompt,
    openEditor: () => {
      props.onOpenEditor?.();
    },
    dumpScrollback: () => {
      props.onDumpScrollback?.();
    },
    focusActivity: scrollCtrl.focusActivity,
    toggleFocusedActivity: () => {
      const id = focused();
      const item = id && activities.get(id)?.itemId;
      if (item && id) toggle(item, id);
    },
  });

  const content = () => (
    <ScrollCoordinates.Provider
      value={
        props.inline
          ? null
          : {
              topRow: top,
              viewRows,
              content: () => scroll()?.content,
              layoutRevision,
              observe(listener) {
                scrollCtrl.packedWindows.add(listener);
                return () => scrollCtrl.packedWindows.delete(listener);
              },
            }
      }
    >
      <PromptAnchors.Provider value={prompts}>
        <SearchAnchors.Provider value={anchors}>
          <TranscriptMeasurements.Provider value={scrollCtrl.measurements}>
            <ActivityNavigation.Provider
              value={{
                anchors: activities,
                toggle,
                get expandHint() {
                  return expandHint() === 'unbound'
                    ? tr('(click to expand)', '(nhấp để mở rộng)')
                    : tr(`(click or ${expandHint()} to expand)`, `(nhấp hoặc ${expandHint()} để mở rộng)`);
                },
                get compactExpandHint() {
                  return expandHint() === 'unbound' ? tr('(click)', '(nhấp)') : `(${expandHint()})`;
                },
                get collapseHint() {
                  return expandHint() === 'unbound'
                    ? tr('(click to collapse)', '(nhấp để thu gọn)')
                    : tr(`(click or ${expandHint()} to collapse)`, `(nhấp hoặc ${expandHint()} để thu gọn)`);
                },
                get compactCollapseHint() {
                  return tr('(collapse)', '(thu gọn)');
                },
                get focusedCollapseHint() {
                  return expandHint() === 'unbound'
                    ? tr('(click to collapse)', '(nhấp để thu gọn)')
                    : tr(`(${expandHint()} to collapse)`, `(${expandHint()} để thu gọn)`);
                },
              }}
            >
              <TranscriptToggleKey.Provider value={expandHint}>
                {props.children ? (
                  <Box ref={setLeading} flexDirection="column" flexShrink={0}>
                    {props.children}
                  </Box>
                ) : null}
                {window.range().before > 0 ? <Box height={window.range().before} flexShrink={0} /> : null}
                <Transcript
                  {...props}
                  items={window.range().shown}
                  width={width()}
                  bounded
                  virtualScroll={!props.inline}
                  isActive={false}
                  showAll={showAll()}
                  focusedId={focused()}
                  expandedByItem={expanded()}
                  searchMatch={search.highlight()}
                  searchQuery={search.query() || undefined}
                />
                {window.range().after > 0 ? <Box height={window.range().after} flexShrink={0} /> : null}
                {props.trailing}
              </TranscriptToggleKey.Provider>
            </ActivityNavigation.Provider>
          </TranscriptMeasurements.Provider>
        </SearchAnchors.Provider>
      </PromptAnchors.Provider>
    </ScrollCoordinates.Provider>
  );

  return (
    <Box
      ref={setContainer}
      flexDirection="column"
      flexGrow={props.inline ? 0 : 1}
      minHeight={1}
      overflow={props.inline ? 'visible' : 'hidden'}
    >
      <Box flexDirection="column" flexGrow={props.inline ? 0 : 1} minHeight={1} flexShrink={props.inline ? 0 : 1}>
        <Show when={!props.inline} fallback={content()}>
          <scrollbox
            ref={scrollCtrl.configure}
            onMouseScroll={scrollCtrl.handleWheelScroll}
            flexGrow={1}
            minHeight={1}
            scrollX={false}
            scrollY
            stickyScroll
            stickyStart="bottom"
            focused={false}
            verticalScrollbarOptions={{visible: false}}
            horizontalScrollbarOptions={{visible: false}}
            contentOptions={{flexDirection: 'column', flexShrink: 0}}
          >
            {content()}
          </scrollbox>
        </Show>
        {!props.inline && back() > 0 && !draggingSelection() ? (
          <Box position="absolute" bottom={0} right={1} onMouseUp={scrollCtrl.bottom}>
            <Text inverse color={ui.color('dim')} wrap="truncate-end">
              {` ↓ ${width() < 45 ? tr('Bottom', 'Cuối') : tr('Jump to bottom', 'Về cuối cuộc trò chuyện')} (${bottomKey()}) `}
            </Text>
          </Box>
        ) : null}
      </Box>
      {props.detailed ? props.footerPrefix : null}
      {props.detailed ? (
        <ViewportDetailedBar
          width={width()}
          isActive={props.isActive !== false}
          searching={search.searching()}
          legend={legend()}
          query={search.query()}
          onQueryChange={search.setQuery}
          matchCount={search.validMatches().length}
          currentMatch={search.current()}
          building={search.building()}
          editorName={props.editorName}
          viewerStatus={props.viewerStatus}
          working={props.working}
          dialogWaiting={props.dialogWaiting}
          inline={props.inline}
          itemCount={sourceItems().length}
          showAll={showAll()}
          onExitDetailed={props.onExitDetailed}
          onToggleShowAll={() => {
            if (props.inline) setShowAll(value => !value);
          }}
          onOpenEditor={props.onOpenEditor}
          onOpenSearch={() => {
            props.onScrollInput?.();
            search.setSearching(true);
          }}
          onCloseSearch={keep => {
            search.setSearching(false);
            if (!keep) search.setQuery('');
          }}
          onToggleHelp={() => {
            setLegend(value => !value);
          }}
          onNextMatch={() => search.cycle(1)}
          onPreviousMatch={() => search.cycle(-1)}
        />
      ) : null}
    </Box>
  );
}
