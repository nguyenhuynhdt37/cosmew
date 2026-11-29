/** @jsxImportSource @opentui/solid */
import {createSignal, For, Show, onCleanup} from 'solid-js';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {useOverlay} from '../../contexts/overlay';
import {Box, ListPicker, Panel, Text, TextLine} from '../../ui';
import {useDialogSize, type DialogProps} from '../picker';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {commandRows, HELP_INTRO, HELP_MORE, shortcutRows} from './logic';
export {commandRows, shortcutRows, HELP_SHORTCUT_COLUMNS} from './logic';
export const helpItems = commandRows;
export interface HelpDialogProps extends DialogProps {
  onCommand?: (command: string) => void;
}
const TABS = ['General', 'Commands', 'Custom commands'] as const;
export function HelpDialog(props: HelpDialogProps) {
  const router = useOverlay();
  const client = useClient();
  const theme = useTheme();
  const size = useDialogSize(props);
  const [keymapRevision, refreshKeymap] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => refreshKeymap(value => value + 1)));
  const shortcuts = () => {
    keymapRevision();
    return shortcutRows(size.width);
  };
  const [tab, setTab] = createSignal<(typeof TABS)[number]>('General');
  const turn = (step: 1 | -1) => {
    setTab(value => TABS[(TABS.indexOf(value) + step + TABS.length) % TABS.length]!);
  };
  createKeybindings({Tabs: {'tabs:next': () => turn(1), 'tabs:previous': () => turn(-1)}});
  const select = (item: {id: string}) => {
    if (props.onCommand) {
      router.close();
      props.onCommand(item.id);
    }
  };
  return (
    <Panel width={size.width}>
      <Text bold>
        Help{' '}
        <For each={TABS}>
          {value => (
            <Text
              color={theme.color(value === tab() ? 'accent' : 'foregroundMuted')}
            >{`  ${value === tab() ? '[' : ''}${value}${value === tab() ? ']' : ''}`}</Text>
          )}
        </For>
      </Text>
      <Box height={1} />
      <Show
        when={tab() === 'General'}
        fallback={
          <Show
            when={tab() === 'Commands'}
            fallback={
              <Show
                when={client.skills().skills.length}
                fallback={
                  <TextLine color={theme.color('foregroundMuted')}>
                    No custom commands found. Add skills under .cosmew/skills/ or ~/.cosmew/skills/.
                  </TextLine>
                }
              >
                <ListPicker
                  items={client.skills().skills.map(skill => ({
                    id: `/${skill.name}`,
                    label: `/${skill.name}`,
                    labelTone: 'thinking' as const,
                    description: skill.description,
                  }))}
                  filterable={false}
                  visibleRows={size.visibleRows}
                  hint={false}
                  onSelect={select}
                />
              </Show>
            }
          >
            <ListPicker
              items={commandRows().map(item => ({...item, labelTone: 'command' as const}))}
              filterable={false}
              visibleRows={size.visibleRows}
              hint={false}
              onSelect={select}
            />
          </Show>
        }
      >
        <TextLine>{HELP_INTRO}</TextLine>
        <Box height={1} />
        <TextLine bold>Shortcuts</TextLine>
        <For each={shortcuts()}>{row => <TextLine>{row}</TextLine>}</For>
        <Box height={1} />
        <TextLine>{HELP_MORE}</TextLine>
      </Show>
      <Box height={1} />
      <TextLine color={theme.color('foregroundMuted')}>←/→ to switch · Esc to close</TextLine>
    </Panel>
  );
}
