/** @jsxImportSource @opentui/solid */
import {createMemo, Show, untrack, useContext} from 'solid-js';
import type {Renderable} from '@opentui/core';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Markdown} from '../../../ui/content/markdown/main';
import {Spinner} from '../../../ui/feedback/spinner';
import {Box, Text} from '../../../ui/primitives/primitives';
import {ResultLine, TextLine, safeText} from '../../../ui/primitives/text-line';
import {textRoles} from '../../../ui/tokens/design';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {ActivityNavigation} from '../activity';
import {TranscriptToggleKey} from '../contexts';
import {taskNotificationSummary} from '../model';
import {textMatchesQuery} from '../search';
import {TranscriptTools} from '../tool-entry/tools';
import {ActivityRow} from '../views/activity';
import {ContextBlockView} from '../views/embedded';
import {UserMessage} from '../views/user-message';
import {createTailStreamSource, resolveReasoningHint, type TranscriptEntry} from './helpers';
import type {TranscriptEntryRowProps} from './types';
import {
  paintMatchedText,
  TranscriptDoneLine,
  TranscriptErrorBlock,
  TranscriptFileChanges,
  TranscriptNotices,
} from './views';

export function TranscriptEntryRow(props: TranscriptEntryRowProps) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const {color} = useTheme();
  const navigation = useContext(ActivityNavigation);
  const toggleKeyLabel = useContext(TranscriptToggleKey);
  const item = () => props.item;
  const entry = createMemo<TranscriptEntry>(
    previous => props.byKey().get(props.entryKey) ?? previous,
    props.byKey().get(props.entryKey)!,
  );
  const block = () => entry().block!;
  const partIndex = untrack(() => block()?.index);
  const streaming = () => partIndex === props.streamingPart() || entry().waitingForText === true;
  const partKind = untrack(() => block()?.kind);
  let answer: Renderable | undefined;
  const text = () => {
    const value = entry().block;
    return value && 'text' in value ? value.text : '';
  };
  const tail = createMemo(() => props.tailSlice(text(), !!item().streaming), undefined, {
    equals: (a, b) => a.shown === b.shown && a.offset === b.offset,
  });
  const tailStream = untrack(() => props.tailStream);
  const source =
    tailStream && partIndex !== undefined
      ? createTailStreamSource({
          tailStream,
          itemId: untrack(() => item().id),
          partIndex,
          partKind,
          initialFiles: untrack(() => props.presentation().files),
          tailSlice: props.tailSlice,
          isWaitingForText: () => entry().waitingForText === true,
          getAnswer: () => answer,
        })
      : undefined;
  const activityId = () => `${item().id}:reasoning:${block().index}`;
  const expandAll = () => props.detailed || props.verbose;
  const searchMatched = () => !!props.searchQuery && textMatchesQuery(text(), props.searchQuery);
  const open = () => expandAll() || props.expanded.has(activityId()) || searchMatched();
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
    <Box width={props.width} minWidth={0} flexDirection="column" marginTop={props.index() && !entry().attached ? 1 : 0}>
      <Show when={entry().kind === 'user'}>
        <UserMessage text={item().content} width={props.width} searchQuery={props.searchQuery} />
      </Show>
      <Show when={entry().kind === 'task-notice'}>
        <ResultLine width={props.width}>
          <Text wrap="wrap" color={color('foregroundMuted')}>
            {paintMatched(taskNotificationSummary(item().content) ?? '')}
          </Text>
        </ResultLine>
      </Show>
      <Show when={entry().kind === 'other'}>
        <Show
          when={props.searchQuery && textMatchesQuery(safeText(item().content), props.searchQuery)}
          fallback={<TextLine width={props.width}>{item().content}</TextLine>}
        >
          <Box width={props.width} minWidth={0}>
            <Text wrap="wrap">{paintMatched(item().content)}</Text>
          </Box>
        </Show>
      </Show>
      <Show when={entry().kind === 'context'}>
        <ContextBlockView block={item().context!} width={props.width} />
      </Show>
      <Show when={entry().kind === 'stamp'}>
        <Box width={props.width} justifyContent="flex-end" paddingRight={1}>
          <Text color={color(textRoles.meta.token)} wrap="truncate-end">
            {props.stamp(block() as {at?: number})}
          </Text>
        </Box>
      </Show>
      <Show when={entry().kind === 'text'}>
        <Box minWidth={0} visible={!entry().waitingForText} ref={node => (answer = node)}>
          <Text color={color('markdownHeading')}>⏺ </Text>
          <Markdown
            text={tail().shown}
            sourceOffset={tail().offset}
            width={props.bodyWidth}
            streaming={streaming()}
            tailSource={source}
          />
        </Box>
      </Show>
      <Show when={entry().kind === 'hook'}>
        <ResultLine width={props.width}>
          <Text color={ui.color('dim')}>
            {paintMatched(`${(block() as {name: string}).name}${tr(' says: ', ' báo: ')}${text()}`)}
          </Text>
        </ResultLine>
      </Show>
      <Show when={entry().kind === 'reasoning'}>
        <Box flexDirection="column" minWidth={0}>
          <Show when={navigation && !expandAll()} fallback={title()}>
            <ActivityRow id={activityId()} itemId={item().id} width={props.width}>
              {title()}
            </ActivityRow>
          </Show>
          <Show when={open()}>
            <Box paddingLeft={Math.max(0, Math.min(2, props.width - 1))} minWidth={0}>
              <Markdown
                text={tail().shown}
                sourceOffset={tail().offset}
                width={props.bodyWidth}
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
          width={props.width}
          detailed={props.detailed}
          verbose={props.verbose}
          expandedIds={props.expanded}
          focusedId={props.focusedId}
          animate={props.animate}
          searchQuery={props.searchQuery}
        />
      </Show>
      <Show when={entry().kind === 'hook-count'}>
        <ResultLine width={props.width}>
          <Text color={ui.color('dim')}>
            {tr(
              `${props.presentation().postHooks} PostToolUse hooks ran`,
              `Đã chạy ${props.presentation().postHooks} hook PostToolUse`,
            )}
          </Text>
        </ResultLine>
      </Show>
      <Show when={entry().kind === 'memory'}>
        <TextLine
          width={props.width}
          color={color('foregroundMuted')}
        >{`Ký ức đã dùng: ${props.presentation().files.join(', ')}`}</TextLine>
      </Show>
      <Show when={entry().kind === 'interrupted'}>
        <ResultLine width={props.width}>
          <Text color={ui.color('dim')}>
            {props.width >= 58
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
          animate={props.animate}
        />
      </Show>
      <Show when={entry().kind === 'error' && item().errorText}>
        {error => <TranscriptErrorBlock error={error()} width={props.width} searchQuery={props.searchQuery} />}
      </Show>
      <Show when={entry().kind === 'notices'}>
        <TranscriptNotices item={item()} width={props.width} searchQuery={props.searchQuery} />
      </Show>
      <Show when={entry().kind === 'file-changes'}>
        <TranscriptFileChanges item={item()} width={props.width} />
      </Show>
      <Show when={entry().kind === 'done'}>
        <TranscriptDoneLine item={item()} formatTime={props.formatTime} />
      </Show>
    </Box>
  );
}
