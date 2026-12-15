/** @jsxImportSource @opentui/solid */
import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {
  InspectorActions,
  MasterDetailPane,
  useMasterDetailFocus,
  type InspectorActionItem,
} from '../../../ui/layout/master-detail';
import {ListDetailStudio} from '../../../ui/layout/list-detail-studio';
import {ListPicker, type PickerItem} from '../../../ui/input/list-picker';
import {TextLine} from '../../../ui/primitives/text-line';
import type {FooterActionItem} from '../../../ui/layout/action-bar';
import type {StudioOverviewSegment, StudioTabItem} from '../../../ui/layout/studio-chrome';
import type {SessionFilterTab, SessionStudioTab, TranslateFn} from '../types';
import {SessionCompactPreview, SessionDetailInspector} from './session-preview';
import {SessionRootShortcuts} from './session-shortcuts';

export function SessionListView(props: {
  width: number;
  effectiveRows: number;
  fullScreen: boolean;
  hasTarget: boolean;
  busy: boolean;
  message: string | undefined;
  sessionsCount: number;
  activeSessionsCount: number;
  runningCount: number;
  tab: SessionFilterTab;
  studioTabs: readonly StudioTabItem<SessionStudioTab>[];
  overviewSegments: readonly StudioOverviewSegment[];
  rootItems: readonly PickerItem[];
  rootFooterItems: readonly FooterActionItem[];
  inspectorActions: readonly InspectorActionItem[];
  focus: ReturnType<typeof useMasterDetailFocus>;
  listVisibleRows: number;
  highlightedSession: SessionSummary | undefined;
  previewActive: boolean;
  activeSessionId: string | null | undefined;
  waitingSessionId: string | null;
  now: number;
  language: UiLanguage;
  translate: TranslateFn;
  recordFor: (session: SessionSummary) => SessionRecord | undefined;
  resumable: (session: SessionSummary) => boolean;
  onClose: () => void;
  onSelectTab: (next: SessionStudioTab) => void;
  onQueryChange: (q: string) => void;
  onHighlight: (id: string | null) => void;
  onSelectRootItem: (id: string) => void;
  onStartNew: () => void;
  onOpenRename: (id: string) => void;
  onFork: (id: string) => void;
  onOpenDelete: (id: string) => void;
}) {
  const theme = useTheme();

  return (
    <ListDetailStudio
      title={props.translate('Resume session', 'Mở lại phiên')}
      width={props.width}
      onClose={props.onClose}
      footer={props.rootFooterItems}
      footerActive={!props.hasTarget && !props.busy}
      message={props.message}
      tabs={{
        items: props.studioTabs,
        selected: props.tab,
        onSelect: props.onSelectTab,
        hint: props.translate('Tab/Shift+Tab switch · Click any tab', 'Tab/Shift+Tab đổi thẻ · Có thể bấm vào thẻ'),
        isActive: !props.hasTarget && !props.busy,
        cycleKeys: !props.hasTarget && !props.focus.detailFocused() && !props.busy,
      }}
      empty={
        props.sessionsCount > 0
          ? undefined
          : {
              intro: props.translate(
                'Start a new chat with Ctrl+N or click + New Chat to begin a conversation in this workspace.',
                'Nhấn Ctrl+N hoặc chọn + Chat mới để bắt đầu trò chuyện trong thư mục này.',
              ),
            }
      }
      overview={{
        total: `${props.sessionsCount} ${props.sessionsCount === 1 ? 'session' : 'sessions'}`,
        segments: props.overviewSegments,
      }}
    >
      <MasterDetailPane
        width={Math.max(20, props.width - 4)}
        rows={props.effectiveRows}
        minSplitWidth={props.sessionsCount > 0 ? 88 : Number.MAX_SAFE_INTEGER}
        masterRatio={0.46}
        masterMin={42}
        focus={props.focus}
        actions={props.inspectorActions}
        master={(_masterWidth, isSplit) => (
          <ListPicker
            items={props.rootItems}
            sectionGroups
            placeholder={props.translate('Filter sessions…', 'Lọc phiên…')}
            showSearch
            empty={
              props.tab === 'active'
                ? props.translate('No active chat yet.', 'Chưa có phiên đang mở.')
                : props.tab === 'running'
                  ? props.translate('Nothing is running in the background.', 'Không có tác vụ nền đang chạy.')
                  : props.translate('No saved chats to resume yet.', 'Chưa có phiên đã lưu để mở lại.')
            }
            visibleRows={props.listVisibleRows}
            isActive={!isSplit || !props.focus.detailFocused()}
            onQueryChange={props.onQueryChange}
            onHighlight={item => props.onHighlight(item.id === '__new' ? null : item.id)}
            hint={false}
            onSelect={item => props.onSelectRootItem(item.id)}
          />
        )}
        detail={detailWidth => {
          const s = props.highlightedSession;
          if (!s) {
            return (
              <Box flexDirection="column" width={detailWidth} minWidth={0}>
                <TextLine color={theme.color('foregroundMuted')}>
                  {props.tab === 'active' && !props.activeSessionsCount
                    ? props.translate('No active chat yet.', 'Chưa có phiên đang mở.')
                    : props.tab === 'running' && !props.runningCount
                      ? props.translate('Nothing is running in the background.', 'Không có tác vụ nền đang chạy.')
                      : props.translate('No matching session.', 'Không tìm thấy phiên phù hợp.')}
                </TextLine>
                <InspectorActions
                  actions={props.inspectorActions}
                  focused={props.focus.detailFocused()}
                  cursor={props.focus.actionCursor()}
                  onInvoke={idx => props.focus.invokeAction(idx)}
                />
              </Box>
            );
          }
          return (
            <SessionDetailInspector
              session={s}
              record={props.recordFor(s)}
              detailWidth={detailWidth}
              effectiveRows={props.effectiveRows}
              fullScreen={props.fullScreen}
              activeSessionId={props.activeSessionId}
              waitingSessionId={props.waitingSessionId}
              now={props.now}
              language={props.language}
              translate={props.translate}
              mode="root"
              actions={props.inspectorActions}
              detailFocused={props.focus.detailFocused()}
              actionCursor={props.focus.actionCursor()}
              onInvokeAction={idx => props.focus.invokeAction(idx)}
            />
          );
        }}
      />
      <Show when={props.previewActive ? props.highlightedSession : undefined}>
        {s => (
          <SessionCompactPreview
            session={s()}
            record={props.recordFor(s())}
            activeSessionId={props.activeSessionId}
            dialogWidth={props.width}
            translate={props.translate}
          />
        )}
      </Show>
      <SessionRootShortcuts
        onNew={props.onStartNew}
        onRename={() => {
          const s = props.highlightedSession;
          if (s) props.onOpenRename(s.id);
        }}
        onFork={() => {
          const s = props.highlightedSession;
          if (s) props.onFork(s.id);
        }}
        onDelete={() => {
          const s = props.highlightedSession;
          if (s) props.onOpenDelete(s.id);
        }}
        hasHighlighted={() => {
          const s = props.highlightedSession;
          return Boolean(s && props.resumable(s));
        }}
        disabled={() => props.busy}
      />
    </ListDetailStudio>
  );
}
