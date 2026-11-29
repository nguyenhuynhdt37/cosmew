/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, onCleanup} from 'solid-js';
import {Box, Text, Rule, useUiTheme} from '../../ui';
import {keyLabels} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {stringCells} from '../../../core/ui/text-layout';
import {composeDetailedFooter, type DetailedFooterInput} from '../../../core/features/transcript/footer-logic';

type DetailedFooterProps = Omit<DetailedFooterInput, 'toggleKey'> & {toggleKey?: string};

/** The composer replacement in detailed mode; all hints use the live central keymap. */
export function DetailedFooter(props: DetailedFooterProps) {
  const ui = useUiTheme();
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));
  const key = (context: 'Global' | 'Transcript', action: string) =>
    keyLabels(keymap(), context, action)[0] ?? 'unbound';
  const scrollKey = (action: string, arrow: string) => {
    const labels = keyLabels(keymap(), 'Transcript', action);
    return labels.find(label => label === arrow) ?? labels[0] ?? 'unbound';
  };
  const footer = createMemo(() =>
    composeDetailedFooter({
      toggleKey: key('Global', 'app:toggleTranscript'),
      showAllKey: key('Transcript', 'transcript:toggleShowAll'),
      editorKey: key('Transcript', 'transcript:openEditor'),
      helpKey: key('Transcript', 'transcript:help'),
      nextMatchKey: key('Transcript', 'transcript:nextMatch'),
      previousMatchKey: key('Transcript', 'transcript:previousMatch').replace(/^shift\+([a-z])$/, (_, letter: string) =>
        letter.toUpperCase(),
      ),
      scrollKeys: `${scrollKey('scroll:lineUp', '↑')}/${scrollKey('scroll:lineDown', '↓')}`,
      ...props,
    }),
  );
  return (
    <Box flexDirection="column" width={props.width} flexShrink={0}>
      <Rule width={props.width} />
      <Box width={props.width} paddingLeft={Math.min(2, props.width)}>
        <Text color={ui.color('dim')} wrap="truncate-end">
          {props.status && footer().left.startsWith(props.status) ? (
            <>
              <Text color={ui.color(props.status === 'dialog waiting' ? 'selected' : 'accent')}>{props.status}</Text>
              {footer().left.slice(props.status.length)}
            </>
          ) : (
            footer().left
          )}
          {' '.repeat(Math.max(0, props.width - 2 - stringCells(footer().left) - stringCells(footer().right)))}
          {footer().right}
        </Text>
      </Box>
    </Box>
  );
}
