/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box} from '../../../ui/primitives/primitives';
import {History} from '../../history/main';
import type {ComposerController} from '../types';
import {QueuedMessages} from './queued-messages';

export function ComposerSearchView(props: {
  controller: ComposerController;
  outerWidth: number;
  activity?: JSX.Element;
}) {
  return (
    <Show when={props.controller.search}>
      {search => {
        const found = createMemo(() => {
          const needle = search().query.normalize('NFC').toLocaleLowerCase();
          return (
            props.controller.searchFound ??
            search().entries.filter(e => e.content.normalize('NFC').toLocaleLowerCase().includes(needle))
          );
        });
        const matches = createMemo(() => found().map(e => e.content));
        const timestamps = createMemo(() => {
          const items = found();
          return items.some(e => e.timestamp) ? items.map(e => e.timestamp) : undefined;
        });
        return (
          <Box flexDirection="column" width={props.outerWidth} minWidth={0}>
            <QueuedMessages messages={props.controller.queued} width={props.outerWidth} />
            {props.activity}
            <History
              query={search().query}
              queryCursor={search().queryCursor}
              matches={matches()}
              totalEntries={search().entries.length}
              timestamps={timestamps()}
              scope={search().scope}
              selected={search().selected}
              width={props.outerWidth}
              notice={props.controller.notice || undefined}
              onSelect={index => props.controller.searchSelect(index)}
              onAccept={index => {
                props.controller.searchSelect(index);
                props.controller.acceptSearch();
              }}
              onScroll={delta => props.controller.searchMove(delta)}
              onScopeChange={scope => props.controller.searchSetScope(scope)}
              onClearQuery={() => props.controller.clearSearchQuery()}
            />
          </Box>
        );
      }}
    </Show>
  );
}
