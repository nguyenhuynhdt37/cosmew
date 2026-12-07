/** @jsxImportSource @opentui/solid */
import {For, Show, createMemo, createSignal, onCleanup} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {Box, Text, Rule, useUiTheme} from '../../ui';
import {textRoles} from '../../ui/design';
import {markPanelControl} from '../../ui/panel-controls';
import {useInputEnabled} from '../../contexts/input-scope';
import {useTheme} from '../../contexts/theme';
import {keyLabels} from '../../../core/hooks/keymap/keymap';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {safeText, stringCells} from '../../../core/ui/text-layout';
import {composeDetailedFooter, type DetailedFooterInput} from '../../../core/features/transcript/footer-logic';

export interface DetailedFooterProps extends Omit<DetailedFooterInput, 'toggleKey'> {
  toggleKey?: string;
  isActive?: boolean;
  onToggleDetailed?: () => void;
  onToggleShowAll?: () => void;
  onOpenEditor?: () => void;
  onOpenSearch?: () => void;
  onToggleHelp?: () => void;
  onNextMatch?: () => void;
  onPreviousMatch?: () => void;
}

type FooterSegment =
  | {kind: 'status'; text: string; color?: string}
  | {kind: 'action'; text: string; onClick?: () => void}
  | {kind: 'nav'; nextText: string; prevText: string; restText: string};

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

const singleLine = (text: string) => safeText(text).replace(/[\r\n]/g, ' ');

/** The composer replacement in detailed mode; all hints use the live central keymap. */
export function DetailedFooter(props: DetailedFooterProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const [keymap, setKeymap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setKeymap(keymapStore.get())));
  const key = (context: 'Global' | 'Transcript', action: string) =>
    keyLabels(keymap(), context, action)[0] ?? 'unbound';
  const scrollKey = (action: string, arrow: string) => {
    const labels = keyLabels(keymap(), 'Transcript', action);
    return labels.find(label => label === arrow) ?? labels[0] ?? 'unbound';
  };
  const resolvedKeys = createMemo(() => ({
    toggleKey: props.toggleKey ?? key('Global', 'app:toggleTranscript'),
    showAllKey: props.showAllKey ?? key('Transcript', 'transcript:toggleShowAll'),
    editorKey: props.editorKey ?? key('Transcript', 'transcript:openEditor'),
    helpKey: props.helpKey ?? key('Transcript', 'transcript:help'),
    nextMatchKey: props.nextMatchKey ?? key('Transcript', 'transcript:nextMatch'),
    previousMatchKey:
      props.previousMatchKey ??
      key('Transcript', 'transcript:previousMatch').replace(/^shift\+([a-z])$/, (_, letter: string) =>
        letter.toUpperCase(),
      ),
    scrollKeys: props.scrollKeys ?? `${scrollKey('scroll:lineUp', '↑')}/${scrollKey('scroll:lineDown', '↓')}`,
  }));
  const footer = createMemo(() =>
    composeDetailedFooter({
      width: props.width,
      editorName: props.editorName,
      showingAll: props.showingAll,
      searchActive: props.searchActive,
      status: props.status,
      badge: props.badge,
      rightStatus: props.rightStatus,
      virtualScroll: props.virtualScroll,
      suppressShowAll: props.suppressShowAll,
      ...resolvedKeys(),
    }),
  );
  const gapWidth = createMemo(() => {
    const {left, right} = footer();
    if (!right) return 0;
    return Math.max(left ? 1 : 0, props.width - 2 - stringCells(left) - stringCells(right));
  });
  const hintColor = () => color(textRoles.hint.token);
  const trigger = (event: MouseEvent, callback: (() => void) | undefined) => {
    if (!callback || !enabled() || !isPrimaryClick(event)) return;
    event.stopPropagation();
    callback();
  };
  const leftSegments = createMemo<FooterSegment[]>(() => {
    const left = footer().left;
    if (!left) return [];
    const keys = resolvedKeys();
    const toggle = singleLine(keys.toggleKey);
    const showAll = singleLine(keys.showAllKey);
    const editor = singleLine(keys.editorKey);
    const help = singleLine(keys.helpKey);
    const nextKey = singleLine(keys.nextMatchKey);
    const prevKey = singleLine(keys.previousMatchKey);
    const navPrefix = `${nextKey}/${prevKey} `;
    return left.split(' · ').map((text, index): FooterSegment => {
      if (index === 0 && props.status && text === props.status) {
        return {
          kind: 'status',
          text,
          color: ui.color(text === 'dialog waiting' ? 'selected' : 'accent'),
        };
      }
      if (text === 'Showing detailed transcript' || text === 'Detailed transcript') {
        return {kind: 'action', text};
      }
      if (text === `${toggle} to toggle` || text === `${toggle} back` || (toggle && text.startsWith(`${toggle} `))) {
        return {kind: 'action', text, onClick: props.onToggleDetailed};
      }
      if (showAll && text.startsWith(`${showAll} to `)) {
        return {kind: 'action', text, onClick: props.onToggleShowAll};
      }
      if (editor && text.startsWith(`${editor} to open in `)) {
        return {kind: 'action', text, onClick: props.onOpenEditor};
      }
      if (text === `${help} for shortcuts` || (help && text.startsWith(`${help} for `))) {
        return {kind: 'action', text, onClick: props.onToggleHelp};
      }
      if (nextKey && prevKey && text.startsWith(navPrefix)) {
        return {
          kind: 'nav',
          nextText: nextKey,
          prevText: prevKey,
          restText: text.slice(nextKey.length + 1 + prevKey.length),
        };
      }
      if (/\bsearch\b/i.test(text)) {
        return {kind: 'action', text, onClick: props.onOpenSearch};
      }
      return {kind: 'action', text};
    });
  });

  return (
    <Box flexDirection="column" width={props.width} flexShrink={0}>
      <Rule width={props.width} />
      <Box
        ref={markPanelControl}
        width={props.width}
        height={1}
        paddingLeft={Math.min(2, props.width)}
        flexDirection="row"
        flexWrap="no-wrap"
        overflow="hidden"
        flexShrink={0}
      >
        <For each={leftSegments()}>
          {(segment, index) => (
            <>
              <Show when={index() > 0}>
                <Text flexShrink={0} color={hintColor()} wrap="truncate-end">
                  {' · '}
                </Text>
              </Show>
              {segment.kind === 'status' ? (
                <Text flexShrink={0} color={segment.color} wrap="truncate-end">
                  {segment.text}
                </Text>
              ) : segment.kind === 'nav' ? (
                <>
                  <Text
                    flexShrink={0}
                    color={hintColor()}
                    wrap="truncate-end"
                    onMouseDown={props.onNextMatch ? event => trigger(event, props.onNextMatch) : undefined}
                  >
                    {segment.nextText}
                  </Text>
                  <Text flexShrink={0} color={hintColor()} wrap="truncate-end">
                    /
                  </Text>
                  <Text
                    flexShrink={0}
                    color={hintColor()}
                    wrap="truncate-end"
                    onMouseDown={props.onPreviousMatch ? event => trigger(event, props.onPreviousMatch) : undefined}
                  >
                    {segment.prevText}
                  </Text>
                  <Text
                    flexShrink={0}
                    color={hintColor()}
                    wrap="truncate-end"
                    onMouseDown={props.onNextMatch ? event => trigger(event, props.onNextMatch) : undefined}
                  >
                    {segment.restText}
                  </Text>
                </>
              ) : (
                <Text
                  flexShrink={0}
                  color={hintColor()}
                  wrap="truncate-end"
                  onMouseDown={segment.onClick ? event => trigger(event, segment.onClick) : undefined}
                >
                  {segment.text}
                </Text>
              )}
            </>
          )}
        </For>
        <Show when={gapWidth() > 0}>
          <Box width={gapWidth()} height={1} flexShrink={0} />
        </Show>
        <Show when={footer().right}>
          {right => (
            <Text
              flexShrink={0}
              color={hintColor()}
              wrap="truncate-end"
              onMouseDown={
                props.onOpenSearch && (props.searchActive || /\bsearch\b/i.test(right()))
                  ? event => trigger(event, props.onOpenSearch)
                  : undefined
              }
            >
              {right()}
            </Text>
          )}
        </Show>
      </Box>
    </Box>
  );
}
