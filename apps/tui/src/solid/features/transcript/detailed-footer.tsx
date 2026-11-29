/** @jsxImportSource @opentui/solid */
import {Show, createMemo, createSignal, onCleanup} from 'solid-js';
import {Box, Text, Rule, KeyHint, useUiTheme} from '../../ui';
import {textRoles} from '../../ui/design';
import {useTheme} from '../../contexts/theme';
import {keyLabels} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {stringCells} from '../../../core/ui/text-layout';
import {composeDetailedFooter, type DetailedFooterInput} from '../../../core/features/transcript/footer-logic';

type DetailedFooterProps = Omit<DetailedFooterInput, 'toggleKey'> & {toggleKey?: string};

/** The composer replacement in detailed mode; all hints use the live central keymap. */
export function DetailedFooter(props: DetailedFooterProps) {
  const {color} = useTheme();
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
  const gap = () => {
    const {left, right} = footer();
    if (!right) return '';
    return ' '.repeat(Math.max(left ? 1 : 0, props.width - 2 - stringCells(left) - stringCells(right)));
  };
  return (
    <Box flexDirection="column" width={props.width} flexShrink={0}>
      <Rule width={props.width} />
      <Box width={props.width} paddingLeft={Math.min(2, props.width)}>
        {/* Keyed Show: the status shown is the one that passed the check, even if it is cleared mid-update. */}
        <Show
          when={props.status && footer().left.startsWith(props.status) ? props.status : undefined}
          keyed
          fallback={<KeyHint keys="" label={`${footer().left}${gap()}${footer().right}`} />}
        >
          {status => (
            <Text color={color(textRoles.hint.token)} wrap="truncate-end">
              <Text color={ui.color(status === 'dialog waiting' ? 'selected' : 'accent')}>{status}</Text>
              {footer().left.slice(status.length)}
              {gap()}
              {footer().right}
            </Text>
          )}
        </Show>
      </Box>
    </Box>
  );
}
