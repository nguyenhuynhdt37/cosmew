/** @jsxImportSource @opentui/solid */
import {For, Show, createMemo, createSignal, onCleanup} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {Box, Text} from '../../../ui/primitives/primitives';
import {Rule} from '../../../ui/primitives/rule';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {textRoles} from '../../../ui/tokens/design';
import {markPanelControl} from '../../../ui/primitives/panel-controls';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {keyLabels} from '../../../keymap/keymap';
import {keymapStore} from '../../../keymap/store';
import {safeText, stringCells} from '../../../ui/primitives/text-layout';
import {composeDetailedFooter, type DetailedFooterInput} from './footer-logic';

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

/** Thành phần thay thế khung soạn thảo ở chế độ chi tiết; mọi gợi ý đều lấy từ keymap trung tâm trực tiếp. */
export function DetailedFooter(props: DetailedFooterProps) {
  const {color} = useTheme();
  const tr = useTranslateText();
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
          text: tr(text, text === 'dialog waiting' ? 'đang chờ hộp thoại' : 'đang làm việc'),
          color: ui.color(text === 'dialog waiting' ? 'selected' : 'accent'),
        };
      }
      if (text === 'Showing detailed transcript' || text === 'Detailed transcript') {
        return {kind: 'action', text: tr(text, 'Bản ghi chi tiết')};
      }
      if (text === `${toggle} to toggle` || text === `${toggle} back` || (toggle && text.startsWith(`${toggle} `))) {
        return {kind: 'action', text: tr(text, `${toggle} quay lại`), onClick: props.onToggleDetailed};
      }
      if (showAll && text.startsWith(`${showAll} to `)) {
        return {
          kind: 'action',
          text: tr(text, `${showAll} ${props.showingAll ? 'thu gọn' : 'xem hết'}`),
          onClick: props.onToggleShowAll,
        };
      }
      if (editor && text.startsWith(`${editor} to open in `)) {
        return {
          kind: 'action',
          text: tr(text, `${editor} mở bằng ${singleLine(props.editorName ?? 'trình soạn thảo')}`),
          onClick: props.onOpenEditor,
        };
      }
      if (text === `${help} for shortcuts` || (help && text.startsWith(`${help} for `))) {
        return {kind: 'action', text: tr(text, `${help} phím tắt`), onClick: props.onToggleHelp};
      }
      if (nextKey && prevKey && text.startsWith(navPrefix)) {
        return {
          kind: 'nav',
          nextText: nextKey,
          prevText: prevKey,
          restText: tr(text.slice(nextKey.length + 1 + prevKey.length), ' chuyển kết quả'),
        };
      }
      if (/\bsearch\b/i.test(text)) {
        return {kind: 'action', text, onClick: props.onOpenSearch};
      }
      return {kind: 'action', text: tr(text, text.replace(/ to scroll$/, ' cuộn'))};
    });
  });
  const rightText = () => {
    const {right} = footer();
    if (props.rightStatus) return right;
    return tr(right, right.replace(/^verbose(?= |$)/, 'chi tiết').replace(/^no matches(?= |$)/, 'không có kết quả'));
  };
  const gapWidth = createMemo(() => {
    if (!rightText()) return 0;
    const left = leftSegments()
      .map(segment =>
        segment.kind === 'nav' ? `${segment.nextText}/${segment.prevText}${segment.restText}` : segment.text,
      )
      .join(' · ');
    return Math.max(left ? 1 : 0, props.width - 2 - stringCells(left) - stringCells(rightText()));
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
              {rightText()}
            </Text>
          )}
        </Show>
      </Box>
    </Box>
  );
}
