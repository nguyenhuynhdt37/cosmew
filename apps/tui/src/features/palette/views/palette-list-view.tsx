/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {SlashCommandDef} from '@cosmew/sdk';
import type {Keymap} from '../../../keymap/keymap';
import {Box, Text} from '../../../ui/primitives/primitives';
import {Pointer} from '../../../ui/primitives/pointer';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {shortcutForCommand} from '../catalog';
import type {PaletteCommandEntry, TranslateFn} from '../types';

export interface PaletteCommandListProps {
  visible: readonly PaletteCommandEntry[];
  matchesLength: number;
  start: number;
  index: number;
  busy: boolean;
  enabled: boolean;
  keymap: Keymap;
  tr: TranslateFn;
  categoryLabel: (value: string) => string;
  title: (item: SlashCommandDef) => string;
  description: (item: SlashCommandDef) => string;
  onActivate: (entry: PaletteCommandEntry) => void;
}

export function PaletteCommandList(props: PaletteCommandListProps) {
  const ui = useUiTheme();

  return (
    <Box flexDirection="column" minWidth={0}>
      <Show
        when={props.visible.length}
        fallback={<Text color={ui.color('dim')}>{props.tr(' No matches', ' Không tìm thấy lệnh')}</Text>}
      >
        <For each={props.visible}>
          {(entry, offset) => {
            const {item} = entry;
            const selected = () => props.start + offset() === props.index;
            const disabled = () => props.busy && !item.duringRequest;
            const shortcut = () => shortcutForCommand(props.keymap, item);
            return (
              <Box
                flexDirection="column"
                minWidth={0}
                onMouseDown={event => {
                  if (
                    !props.enabled ||
                    event.button !== 0 ||
                    event.modifiers.shift ||
                    event.modifiers.alt ||
                    event.modifiers.ctrl
                  )
                    return;
                  event.stopPropagation();
                  props.onActivate(entry);
                }}
              >
                <Box flexDirection="row" justifyContent="space-between" width="100%" minWidth={0}>
                  <Box flexGrow={1} flexShrink={1} minWidth={0}>
                    <Text wrap="truncate-end">
                      <Pointer selected={selected()} />
                      <Text
                        color={ui.color(disabled() ? 'dim' : selected() ? 'selected' : 'command')}
                        dimColor={disabled()}
                      >
                        {item.command}
                      </Text>
                      <Text color={disabled() ? ui.color('dim') : undefined} dimColor={disabled()}>
                        {'  ' + props.title(item)}
                      </Text>
                    </Text>
                  </Box>
                  <Show when={shortcut()}>
                    {badge => (
                      <Box flexShrink={0} paddingLeft={2}>
                        <Text color={ui.color('dim')} dimColor={disabled()}>
                          {badge()}
                        </Text>
                      </Box>
                    )}
                  </Show>
                </Box>
                <Text wrap="truncate-end" dimColor={disabled()}>
                  {'  '}
                  <Show
                    when={disabled()}
                    fallback={
                      <>
                        <Text color={ui.color('accent')}>{`[${props.categoryLabel(item.category)}]`}</Text>
                        <Text color={ui.color('dim')}>{'  ' + props.description(item)}</Text>
                      </>
                    }
                  >
                    <Text
                      color={ui.color('dim')}
                    >{`${props.tr('(busy — wait or Esc turn)', '(đang bận · chờ hoặc nhấn Esc)')}  [${props.categoryLabel(item.category)}]`}</Text>
                  </Show>
                </Text>
              </Box>
            );
          }}
        </For>
      </Show>
      <Show when={props.matchesLength > props.visible.length}>
        <Text
          color={ui.color('dim')}
        >{`  ${props.start + 1}–${props.start + props.visible.length}${props.tr(' of ', '/')}${props.matchesLength}`}</Text>
      </Show>
    </Box>
  );
}
