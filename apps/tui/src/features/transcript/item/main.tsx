/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, For, onCleanup, Show, untrack, useContext} from 'solid-js';
import type {Renderable} from '@opentui/core';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {Markdown} from '../../../ui/content/markdown/main';
import {ResultLine, TextLine, safeText} from '../../../ui/primitives/text-line';
import {Spinner} from '../../../ui/feedback/spinner';
import {textRoles} from '../../../ui/tokens/design';
import {ScrollCoordinates} from '../../../ui/primitives/windowed-rows';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {ContextBlockView} from '../embedded';
import {taskNotificationSummary, transcriptParts, type TranscriptItem as Item} from '../model';
import {formatClock, itemPresentation, liveTail} from '../presentation';
import {textMatchesQuery} from '../search';
import {ActivityNavigation, ActivityRow} from '../activity';
import {TRANSCRIPT_ITEM_GAP} from '../viewport-logic';
import type {TranscriptTailSource} from '../use-transcript';
import {
  PromptAnchors,
  SearchAnchors,
  TranscriptComputations,
  TranscriptMeasurements,
  TranscriptToggleKey,
} from '../contexts';
import {UserMessage} from '../user-message';
import {TranscriptTools} from '../tool-entry/tools';
import {
  buildTranscriptEntries,
  createTailStreamSource,
  formatTranscriptStamp,
  resolveReasoningHint,
  type TranscriptEntry,
} from './helpers';
import {
  paintMatchedText,
  TranscriptDoneLine,
  TranscriptErrorBlock,
  TranscriptFileChanges,
  TranscriptNotices,
  TranscriptSearchMatch,
} from './views';

export interface TranscriptItemProps {
  item: Item;
  width?: number;
  focusedId?: string;
  expandedIds?: ReadonlySet<string>;
  animate?: boolean;
  /** Overrides the streaming tail with the host's live-row budget. */
  liveRows?: number;
  showSpinner?: boolean;
  tailStream?: TranscriptTailSource;
  /** Ctrl+O: every tool as `⏺ Bash(cmd)` with its full result, reasoning open and a `<time> <model>` header per answer. */
  detailed?: boolean;
  verbose?: boolean;
  showTurnDuration?: boolean;
  /** Model name for the detailed header when the item does not carry one. */
  searchMatch?: {id: string; start: number; end: number; text: string};
  searchQuery?: string;
  model?: string;
  /** Clock formatter for `done 11:00 PM` and the detailed header; injectable for tests. */
  formatTime?: (ms: number) => string;
}

const EMPTY_EXPANSION: ReadonlySet<string> = new Set();

export function TranscriptItem(props: TranscriptItemProps) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const {color} = useTheme();
  const terminal = useTerminalSize();
  const navigation = useContext(ActivityNavigation);
  const toggleKeyLabel = useContext(TranscriptToggleKey);
  const anchors = useContext(PromptAnchors);
  const searchAnchors = useContext(SearchAnchors);
  const measurements = useContext(TranscriptMeasurements);
  const item = () => props.item;
  const streamingPart = createMemo(() => (item().streaming ? transcriptParts(item()).length - 1 : -1));
  const width = () => props.width ?? 80;
  const expanded = () => props.expandedIds ?? EMPTY_EXPANSION;
  const countComputation = useContext(TranscriptComputations);
  const scrollCoordinates = useContext(ScrollCoordinates);
  const tailStream = props.tailStream;
  const presentation = createMemo(() => {
    countComputation?.('presentation', item().id);
    return itemPresentation(item());
  });
  const liveRows = () => props.liveRows ?? Math.max(8, (terminal().rows || 24) - 12);
  const bodyWidth = () => Math.max(1, width() - 2);
  const formatTime = () => props.formatTime ?? formatClock;
  const stamp = (block: {at?: number}) =>
    formatTranscriptStamp(block, item().model, props.model, width(), formatTime());
  const entries = createMemo(() => {
    const current = item();
    countComputation?.('entries', current.id);
    return buildTranscriptEntries({
      current,
      presentation: presentation(),
      detailed: !!props.detailed,
      showSpinner: props.showSpinner !== false,
      showTurnDuration: props.showTurnDuration !== false,
      hasTailScroll: Boolean(tailStream && scrollCoordinates),
      stamp,
    });
  });
  const keys = createMemo(() => entries().map(entry => entry.key), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, at) => key === b[at]),
  });
  const byKey = createMemo(() => new Map(entries().map(entry => [entry.key, entry])));

  return (
    <Box
      id={`transcript-item:${item().id}`}
      width={width()}
      minWidth={0}
      flexDirection="column"
      marginBottom={TRANSCRIPT_ITEM_GAP}
      ref={(el: Renderable) => {
        const id = item().id;
        if (item().role === 'user') anchors?.set(id, el);
        searchAnchors?.set(id, el);
        if (measurements)
          createEffect(() => {
            const enabled = measurements.enabled();
            el.onSizeChange = enabled ? () => measurements.measure(id) : undefined;
            if (enabled) measurements.measure(id);
          });
        onCleanup(() => {
          if (anchors?.get(id) === el) anchors.delete(id);
          if (searchAnchors?.get(id) === el) searchAnchors.delete(id);
        });
      }}
    >
      <Show when={props.searchMatch && props.searchMatch.id === item().id ? props.searchMatch : undefined}>
        {match => <TranscriptSearchMatch match={match()} width={width()} />}
      </Show>
      <For each={keys()}>
        {(key, at) => {
          const entry = createMemo<TranscriptEntry>(previous => byKey().get(key) ?? previous, byKey().get(key)!);
          const block = () => entry().block!;
          const partIndex = untrack(() => block()?.index);
          const streaming = () => partIndex === streamingPart() || entry().waitingForText === true;
          const partKind = untrack(() => block()?.kind);
          let answer: Renderable | undefined;
          const text = () => {
            const value = entry().block;
            return value && 'text' in value ? value.text : '';
          };
          const tailSlice = (source: string, active: boolean) => {
            const shown =
              active && (!scrollCoordinates || source.length > 262144)
                ? liveTail(source, liveRows(), bodyWidth())
                : source;
            return {shown, offset: source.length - shown.length};
          };
          const tail = createMemo(() => tailSlice(text(), !!item().streaming), undefined, {
            equals: (a, b) => a.shown === b.shown && a.offset === b.offset,
          });
          const source =
            tailStream && partIndex !== undefined
              ? createTailStreamSource({
                  tailStream,
                  itemId: untrack(() => item().id),
                  partIndex,
                  partKind,
                  initialFiles: untrack(() => presentation().files),
                  tailSlice,
                  isWaitingForText: () => entry().waitingForText === true,
                  getAnswer: () => answer,
                })
              : undefined;
          const activityId = () => `${item().id}:reasoning:${block().index}`;
          const expandAll = () => !!props.detailed || !!props.verbose;
          const searchMatched = () => !!props.searchQuery && textMatchesQuery(text(), props.searchQuery);
          const open = () => expandAll() || expanded().has(activityId()) || searchMatched();
          const isFocused = () => props.focusedId === activityId();
          const hintText = () =>
            resolveReasoningHint({
              expandAll: expandAll(),
              open: open(),
              isFocused: isFocused(),
              toggleKeyLabel,
              navigation,
              tr,
            });
          const title = () => (
            <Text italic color={ui.color('thinking')}>
              {isFocused() ? '› ' : ''}
              {tr('✻ Thinking… ', '✻ Đang suy nghĩ… ')}
              {open() ? '▾' : '▸'}
              {hintText()}
            </Text>
          );
          const paintMatched = (raw: string) => paintMatchedText(raw, props.searchQuery, ui.color('accent'));

          return (
            <Box width={width()} minWidth={0} flexDirection="column" marginTop={at() && !entry().attached ? 1 : 0}>
              <Show when={entry().kind === 'user'}>
                <UserMessage text={item().content} width={width()} searchQuery={props.searchQuery} />
              </Show>
              <Show when={entry().kind === 'task-notice'}>
                <ResultLine width={width()}>
                  <Text wrap="wrap" color={color('foregroundMuted')}>
                    {paintMatched(taskNotificationSummary(item().content) ?? '')}
                  </Text>
                </ResultLine>
              </Show>
              <Show when={entry().kind === 'other'}>
                <Show
                  when={props.searchQuery && textMatchesQuery(safeText(item().content), props.searchQuery)}
                  fallback={<TextLine width={width()}>{item().content}</TextLine>}
                >
                  <Box width={width()} minWidth={0}>
                    <Text wrap="wrap">{paintMatched(item().content)}</Text>
                  </Box>
                </Show>
              </Show>
              <Show when={entry().kind === 'context'}>
                <ContextBlockView block={item().context!} width={width()} />
              </Show>
              <Show when={entry().kind === 'stamp'}>
                <Box width={width()} justifyContent="flex-end" paddingRight={1}>
                  <Text color={color(textRoles.meta.token)} wrap="truncate-end">
                    {stamp(block() as {at?: number})}
                  </Text>
                </Box>
              </Show>
              <Show when={entry().kind === 'text'}>
                <Box minWidth={0} visible={!entry().waitingForText} ref={node => (answer = node)}>
                  <Text color={color('markdownHeading')}>⏺ </Text>
                  <Markdown
                    text={tail().shown}
                    sourceOffset={tail().offset}
                    width={bodyWidth()}
                    streaming={streaming()}
                    tailSource={source}
                  />
                </Box>
              </Show>
              <Show when={entry().kind === 'hook'}>
                <ResultLine width={width()}>
                  <Text color={ui.color('dim')}>
                    {paintMatched(`${(block() as {name: string}).name}${tr(' says: ', ' báo: ')}${text()}`)}
                  </Text>
                </ResultLine>
              </Show>
              <Show when={entry().kind === 'reasoning'}>
                <Box flexDirection="column" minWidth={0}>
                  <Show when={navigation && !expandAll()} fallback={title()}>
                    <ActivityRow id={activityId()} itemId={item().id} width={width()}>
                      {title()}
                    </ActivityRow>
                  </Show>
                  <Show when={open()}>
                    <Box paddingLeft={Math.max(0, Math.min(2, width() - 1))} minWidth={0}>
                      <Markdown
                        text={tail().shown}
                        sourceOffset={tail().offset}
                        width={bodyWidth()}
                        tone="thinking"
                        streaming={streaming()}
                        tailSource={source}
                      />
                    </Box>
                  </Show>
                </Box>
              </Show>
              <Show when={entry().kind === 'tools'}>
                <TranscriptTools
                  item={item()}
                  block={block() as {callIds: string[]}}
                  width={width()}
                  detailed={!!props.detailed}
                  verbose={!!props.verbose}
                  expandedIds={expanded()}
                  focusedId={props.focusedId}
                  animate={props.animate !== false}
                  searchQuery={props.searchQuery}
                />
              </Show>
              <Show when={entry().kind === 'hook-count'}>
                <ResultLine width={width()}>
                  <Text color={ui.color('dim')}>
                    {tr(
                      `${presentation().postHooks} PostToolUse hooks ran`,
                      `Đã chạy ${presentation().postHooks} hook PostToolUse`,
                    )}
                  </Text>
                </ResultLine>
              </Show>
              <Show when={entry().kind === 'memory'}>
                <TextLine
                  width={width()}
                  color={color('foregroundMuted')}
                >{`Ký ức đã dùng: ${presentation().files.join(', ')}`}</TextLine>
              </Show>
              <Show when={entry().kind === 'interrupted'}>
                <ResultLine width={width()}>
                  <Text color={ui.color('dim')}>
                    {width() >= 58
                      ? tr(
                          'Interrupted · What should Cosmew do instead? (Type to redirect, or /undo to revert)',
                          'Đã dừng · Cosmew nên làm gì tiếp? (Nhập chỉ dẫn hoặc dùng /undo để hoàn tác)',
                        )
                      : tr('Interrupted · What should Cosmew do instead?', 'Đã dừng · Cosmew nên làm gì tiếp?')}
                  </Text>
                </ResultLine>
              </Show>
              <Show when={entry().kind === 'spinner'}>
                <Spinner
                  seed={item().startedAt ?? item().id}
                  startedAt={item().startedAt}
                  tokens={item().usage?.outputTokens ?? undefined}
                  animate={props.animate !== false}
                />
              </Show>
              <Show when={entry().kind === 'error' && item().errorText}>
                {error => <TranscriptErrorBlock error={error()} width={width()} searchQuery={props.searchQuery} />}
              </Show>
              <Show when={entry().kind === 'notices'}>
                <TranscriptNotices item={item()} width={width()} searchQuery={props.searchQuery} />
              </Show>
              <Show when={entry().kind === 'file-changes'}>
                <TranscriptFileChanges item={item()} width={width()} />
              </Show>
              <Show when={entry().kind === 'done'}>
                <TranscriptDoneLine item={item()} formatTime={formatTime()} />
              </Show>
            </Box>
          );
        }}
      </For>
    </Box>
  );
}
