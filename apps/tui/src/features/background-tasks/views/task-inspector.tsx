/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {VisibleTask} from '../tasks';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {StudioMetaGrid, StudioProblemCard, StudioSection} from '../../../ui/layout/studio-chrome';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {buildTaskMetaRows, formatTaskPreviewLines} from '../logic';
import type {TaskStudioTab} from '../types';

export function TaskInspectorView(props: {
  item: VisibleTask;
  width: number;
  elapsed: string;
  maxPreviewLines: number;
  showDivider?: boolean;
  onOpen: (id: string) => void;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  onInvoke: (index: number) => void;
}) {
  const theme = useTheme();
  const tr = useTranslateText();
  const cardWidth = () => Math.max(16, props.width - 2);
  const metaRows = createMemo(() => buildTaskMetaRows(props.item, props.elapsed, tr));
  const previewLines = createMemo(() =>
    formatTaskPreviewLines(props.item.outputTail, props.width, props.maxPreviewLines),
  );

  return (
    <Box flexDirection="column" width={props.width} minWidth={0} overflow="hidden">
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <Text bold color={theme.color('accent')} wrap="truncate-end">
          {safeText(props.item.description)}
        </Text>
      </Box>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection
          title={tr('Task details', 'Chi tiết tác vụ')}
          width={props.width}
          divider={props.showDivider}
          marginTop={1}
        >
          <StudioMetaGrid width={props.width} rows={metaRows()} />
        </StudioSection>
      </Box>
      <Show when={props.item.status === 'failed'}>
        <Box marginTop={1} flexShrink={0} minWidth={0}>
          <StudioProblemCard
            title={
              props.item.exitCode != null
                ? `Task failed (Exit ${props.item.exitCode})`
                : tr('Task failed', 'Tác vụ thất bại')
            }
            explanation={
              props.item.kind === 'agent'
                ? tr(
                    'Open the agent conversation to review the error and tool steps.',
                    'Mở cuộc trò chuyện của tác nhân để xem lỗi và các bước đã chạy.',
                  )
                : tr('Open full output to inspect the error log.', 'Mở toàn bộ đầu ra để xem nhật ký lỗi.')
            }
            quickFixKey="Enter"
            quickFixLabel={
              props.item.kind === 'agent'
                ? tr('Open conversation', 'Mở cuộc trò chuyện')
                : tr('Open full output', 'Xem toàn bộ đầu ra')
            }
            onQuickFix={() => props.onOpen(props.item.id)}
            tone="error"
            width={cardWidth()}
          />
        </Box>
      </Show>
      <Show when={props.item.waitingForPermission}>
        <Box marginTop={1} flexShrink={0} minWidth={0}>
          <StudioProblemCard
            title={tr('Waiting for permission approval', 'Đang chờ cấp quyền')}
            explanation={tr(
              'This agent is paused until its pending permission request is resolved.',
              'Tác nhân tạm dừng đến khi có quyết định cấp quyền.',
            )}
            quickFixKey="Enter"
            quickFixLabel={tr('Inspect agent', 'Xem tác nhân')}
            onQuickFix={() => props.onOpen(props.item.id)}
            tone="warning"
            width={cardWidth()}
          />
        </Box>
      </Show>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <StudioSection
          title={tr('Output preview', 'Xem trước đầu ra')}
          width={props.width}
          divider={props.showDivider}
          marginTop={1}
        >
          <Show
            when={previewLines().length > 0}
            fallback={
              <TextLine color={theme.color('foregroundMuted')}>
                {tr('No output captured yet.', 'Chưa có đầu ra.')}
              </TextLine>
            }
          >
            <For each={previewLines()}>{line => <TextLine>{line}</TextLine>}</For>
          </Show>
        </StudioSection>
      </Box>
      <Box flexDirection="column" flexShrink={0} minWidth={0}>
        <InspectorActions
          actions={props.actions}
          focused={props.detailFocused}
          cursor={props.actionCursor}
          onInvoke={props.onInvoke}
        />
      </Box>
    </Box>
  );
}

export function TaskInspectorEmpty(props: {
  width: number;
  tab: TaskStudioTab;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  onInvoke: (index: number) => void;
}) {
  const theme = useTheme();
  const tr = useTranslateText();

  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <TextLine color={theme.color('foregroundMuted')}>
        {props.tab === 'running'
          ? tr(
              'No running tasks right now. Press 1 to view all tasks.',
              'Không có tác vụ đang chạy. Nhấn 1 để xem tất cả.',
            )
          : props.tab === 'agents'
            ? tr('No agents yet. Press 1 to view all tasks.', 'Chưa có tác nhân. Nhấn 1 để xem tất cả tác vụ.')
            : props.tab === 'shell'
              ? tr(
                  'No shell tasks or dev servers yet. Press 1 to view all tasks.',
                  'Chưa có lệnh shell hoặc máy chủ dev. Nhấn 1 để xem tất cả.',
                )
              : tr(
                  'No completed tasks yet. Press 1 to view all tasks.',
                  'Chưa có tác vụ hoàn tất. Nhấn 1 để xem tất cả.',
                )}
      </TextLine>
      <InspectorActions
        actions={props.actions}
        focused={props.detailFocused}
        cursor={props.actionCursor}
        onInvoke={props.onInvoke}
      />
    </Box>
  );
}
