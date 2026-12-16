/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {formatElapsed} from '../../agents/logic';
import {taskStatusLabel} from '../tasks';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {ClickableFooterBar, PillBar} from '../../../ui/layout/action-bar';
import {Rule} from '../../../ui/primitives/rule';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {ScrollCoordinates} from '../../../ui/primitives/windowed-rows';
import {TranscriptItem} from '../../transcript/item/main';
import {ActivityNavigation} from '../../transcript/activity';
import {formatAgentComposeLine, isPrimaryClick} from './helpers';
import type {AgentConversationState} from './use-conversation';

export function AgentConversationHeader(props: {state: AgentConversationState}) {
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <Box height={props.state.headerRows()} flexShrink={0} flexDirection="column">
      <Box flexDirection="row" width={props.state.props.width} height={1} overflow="hidden" minWidth={0}>
        <Box
          flexShrink={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (props.state.toolbarEnabled()) props.state.props.onBack();
          }}
        >
          <Text bold color={ui.color('accent')} wrap="truncate-end">
            {`← ${safeText(props.state.props.backLabel ?? props.state.tr('Main chat', 'Cuộc trò chuyện chính'))}`}
          </Text>
        </Box>
        <Text bold flexShrink={1} minWidth={0} wrap="truncate-end">
          {` / ${props.state.tr('Agent', 'Tác nhân')} · ${safeText(props.state.data().owned?.agentType ?? props.state.props.task.kind)} · `}
          <Text
            color={theme.color(
              props.state.props.task.interrupted || props.state.props.task.status === 'stopped'
                ? 'foregroundMuted'
                : props.state.props.task.status === 'done'
                  ? 'success'
                  : props.state.props.task.status === 'failed'
                    ? 'error'
                    : 'warning',
            )}
          >
            {taskStatusLabel(props.state.props.task)}
          </Text>
          {(() => {
            const owned = props.state.data().owned;
            const elapsed = owned
              ? formatElapsed(owned.createdAt, owned.finishedAt, props.state.now())
              : props.state.props.task.startedAt && props.state.props.task.status === 'running'
                ? formatElapsed(props.state.props.task.startedAt, null, props.state.now())
                : '';
            return elapsed ? ` · ${elapsed}` : '';
          })()}
        </Text>
      </Box>
      <TextLine width={props.state.props.width} wrap="truncate-end" color={ui.color('dim')}>
        {props.state.props.task.description}
      </TextLine>
      <Show when={props.state.showToolbar()}>
        <Box height={1} width={props.state.props.width} overflow="hidden" minWidth={0}>
          <PillBar
            compact={props.state.props.width < 64}
            wrap={false}
            isActive={!props.state.composing()}
            items={props.state.toolbarPills()}
          />
        </Box>
      </Show>
      <Rule width={props.state.props.width} />
    </Box>
  );
}

export function AgentConversationBody(props: {state: AgentConversationState}) {
  return (
    <scrollbox
      ref={props.state.configureScroll}
      height={props.state.viewRows()}
      flexShrink={0}
      minHeight={1}
      scrollX={false}
      scrollY
      stickyScroll
      stickyStart="bottom"
      verticalScrollbarOptions={{visible: false}}
    >
      <ScrollCoordinates.Provider
        value={{
          topRow: props.state.scrollTop,
          viewRows: props.state.viewRows,
          content: () => props.state.scroll()?.content,
        }}
      >
        <ActivityNavigation.Provider
          value={{
            anchors: props.state.activityAnchors,
            toggle: (_itemId, id) => props.state.toggleActivity(id),
            expandHint: props.state.toggleKey(),
          }}
        >
          <Show
            when={props.state.data().conversation.items.length > 0}
            fallback={
              <Text dimColor>
                {!props.state.client.toolsEnabled()
                  ? props.state.tr(
                      'Tools are disabled for the current model; no recorded transcript available.',
                      'Mô hình hiện tại đã tắt công cụ. Không có bản ghi cuộc trò chuyện.',
                    )
                  : props.state.isRunning()
                    ? props.state.tr('Waiting for agent activity…', 'Đang chờ tác nhân hoạt động…')
                    : props.state.tr(
                        'No transcript entries recorded for this agent.',
                        'Chưa có bản ghi cuộc trò chuyện của tác nhân này.',
                      )}
              </Text>
            }
          >
            <For each={props.state.data().conversation.items}>
              {item => (
                <Box flexDirection="column" flexShrink={0} marginBottom={1}>
                  <TranscriptItem
                    item={item}
                    width={props.state.props.width}
                    detailed={props.state.detailed()}
                    focusedId={props.state.focused()}
                    expandedIds={props.state.expanded()}
                  />
                </Box>
              )}
            </For>
          </Show>
        </ActivityNavigation.Provider>
      </ScrollCoordinates.Provider>
    </scrollbox>
  );
}

export function AgentConversationFooter(props: {state: AgentConversationState}) {
  const ui = useUiTheme();

  return (
    <Box height={3} flexShrink={0} flexDirection="column">
      <Rule width={props.state.props.width} />
      <Box
        width={props.state.props.width}
        height={1}
        overflow="hidden"
        minWidth={0}
        onMouseDown={event => {
          if (!isPrimaryClick(event)) return;
          if (
            !props.state.following() &&
            !props.state.delivery() &&
            !props.state.props.message &&
            props.state.toolbarEnabled()
          ) {
            event.stopPropagation();
            props.state.toBottom();
          }
        }}
      >
        <TextLine width={props.state.props.width} wrap="truncate-end" color={ui.color('dim')}>
          {props.state.delivery() ||
            props.state.props.message ||
            `${props.state.data().owned?.toolCount ?? 0} ${props.state.tr((props.state.data().owned?.toolCount ?? 0) === 1 ? 'tool' : 'tools', 'công cụ')} · ${props.state.following() ? props.state.tr('following', 'đang theo dõi') : `${props.state.followKey()} ${props.state.tr('follow', 'theo dõi')}`}${props.state.data().conversation.snapshot ? props.state.tr(' · activity snapshot', ' · ảnh chụp hoạt động') : ''}${props.state.props.agentPosition ? ` · agent ${props.state.props.agentPosition} (${props.state.previousAgentKey()}/${props.state.nextAgentKey()})` : ''}`}
        </TextLine>
      </Box>
      <Show
        when={props.state.composing()}
        fallback={
          <Box width={props.state.props.width} height={1} overflow="hidden" minWidth={0}>
            <ClickableFooterBar isActive={!props.state.composing()} items={props.state.footerItems()} />
          </Box>
        }
      >
        <TextLine width={props.state.props.width} wrap="truncate-end">
          {formatAgentComposeLine(
            props.state.draft(),
            props.state.props.width,
            props.state.composeSendKey(),
            props.state.composeCancelKey(),
            props.state.sending(),
            props.state.language(),
          )}
        </TextLine>
      </Show>
    </Box>
  );
}
