/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';

export interface HistoryPreviewProps {
  visible: boolean;
  title: string;
  lines: readonly string[];
  width: number;
  dimColor?: string;
}

export function HistoryPreview(props: HistoryPreviewProps) {
  return (
    <Show when={props.visible}>
      <Box flexDirection="column" minWidth={0} paddingTop={1}>
        <TextLine width={props.width} color={props.dimColor} wrap="truncate-end">
          {props.title}
        </TextLine>
        <For each={props.lines}>
          {line => (
            <TextLine width={Math.max(1, props.width - 2)} wrap="truncate-end">
              {`  ${line}`}
            </TextLine>
          )}
        </For>
      </Box>
    </Show>
  );
}
