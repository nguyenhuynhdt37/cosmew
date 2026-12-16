/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {Box, Text} from '../../../ui/primitives/primitives';
import {ScrollCoordinates} from '../../../ui/primitives/windowed-rows';
import {ActivityNavigation} from '../activity';
import {PromptAnchors, SearchAnchors, TranscriptMeasurements, TranscriptToggleKey} from '../contexts';
import {Transcript} from '../main';
import {ViewportDetailedBar} from './detailed-bar';
import type {TranscriptViewportProps} from './types';
import {useViewportController} from './use-viewport-controller';

export type {TranscriptViewportProps};

/** Cuộn bám đuôi native, placeholder logic và trình xem chi tiết dùng chung một keymap trung tâm. */
export function TranscriptViewport(props: TranscriptViewportProps) {
  const ctrl = useViewportController(props);

  const content = () => (
    <ScrollCoordinates.Provider value={props.inline ? null : ctrl.scrollCoordinates}>
      <PromptAnchors.Provider value={ctrl.prompts}>
        <SearchAnchors.Provider value={ctrl.anchors}>
          <TranscriptMeasurements.Provider value={ctrl.scrollCtrl.measurements}>
            <ActivityNavigation.Provider value={ctrl.activityNavigation}>
              <TranscriptToggleKey.Provider value={ctrl.expandHint}>
                {props.children ? (
                  <Box ref={ctrl.setLeading} flexDirection="column" flexShrink={0}>
                    {props.children}
                  </Box>
                ) : null}
                {ctrl.window.range().before > 0 ? <Box height={ctrl.window.range().before} flexShrink={0} /> : null}
                <Transcript
                  {...props}
                  items={ctrl.window.range().shown}
                  width={ctrl.width()}
                  bounded
                  virtualScroll={!props.inline}
                  isActive={false}
                  showAll={ctrl.showAll()}
                  focusedId={ctrl.focused()}
                  expandedByItem={ctrl.expanded()}
                  searchMatch={ctrl.search.highlight()}
                  searchQuery={ctrl.search.query() || undefined}
                />
                {ctrl.window.range().after > 0 ? <Box height={ctrl.window.range().after} flexShrink={0} /> : null}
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
      ref={ctrl.setContainer}
      flexDirection="column"
      flexGrow={props.inline ? 0 : 1}
      minHeight={1}
      overflow={props.inline ? 'visible' : 'hidden'}
    >
      <Box flexDirection="column" flexGrow={props.inline ? 0 : 1} minHeight={1} flexShrink={props.inline ? 0 : 1}>
        <Show when={!props.inline} fallback={content()}>
          <scrollbox
            ref={ctrl.scrollCtrl.configure}
            onMouseScroll={ctrl.scrollCtrl.handleWheelScroll}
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
        {!props.inline && ctrl.back() > 0 && !ctrl.draggingSelection() ? (
          <Box position="absolute" bottom={0} right={1} onMouseUp={ctrl.scrollCtrl.bottom}>
            <Text inverse color={ctrl.ui.color('dim')} wrap="truncate-end">
              {` ↓ ${ctrl.width() < 45 ? ctrl.tr('Bottom', 'Cuối') : ctrl.tr('Jump to bottom', 'Về cuối cuộc trò chuyện')} (${ctrl.bottomKey()}) `}
            </Text>
          </Box>
        ) : null}
      </Box>
      {props.detailed ? props.footerPrefix : null}
      {props.detailed ? (
        <ViewportDetailedBar
          width={ctrl.width()}
          isActive={props.isActive !== false}
          searching={ctrl.search.searching()}
          legend={ctrl.legend()}
          query={ctrl.search.query()}
          onQueryChange={ctrl.search.setQuery}
          matchCount={ctrl.search.validMatches().length}
          currentMatch={ctrl.search.current()}
          building={ctrl.search.building()}
          editorName={props.editorName}
          viewerStatus={props.viewerStatus}
          working={props.working}
          dialogWaiting={props.dialogWaiting}
          inline={props.inline}
          itemCount={ctrl.sourceItems().length}
          showAll={ctrl.showAll()}
          onExitDetailed={props.onExitDetailed}
          onToggleShowAll={ctrl.toggleShowAll}
          onOpenEditor={props.onOpenEditor}
          onOpenSearch={ctrl.openSearch}
          onCloseSearch={ctrl.closeSearch}
          onToggleHelp={ctrl.toggleHelp}
          onNextMatch={() => ctrl.search.cycle(1)}
          onPreviousMatch={() => ctrl.search.cycle(-1)}
        />
      ) : null}
    </Box>
  );
}
