/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, For, onCleanup, Show, untrack, useContext} from 'solid-js';
import type {Renderable} from '@opentui/core';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {
  Box,
  Markdown,
  ResultLine,
  Spinner,
  Text,
  TextLine,
  formatElapsed,
  graphemes,
  safeText,
  stringCells,
  turnVerb,
} from '../../ui';
import {statusRoles, textRoles} from '../../ui/design';
import {ScrollCoordinates} from './windowed-rows';
import {useUiTheme} from '../../ui/ui-theme';
import {ContextBlockView} from './embedded';
import {Notices} from '../notices';
import {
  taskNotificationSummary,
  transcriptParts,
  type TranscriptItem as Item,
} from '../../../core/features/transcript/logic';
import {formatClock, itemPresentation, liveTail} from '../../../core/features/transcript/presentation';
import {ActivityNavigation, ActivityRow} from './activity';
import {TRANSCRIPT_ITEM_GAP} from '../../../core/features/transcript/viewport-logic';
import type {TranscriptTailSource} from './use-transcript';
import {PromptAnchors, SearchAnchors, TranscriptComputations, TranscriptMeasurements} from './contexts';
import {UserMessage} from './user-message';
import {TranscriptTools} from './tool-entry';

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
  model?: string;
  /** Clock formatter for `done 11:00 PM` and the detailed header; injectable for tests. */
  formatTime?: (ms: number) => string;
}

const EMPTY_EXPANSION: ReadonlySet<string> = new Set();

interface Entry {
  key: string;
  kind: string;
  attached?: boolean;
  waitingForText?: boolean;
  block?: ReturnType<typeof itemPresentation>['normalBlocks'][number];
}

export function TranscriptItem(props: TranscriptItemProps) {
  const ui = useUiTheme();
  const {color} = useTheme();
  const terminal = useTerminalSize();
  const navigation = useContext(ActivityNavigation);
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
  const stamp = (block: {at?: number}) => {
    const time = block.at !== undefined ? safeText(formatTime()(block.at)) : '';
    const model = safeText(item().model ?? props.model ?? '');
    const full = [time, model].filter(Boolean).join(' ');
    const maxWidth = Math.max(1, width() - 1);
    if (!full || stringCells(full) <= maxWidth) return full;
    if (time && model) {
      const budget = maxWidth - stringCells(time) - 1;
      if (budget >= 2) {
        let clipped = '';
        for (const {segment} of graphemes.segment(model)) {
          if (stringCells(clipped + segment) > budget - 1) break;
          clipped += segment;
        }
        return `${time} ${clipped}…`;
      }
      if (stringCells(time) <= maxWidth) return time;
    }
    let clipped = '';
    for (const {segment} of graphemes.segment(full)) {
      if (stringCells(clipped + segment) > maxWidth - 1) break;
      clipped += segment;
    }
    return maxWidth > 1 ? `${clipped}…` : clipped;
  };
  const entries = createMemo(() => {
    const current = item();
    countComputation?.('entries', current.id);
    const list: Entry[] = [];
    const add = (kind: string, attached = false) => list.push({key: kind, kind, attached});
    if (current.role === 'user' && taskNotificationSummary(current.content)) add('task-notice');
    else if (current.role === 'user') {
      add('user');
      if (current.notices?.length) add('notices', true);
      if (current.context) add('context', true);
    } else if (current.role !== 'assistant') add('other');
    else {
      for (const block of props.detailed ? presentation().detailedBlocks : presentation().normalBlocks) {
        if (block.kind === 'text' && props.detailed && stamp(block))
          list.push({key: `stamp:${block.index}`, kind: 'stamp', block});
        list.push({
          key: `${block.kind}:${block.index}`,
          kind: block.kind,
          block,
          attached: block.kind === 'hook' || (block.kind === 'text' && !!props.detailed && !!stamp(block)),
        });
      }
      if (tailStream && scrollCoordinates && !props.detailed && current.streaming && !transcriptParts(current).length) {
        // The turn owns its first answer renderable before text arrives. It
        // stays hidden while waiting, and a reasoning/tool event may replace it.
        list.push({key: 'text:0', kind: 'text', block: {kind: 'text', index: 0, text: ''}, waitingForText: true});
      }
      if (props.detailed && presentation().postHooks) add('hook-count', true);
      if (presentation().files.length) add('memory');
      if (current.interrupted) add('interrupted', true);
      if (current.streaming && props.showSpinner !== false) add('spinner');
      if (current.errorText) add('error');
      if (current.notices?.length) add('notices');
      if (
        props.showTurnDuration !== false &&
        !current.streaming &&
        !current.interrupted &&
        !current.errorText &&
        current.durationMs !== undefined &&
        current.finishedAt
      )
        add('done');
    }
    return list;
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
      <Show
        when={props.searchMatch?.id === item().id}
        fallback={
          <For each={keys()}>
            {(key, at) => {
              const entry = createMemo<Entry>(previous => byKey().get(key) ?? previous, byKey().get(key)!);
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
              let files = untrack(() => presentation().files);
              const source =
                tailStream && partIndex !== undefined
                  ? {
                      subscribe: (update: (source: string, offset: number) => boolean) =>
                        tailStream.subscribe(
                          untrack(() => item().id),
                          partIndex,
                          next => {
                            const part = transcriptParts(next)[partIndex];
                            if ((part?.kind !== 'text' && part?.kind !== 'reasoning') || part.kind !== partKind)
                              return false;
                            // Ordinary prose has no citation syntax. Keep citation parsing
                            // for potential tags and return to the snapshot when files change.
                            let value = part.kind === 'reasoning' ? part.text : part.text.trimEnd();
                            if (part.kind === 'text' && next.content.includes('<')) {
                              const projected = itemPresentation(next);
                              const block = projected.detailedBlocks.find(entry => entry.index === partIndex);
                              if (block?.kind !== 'text') return false;
                              value = block.text;
                              if (
                                files.length !== projected.files.length ||
                                files.some((file, i) => file !== projected.files[i])
                              ) {
                                files = projected.files;
                                return false;
                              }
                            }
                            const {shown, offset} = tailSlice(value, true);
                            // A truncated first response uses the normal
                            // snapshot so its source offset and row estimate agree.
                            if (offset && entry().waitingForText) return false;
                            if (answer && !answer.isDestroyed && shown) answer.visible = true;
                            return update(shown, offset);
                          },
                        ),
                    }
                  : undefined;
              const activityId = () => `${item().id}:reasoning:${block().index}`;
              const expandAll = () => !!props.detailed || !!props.verbose;
              const open = () => expandAll() || expanded().has(activityId());
              const title = () => (
                <Text italic color={ui.color('thinking')}>
                  {props.focusedId === activityId() ? '› ' : ''}✻ Thinking… {open() ? '▾' : '▸'}
                  {!expandAll() && navigation?.expandHint
                    ? open()
                      ? ' (click to collapse)'
                      : ` ${navigation.expandHint}`
                    : props.focusedId === activityId()
                      ? ' (Ctrl+O)'
                      : ''}
                </Text>
              );
              return (
                <Box width={width()} minWidth={0} flexDirection="column" marginTop={at() && !entry().attached ? 1 : 0}>
                  <Show when={entry().kind === 'user'}>
                    <UserMessage text={item().content} width={width()} />
                  </Show>
                  <Show when={entry().kind === 'task-notice'}>
                    <ResultLine width={width()}>
                      <Text wrap="wrap" color={color('foregroundMuted')}>
                        {safeText(taskNotificationSummary(item().content) ?? '')}
                      </Text>
                    </ResultLine>
                  </Show>
                  <Show when={entry().kind === 'other'}>
                    <TextLine width={width()}>{item().content}</TextLine>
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
                        {safeText(`${(block() as {name: string}).name} says: ${text()}`)}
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
                    />
                  </Show>
                  <Show when={entry().kind === 'hook-count'}>
                    <ResultLine width={width()}>
                      <Text color={ui.color('dim')}>{`${presentation().postHooks} PostToolUse hooks ran`}</Text>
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
                      <Text color={ui.color('dim')}>Interrupted · What should Cosmew do instead?</Text>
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
                    {error => {
                      const reported = createMemo(() => /^(.*)\n(Request failed \[[A-Z_]+\]\.)$/s.exec(error()));
                      const lines = () => reported()?.[1]?.split('\n') ?? [error()];
                      const detailWidth = () => Math.max(1, width() - 2);
                      return (
                        <Box flexDirection="column" width={width()} minWidth={0}>
                          <Box width={width()} minWidth={0}>
                            <Text bold color={color(statusRoles.error)}>
                              {'✕ '}
                            </Text>
                            <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
                              <Text wrap="wrap" color={color(statusRoles.error)}>
                                {safeText(lines()[0] ?? '')}
                              </Text>
                            </Box>
                          </Box>
                          <For each={lines().slice(1)}>
                            {line => (
                              <Box paddingLeft={Math.min(2, width())} minWidth={0}>
                                <TextLine width={detailWidth()} color={color(textRoles.body.token)}>
                                  {line}
                                </TextLine>
                              </Box>
                            )}
                          </For>
                          <Show when={reported()?.[2]}>
                            {code => (
                              <Box paddingLeft={Math.min(2, width())} minWidth={0}>
                                <TextLine width={detailWidth()} color={color(textRoles.meta.token)}>
                                  {code()}
                                </TextLine>
                              </Box>
                            )}
                          </Show>
                        </Box>
                      );
                    }}
                  </Show>
                  <Show when={entry().kind === 'notices'}>
                    <Show
                      when={item().role === 'user'}
                      fallback={
                        <Notices notices={item().notices!.map((text, at) => ({id: `${at}`, text}))} width={width()} />
                      }
                    >
                      <For each={item().notices}>
                        {line => (
                          <ResultLine width={width()}>
                            <Text wrap="wrap" color={color('foregroundMuted')}>
                              {safeText(line)}
                            </Text>
                          </ResultLine>
                        )}
                      </For>
                    </Show>
                  </Show>
                  <Show when={entry().kind === 'done'}>
                    <Text
                      color={ui.color('dim')}
                      wrap="wrap"
                    >{`✻ ${turnVerb(item().startedAt ?? item().id).past} for ${formatElapsed(item().durationMs!)} · done ${formatTime()(item().finishedAt!)}`}</Text>
                  </Show>
                </Box>
              );
            }}
          </For>
        }
      >
        <Text>
          {props.searchMatch!.text.slice(0, props.searchMatch!.start)}
          <Text inverse color={ui.color('accent')}>
            {props.searchMatch!.text.slice(props.searchMatch!.start, props.searchMatch!.end)}
          </Text>
          {props.searchMatch!.text.slice(props.searchMatch!.end)}
        </Text>
      </Show>
    </Box>
  );
}
