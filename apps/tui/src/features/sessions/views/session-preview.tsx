/** @jsxImportSource @opentui/solid */
import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {StudioMetaGrid, StudioSection} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText} from '../../../ui/primitives/text-line';
import {
  buildSessionMetaRows,
  buildWrappedPreviewLines,
  computeInspectorMaxPreviewLines,
  extractRecentPreviewLines,
  messageCount,
} from '../presentation';
import type {TranslateFn} from '../types';

export function SessionDetailInspector(props: {
  session: SessionSummary;
  record: SessionRecord | undefined;
  detailWidth: number;
  effectiveRows: number;
  fullScreen: boolean;
  activeSessionId: string | null | undefined;
  waitingSessionId: string | null;
  now: number;
  language: UiLanguage;
  translate: TranslateFn;
  mode: 'root' | 'target';
  showRenameHint?: boolean;
  actions?: readonly InspectorActionItem[];
  detailFocused?: boolean;
  actionCursor?: number;
  onInvokeAction?: (idx: number) => void;
}) {
  const theme = useTheme();
  const isActiveSession = () => props.session.id === props.activeSessionId;
  const metaRows = () =>
    buildSessionMetaRows(
      props.translate,
      props.language,
      props.session,
      isActiveSession(),
      props.waitingSessionId,
      props.now,
    );
  const compactInspector = () => props.effectiveRows < 28;
  const showDivider = () => !compactInspector();
  const maxPreviewLines = () =>
    computeInspectorMaxPreviewLines({
      rows: props.effectiveRows,
      compact: compactInspector(),
      fullScreen: props.fullScreen,
      mode: props.mode,
      metaRowsCount: metaRows().length,
      actionsCount: props.actions?.length ?? 0,
      showRenameHint: props.showRenameHint,
    });
  const lines = () =>
    buildWrappedPreviewLines(
      props.translate,
      props.session,
      props.record,
      Math.max(16, props.detailWidth - 2),
      maxPreviewLines(),
    );

  return (
    <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
      <Text bold color={theme.color('accent')} wrap="truncate-end">
        {safeText(props.session.title || props.session.id)}
      </Text>
      <StudioSection
        title={props.translate('Session details', 'Chi tiết phiên')}
        width={props.detailWidth}
        divider={showDivider()}
        marginTop={compactInspector() ? 0 : 1}
      >
        <StudioMetaGrid width={props.detailWidth} rows={metaRows()} />
      </StudioSection>
      <StudioSection
        title={
          compactInspector()
            ? `${props.translate('Conversation Preview', 'Xem trước cuộc trò chuyện')} · ${messageCount(props.session.messageCount, props.translate)}${isActiveSession() ? props.translate(' · Active session', ' · Phiên đang mở') : ''}`
            : props.translate('Conversation preview', 'Xem trước cuộc trò chuyện')
        }
        width={props.detailWidth}
        marginTop={compactInspector() ? 0 : 1}
      >
        <Show when={!compactInspector()}>
          <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
            {`${props.translate('Preview', 'Xem trước')} · ${messageCount(props.session.messageCount, props.translate)}${isActiveSession() ? props.translate(' · Active session', ' · Phiên đang mở') : ''}`}
          </Text>
        </Show>
        <For each={lines()}>
          {wrapped => (
            <Text color={theme.color('foreground')} wrap="truncate-end">
              {`  ${wrapped}`}
            </Text>
          )}
        </For>
      </StudioSection>
      <Show when={props.mode === 'root' && props.actions && props.onInvokeAction}>
        <InspectorActions
          actions={props.actions!}
          focused={Boolean(props.detailFocused)}
          cursor={props.actionCursor ?? 0}
          onInvoke={props.onInvokeAction!}
        />
      </Show>
      <Show when={props.showRenameHint}>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <TextLine color={theme.color('foregroundMuted')}>
            {isActiveSession()
              ? props.translate('Rename: Edit title of active session', 'Đổi tên: Sửa tên phiên đang mở')
              : props.translate('Rename:', 'Đổi tên:')}
          </TextLine>
          <Show when={!isActiveSession()}>
            <TextLine color={theme.color('foregroundMuted')}>
              {props.translate('  Switches to this session and renames it', '  Chuyển sang phiên này để đổi tên')}
            </TextLine>
          </Show>
        </Box>
      </Show>
    </Box>
  );
}

export function SessionCompactPreview(props: {
  session: SessionSummary;
  record: SessionRecord | undefined;
  activeSessionId: string | null | undefined;
  dialogWidth: number;
  translate: TranslateFn;
}) {
  const theme = useTheme();
  const lines = () =>
    extractRecentPreviewLines(props.translate, props.session, props.record, Math.max(16, props.dialogWidth - 8));

  return (
    <Box flexDirection="column" minWidth={0} marginTop={1} flexShrink={0}>
      <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
        {`  ${props.translate('Preview', 'Xem trước')} · ${messageCount(props.session.messageCount, props.translate)}${props.session.id === props.activeSessionId ? props.translate(' · Active session', ' · Phiên đang mở') : ''}`}
      </Text>
      <For each={lines()}>
        {line => (
          <Text color={theme.color('foreground')} wrap="truncate-end">
            {`    ${line}`}
          </Text>
        )}
      </For>
    </Box>
  );
}
