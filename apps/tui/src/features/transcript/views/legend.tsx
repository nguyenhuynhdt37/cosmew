/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, onCleanup} from 'solid-js';
import {Box, Text} from '../../../ui/primitives/primitives';
import {Rule} from '../../../ui/primitives/rule';
import {keymapStore} from '../../../keymap/store';
import {transcriptLegend} from '../../../keymap/help';
import {stringCells} from '../../../ui/primitives/text-layout';

export function TranscriptLegend(props: {width: number; editorName?: string}) {
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));
  const lines = createMemo(() => transcriptLegend(keymap(), props.editorName));
  const columns = createMemo(() => [lines().slice(0, 4), lines().slice(4, 8), lines().slice(8)]);
  const sizes = createMemo(() => columns().map(column => Math.max(...column.map(stringCells)) + 4));
  const wide = () => sizes().reduce((sum, size) => sum + size, 2) <= props.width;
  return (
    <Box flexDirection="column" width={props.width} flexShrink={0}>
      <Rule width={props.width} />
      <Box paddingLeft={2} width={props.width}>
        <For each={wide() ? columns() : [lines()]}>
          {(column, at) => (
            <Box flexDirection="column" width={wide() ? sizes()[at()] : Math.max(1, props.width - 2)}>
              <For each={column}>
                {line => (
                  <Text dimColor wrap="truncate-end">
                    {line}
                  </Text>
                )}
              </For>
            </Box>
          )}
        </For>
      </Box>
    </Box>
  );
}
