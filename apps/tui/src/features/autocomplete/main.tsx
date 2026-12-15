/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, For, Show} from 'solid-js';
import {Box, Text} from '../../ui/primitives/primitives';
import {Pointer} from '../../ui/primitives/pointer';
import {SectionHeader} from '../../ui/layout/section-header';
import {TextLine, safeText, stringCells, truncatePath, truncateText} from '../../ui/primitives/text-line';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {menuWindow, type Completion} from './logic';
import {vietnameseCommandDescriptions} from '../help/copy';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
export {completionContext, getCompletions, menuWindow, type Completion, type CompletionContext} from './logic';

export function useAutocomplete() {
  const [selected, setSelected] = createSignal<number | null>(null);
  const [dismissed, setDismissed] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);
  return {
    get selected() {
      return selected();
    },
    setSelected,
    get dismissed() {
      return dismissed();
    },
    setDismissed,
    get expanded() {
      return expanded();
    },
    setExpanded,
  };
}

export interface AutocompleteProps {
  items: readonly Completion[];
  selected?: number;
  query?: string;
  visibleRows?: number;
  width?: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
  onScroll?: (delta: number) => void;
}

function splitMatchSpans(text: string, query: string, preferBasename: boolean): {text: string; match: boolean}[] {
  const source = text.normalize('NFC');
  const needle = safeText(query).normalize('NFC');
  if (!source) return [];
  if (!needle) return [{text: source, match: false}];
  const lowerSource = source.toLocaleLowerCase();
  const lowerNeedle = needle.toLocaleLowerCase();
  if (lowerSource.length !== source.length) return [{text: source, match: false}];
  let hit = -1;
  if (preferBasename) {
    const slash = Math.max(source.lastIndexOf('/'), source.lastIndexOf('\\'));
    if (slash >= 0) hit = lowerSource.indexOf(lowerNeedle, slash + 1);
  }
  if (hit < 0) hit = lowerSource.indexOf(lowerNeedle);
  if (hit < 0) return [{text: source, match: false}];
  const parts: {text: string; match: boolean}[] = [];
  if (hit > 0) parts.push({text: source.slice(0, hit), match: false});
  parts.push({text: source.slice(hit, hit + needle.length), match: true});
  if (hit + needle.length < source.length) parts.push({text: source.slice(hit + needle.length), match: false});
  return parts;
}

/** The selected result stays visible in a fixed-height list of single-row matches. */
export function Autocomplete(props: AutocompleteProps) {
  const ui = useUiTheme();
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const oneLine = (value: string) => safeText(value).replace(/\s+/g, ' ').trim();
  const room = () => Math.max(1, props.width ?? terminal().columns ?? 80);
  const contentWidth = () => Math.max(1, room() - 4);
  const maxNameCap = () => Math.min(34, Math.max(1, Math.floor(contentWidth() * 0.42)));
  const widestName = createMemo(() =>
    props.items.reduce(
      (max, item) => (item.kind === 'file' ? max : Math.max(max, stringCells(oneLine(item.label)))),
      0,
    ),
  );
  const nameWidth = () => (widestName() ? Math.min(maxNameCap(), Math.max(1, widestName())) : maxNameCap());
  const descriptionWidth = () => Math.max(1, contentWidth() - nameWidth() - 2);
  const selected = () => Math.min(props.selected ?? 0, props.items.length - 1);
  const budget = () => Math.max(1, props.visibleRows ?? (terminal().rows < 16 ? 3 : 5));
  const range = createMemo(() => menuWindow(props.items.length, selected(), budget()));
  const title = createMemo(() => {
    const kinds = new Set(props.items.map(item => item.kind));
    const label = kinds.has('file')
      ? tr('Files', 'Tệp')
      : kinds.has('emoji')
        ? 'Emoji'
        : kinds.has('skill')
          ? kinds.size === 1
            ? tr('Skills', 'Kỹ năng')
            : tr('Commands & skills', 'Lệnh và kỹ năng')
          : tr('Commands', 'Lệnh');
    return `${label} · ${props.items.length} ${tr(props.items.length === 1 ? 'match' : 'matches', 'kết quả')}`;
  });
  const counter = createMemo(() => {
    const total = props.items.length;
    const {start, end} = range();
    return total > end - start ? `${start + 1}–${end}${tr(' of ', '/')}${total}` : '';
  });

  return (
    <Show when={props.items.length}>
      <Box
        flexDirection="column"
        width={room()}
        paddingLeft={2}
        minWidth={0}
        onMouseScroll={event => {
          if (event.scroll) props.onScroll?.(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <SectionHeader
          title={title()}
          extra={
            <Show when={counter() && stringCells(title()) + stringCells(counter()) + 2 <= room() - 2}>
              <Text color={ui.color('dim')}>{counter()}</Text>
            </Show>
          }
        />
        <For each={props.items.slice(range().start, range().end)}>
          {(item, offset) => {
            const itemIndex = () => range().start + offset();
            const active = () => itemIndex() === selected();
            const nameColor = () =>
              ui.color(
                active() ? 'selected' : item.kind === 'skill' || item.kind === 'mcp-prompt' ? 'thinking' : 'command',
              );
            const displayLabel = () =>
              item.kind === 'file'
                ? truncatePath(safeText(item.label).replace(/^@/, '').replace(/\n/g, ' '), contentWidth())
                : truncateText(oneLine(item.label), nameWidth());
            const labelSpans = () => splitMatchSpans(displayLabel(), props.query ?? '', item.kind === 'file');
            const description = () =>
              language() === 'vi' && item.kind === 'command'
                ? (vietnameseCommandDescriptions[item.label] ?? item.description)
                : item.description;
            return (
              <Box
                minWidth={0}
                onMouseDown={event => {
                  if (event.button !== 0 || event.modifiers.shift || event.modifiers.alt || event.modifiers.ctrl)
                    return;
                  event.stopPropagation();
                  if (active() && props.onAccept) props.onAccept(itemIndex());
                  else {
                    props.onSelect?.(itemIndex());
                    if (!props.onSelect) props.onAccept?.(itemIndex());
                  }
                }}
              >
                <Pointer selected={active()} />
                <Show
                  when={item.kind !== 'file'}
                  fallback={
                    <Box width={contentWidth()} minWidth={0}>
                      <Text
                        flexGrow={1}
                        minWidth={0}
                        preserveWhitespace
                        color={ui.color(active() ? 'selected' : 'path')}
                        wrap="truncate-end"
                      >
                        <For each={labelSpans()}>
                          {part => (
                            <Text
                              bold={part.match}
                              color={part.match ? (active() ? ui.color('selected') : ui.color('accent')) : undefined}
                              underline={part.match && !active()}
                            >
                              {part.text}
                            </Text>
                          )}
                        </For>
                      </Text>
                    </Box>
                  }
                >
                  <Box width={nameWidth()} minWidth={0}>
                    <Text flexGrow={1} minWidth={0} preserveWhitespace color={nameColor()} wrap="truncate-end">
                      <For each={labelSpans()}>
                        {part => (
                          <Text
                            bold={part.match}
                            color={part.match ? (active() ? ui.color('selected') : ui.color('accent')) : undefined}
                            underline={part.match && !active()}
                          >
                            {part.text}
                          </Text>
                        )}
                      </For>
                    </Text>
                  </Box>
                  <Box marginLeft={2} minWidth={0}>
                    <TextLine
                      width={descriptionWidth()}
                      color={ui.color(active() ? 'selected' : 'dim')}
                      wrap="truncate-end"
                    >
                      {truncateText(oneLine(description()), descriptionWidth())}
                    </TextLine>
                  </Box>
                </Show>
              </Box>
            );
          }}
        </For>
      </Box>
    </Show>
  );
}
