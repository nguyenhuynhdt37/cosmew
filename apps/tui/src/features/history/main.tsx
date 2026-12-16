/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box} from '../../ui/primitives/primitives';
import {Rule} from '../../ui/primitives/rule';
import {TextLine} from '../../ui/primitives/text-line';
import type {HistoryProps} from './types';
import {useHistoryView} from './use-history';
import {HistoryFilterBox, HistoryHeader} from './views/history-header';
import {HistoryPreview} from './views/history-preview';
import {HistoryRow} from './views/history-row';

export {
  filterHistory,
  historyAge,
  historyEntryBadge,
  historyScopeLabel,
  recordHistory,
  searchHistory,
  splitQueryMatches,
} from './logic';
export {useHistory} from './use-history';
export {HISTORY_SCOPES, type HistoryProps, type HistoryScope} from './types';

/**
 * Bảng tìm kiếm lịch sử Ctrl+R đồng nhất thiết kế Cosmew: thanh tiêu đề kèm pill phạm vi bấm được
 * và bộ đếm `1/N`, ô lọc bo góc căn khít không tràn lề có con trỏ đầy đủ, danh sách tô nền dòng chọn
 * kèm badge phân loại và mốc thời gian bản địa hóa, cùng khung xem trước cho prompt dài/nhiều dòng.
 */
export function History(props: HistoryProps) {
  const vm = useHistoryView(props);

  return (
    <Box flexDirection="column" width={vm.total()} minWidth={0}>
      <Rule width={vm.total()} glyph="▔" />
      <Box flexDirection="column" paddingX={2} width={vm.total()} minWidth={0}>
        <HistoryHeader
          title={vm.tr('Search prompts', 'Tìm lời nhắc')}
          scope={vm.scope()}
          counter={vm.counterText()}
          language={vm.language()}
          width={vm.contentWidth()}
          onScopeChange={props.onScopeChange}
        />
        <HistoryFilterBox
          query={props.query}
          rendered={vm.queryRendered()}
          placeholder={vm.tr('Filter history…', 'Gõ để lọc lịch sử…')}
          clearLabel={vm.tr('× Ctrl+U', '× Ctrl+U')}
          showClear={vm.showClearHint()}
          width={vm.contentWidth()}
          onClear={props.onClearQuery}
        />
        <Box
          flexDirection="column"
          width={vm.contentWidth()}
          minWidth={0}
          onMouseScroll={event => {
            if (event.scroll) props.onScroll?.(event.scroll.direction === 'up' ? -1 : 1);
          }}
        >
          <Show
            when={props.matches.length > 0}
            fallback={
              <TextLine width={vm.contentWidth()} color={vm.ui.color('dim')}>
                {props.query
                  ? vm.tr(
                      'No matching prompts — press Tab to switch scope',
                      'Không có kết quả — nhấn Tab để đổi phạm vi',
                    )
                  : vm.tr('No prompt history in this scope', 'Chưa có lịch sử lời nhắc trong phạm vi này')}
              </TextLine>
            }
          >
            <For each={vm.shown()}>
              {(entry, offset) => {
                const itemIndex = () => vm.start() + offset();
                return (
                  <HistoryRow
                    entry={entry}
                    index={itemIndex()}
                    active={itemIndex() === vm.index()}
                    query={props.query}
                    hasTimestamps={Boolean(props.timestamps)}
                    timestamp={props.timestamps?.[itemIndex()]}
                    width={vm.contentWidth()}
                    language={vm.language()}
                    onSelect={props.onSelect}
                    onAccept={props.onAccept}
                  />
                );
              }}
            </For>
          </Show>
        </Box>
        <Show when={vm.scrollSummary()}>
          <TextLine width={vm.contentWidth()} color={vm.ui.color('dim')} wrap="truncate-end">
            {`  ${vm.scrollSummary()}`}
          </TextLine>
        </Show>
        <HistoryPreview
          visible={vm.needsPreview()}
          title={
            vm.selectedLineCount() > 1
              ? vm.tr(`Preview · ${vm.selectedLineCount()} lines`, `Xem trước · ${vm.selectedLineCount()} dòng`)
              : vm.tr('Preview', 'Xem trước')
          }
          lines={vm.preview()}
          overflowLines={vm.previewOverflow()}
          overflowLabel={vm.tr(
            `… +${vm.previewOverflow()} more line${vm.previewOverflow() === 1 ? '' : 's'}`,
            `… còn ${vm.previewOverflow()} dòng nữa`,
          )}
          query={props.query}
          width={vm.contentWidth()}
          dimColor={vm.ui.color('dim')}
        />
        <TextLine width={vm.contentWidth()} color={vm.ui.color('dim')} wrap="truncate-end">
          {vm.helpText()}
        </TextLine>
      </Box>
    </Box>
  );
}
