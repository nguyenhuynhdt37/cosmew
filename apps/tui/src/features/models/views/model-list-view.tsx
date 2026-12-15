/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {ModelInfo, Provider} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {ListPicker} from '../../../ui/input/list-picker';
import {StudioEmptyState} from '../../../ui/layout/studio-chrome';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {effortNotice, hasBudgetHint, levelsFor, type ModelPickerEntry} from '../logic';
import {isPrimaryClick} from '../list-model';
import type {ModelsActiveTab, TranslateFn} from '../types';

export function ModelListView(props: {
  masterWidth: number;
  dialogWidth: number;
  isSplit: boolean;
  hiddenCount: number;
  showAll: boolean;
  searchQuery: string;
  restoredQuery: string;
  tab: ModelsActiveTab;
  isEmptyRecent: boolean;
  activeEntry: ModelPickerEntry | undefined;
  highlightedModel: ModelInfo | undefined;
  highlightedProvider: Provider | undefined;
  activeEffort: string;
  note: string;
  language: UiLanguage;
  t: TranslateFn;
  listItems: readonly ModelPickerEntry[];
  detailFocused: boolean;
  initialCursor: number;
  visibleRows: number;
  mainInputEnabled: boolean;
  onQueryChange: (query: string) => void;
  onHighlight: (id: string) => void;
  onSelectEntry: (entry: ModelPickerEntry) => void;
  onSwitchToAll: () => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <>
      <Show when={props.hiddenCount > 0 && !props.searchQuery && props.tab === 'all'}>
        <TextLine>{`${props.hiddenCount} non-coding models · Alt+A ${props.showAll ? 'hide' : 'show all'}`}</TextLine>
      </Show>
      <Show when={!props.isSplit && hasBudgetHint(props.highlightedModel, props.highlightedProvider)}>
        <TextLine wrap="truncate-end">
          {props.t('Budget-based thinking: level sets the token budget', 'Mức suy luận quyết định ngân sách token')}
        </TextLine>
      </Show>
      <Show
        when={!props.isEmptyRecent}
        fallback={
          <Box flexDirection="column" minWidth={0}>
            <StudioEmptyState
              intro={props.t(
                'No recently used models yet. Switch to All Models to choose one.',
                'Chưa có mô hình dùng gần đây. Mở Tất cả mô hình để chọn.',
              )}
              width={props.isSplit ? props.masterWidth : props.dialogWidth}
            />
            <Box
              marginTop={1}
              minWidth={0}
              onMouseDown={event => {
                if (!isPrimaryClick(event)) return;
                event.stopPropagation();
                if (props.mainInputEnabled) props.onSwitchToAll();
              }}
            >
              <Text bold color={ui.color('selected')} wrap="truncate-end">
                {props.t('❯ Switch to All Models', '❯ Xem tất cả mô hình')}
              </Text>
              <Text color={theme.color('foregroundMuted')}>{' (Enter / Tab)'}</Text>
            </Box>
          </Box>
        }
      >
        <Show
          when={props.activeEntry?.kind === 'connect'}
          fallback={
            <Show
              when={props.activeEntry?.kind === 'disconnected'}
              fallback={
                <Show
                  when={props.highlightedModel && levelsFor(props.highlightedModel).length}
                  fallback={
                    <Show when={!props.isSplit && props.highlightedModel}>
                      <TextLine>
                        {props.note || effortNotice(props.highlightedModel, props.highlightedProvider, props.language)}
                      </TextLine>
                    </Show>
                  }
                >
                  <TextLine>
                    {`←/→ effort: ${props.activeEffort}${!props.isSplit && props.dialogWidth >= 50 ? ` (${levelsFor(props.highlightedModel).join(' · ')})` : ''}${props.note ? ' · ' + props.note : ''}`}
                  </TextLine>
                </Show>
              }
            >
              <Show when={!props.isSplit}>
                <TextLine>{`${props.activeEntry!.providerName} is not connected · press Enter to sign in`}</TextLine>
              </Show>
            </Show>
          }
        >
          <Show when={!props.isSplit}>
            <TextLine>
              {props.t(
                'Open provider connection setup or add a custom endpoint',
                'Thiết lập kết nối nhà cung cấp hoặc thêm điểm cuối API tùy chỉnh',
              )}
            </TextLine>
          </Show>
        </Show>
        <ListPicker
          items={props.listItems}
          isActive={!props.detailFocused}
          filterable
          showSearch
          initialQuery={props.restoredQuery}
          initialCursor={props.initialCursor}
          placeholder={props.t('Search models or providers', 'Tìm mô hình hoặc nhà cung cấp')}
          onQueryChange={props.onQueryChange}
          visibleRows={props.visibleRows}
          hint={false}
          onHighlight={item => props.onHighlight(item.id)}
          onSelect={props.onSelectEntry}
        />
      </Show>
    </>
  );
}
