/** @jsxImportSource @opentui/solid */
import {DetailedFooter} from '../views/detailed-footer';
import {SearchBar} from '../views/search-bar';
import {TranscriptLegend} from '../views/legend';
import {searchStatus} from '../search';
import type {ViewportDetailedBarProps} from './types';

export type {ViewportDetailedBarProps};

export function ViewportDetailedBar(props: ViewportDetailedBarProps) {
  return (
    <>
      {props.isActive && props.searching ? (
        <SearchBar
          width={props.width}
          query={props.query}
          onChange={props.onQueryChange}
          count={props.matchCount}
          badge={searchStatus({
            building: props.building,
            query: props.query,
            count: props.matchCount,
            current: props.currentMatch + 1,
          })}
          onClose={props.onCloseSearch}
        />
      ) : props.isActive && props.legend ? (
        <TranscriptLegend width={props.width} editorName={props.editorName} />
      ) : (
        <DetailedFooter
          width={props.width}
          isActive={props.isActive}
          editorName={props.editorName}
          rightStatus={props.viewerStatus}
          status={props.dialogWaiting ? 'dialog waiting' : props.working ? 'working' : undefined}
          virtualScroll={!props.inline}
          suppressShowAll={props.itemCount <= 30}
          showingAll={props.showAll}
          searchActive={!!props.query}
          badge={
            props.query
              ? (searchStatus({
                  building: props.building,
                  query: props.query,
                  count: props.matchCount,
                  current: props.currentMatch + 1,
                }) ?? undefined)
              : undefined
          }
          onToggleDetailed={props.onExitDetailed}
          onToggleShowAll={props.onToggleShowAll}
          onOpenEditor={props.onOpenEditor}
          onOpenSearch={props.onOpenSearch}
          onToggleHelp={props.onToggleHelp}
          onNextMatch={props.onNextMatch}
          onPreviousMatch={props.onPreviousMatch}
        />
      )}
    </>
  );
}
