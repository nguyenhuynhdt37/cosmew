/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import type {SlashCommandDef} from '@cosmew/sdk';
import type {Keymap} from '../../../keymap/keymap';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {safeText, TextLine, wrapText} from '../../../ui/primitives/text-line';
import {StudioMetaGrid, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {MasterDetailFocusController} from '../../../ui/layout/master-detail';
import {shortcutForCommand} from '../catalog';
import type {PaletteCommandEntry, TranslateFn} from '../types';

export interface PaletteCommandInspectorProps {
  detailWidth: number;
  availableRows: number;
  compact: boolean;
  categoryRows: number;
  dividerRows: number;
  hasNotice: boolean;
  busy: boolean;
  keymap: Keymap;
  selectedEntry: PaletteCommandEntry | undefined;
  inspectorActions: readonly InspectorActionItem[];
  focus: MasterDetailFocusController;
  tr: TranslateFn;
  categoryLabel: (value: string) => string;
  title: (item: SlashCommandDef) => string;
  description: (item: SlashCommandDef) => string;
}

export function PaletteCommandInspector(props: PaletteCommandInspectorProps) {
  const ui = useUiTheme();

  const inspectorInnerHeight = () =>
    Math.max(
      4,
      props.availableRows -
        (props.compact ? 4 : 6 + props.categoryRows) -
        props.dividerRows -
        (props.hasNotice ? 1 : 0) -
        2,
    );
  const tight = () => inspectorInnerHeight() < 12;

  return (
    <Show
      when={props.selectedEntry}
      fallback={
        <TextLine color={ui.color('dim')}>
          {props.tr(
            'No matching commands. Clear search or switch category to browse.',
            'Không tìm thấy lệnh. Hãy xóa từ khóa hoặc chọn nhóm khác.',
          )}
        </TextLine>
      }
    >
      {entry => {
        const item = () => entry().item;
        const disabled = () => props.busy && !item().duringRequest;
        const shortcut = () => shortcutForCommand(props.keymap, item());
        const metaRows = createMemo<StudioMetaRow[]>(() => {
          const current = item();
          const list: StudioMetaRow[] = [
            {
              label: props.tr('Command', 'Lệnh'),
              value: current.command,
              tone: disabled() ? 'foregroundMuted' : 'accent',
            },
            {label: props.tr('Category', 'Nhóm'), value: props.categoryLabel(current.category), tone: 'info'},
          ];
          const badge = shortcut();
          if (badge) list.push({label: props.tr('Shortcut', 'Phím tắt'), value: badge});
          if (current.aliases.length > 0) {
            list.push({label: props.tr('Aliases', 'Tên khác'), value: current.aliases.join(', ')});
          }
          if (current.arguments) {
            list.push({
              label: props.tr('Arguments', 'Tham số'),
              value:
                current.arguments === 'required'
                  ? props.tr('required (opens picker or prompt)', 'bắt buộc (mở hộp chọn hoặc nhập)')
                  : props.tr('optional', 'tùy chọn'),
            });
          }
          list.push({
            label: props.tr('Availability', 'Trạng thái'),
            value: disabled()
              ? props.tr('Blocked while streaming', 'Đợi phản hồi hoàn tất')
              : props.busy
                ? props.tr('Available during active turn', 'Có thể dùng trong lượt hiện tại')
                : props.tr('Available', 'Có thể dùng'),
            tone: disabled() ? 'warning' : 'success',
          });
          return list;
        });
        const busyLines = createMemo(() =>
          wrapText(
            props.tr(
              'Unavailable while busy — wait for the turn to finish or press Esc to cancel.',
              'Hãy chờ lượt hiện tại hoàn tất hoặc nhấn Esc để hủy.',
            ),
            Math.max(16, props.detailWidth - 2),
          ).slice(0, tight() ? 1 : 3),
        );
        const maxDescLines = () => {
          const detailsOverhead =
            1 + // dòng tiêu đề lệnh
            (tight() ? 0 : 1) + // marginTop của phần chi tiết lệnh
            1 + // tiêu đề phần chi tiết lệnh
            (tight() ? 0 : 1) + // đường phân cách phần chi tiết lệnh
            metaRows().length +
            (disabled() ? busyLines().length + (tight() ? 0 : 1) : 0) +
            3; // InspectorActions (marginTop + tiêu đề + nút bấm)
          return Math.max(0, inspectorInnerHeight() - detailsOverhead - (tight() ? 1 : 2));
        };
        const descLines = createMemo(() => {
          const budget = maxDescLines();
          if (budget <= 0) return [];
          return wrapText(
            safeText(props.description(item()) || props.tr('No description.', 'Chưa có mô tả.')),
            Math.max(16, props.detailWidth - 2),
          ).slice(0, budget);
        });
        return (
          <Box
            flexDirection="column"
            width={props.detailWidth}
            maxHeight={inspectorInnerHeight()}
            overflow="hidden"
            minWidth={0}
          >
            <Text bold wrap="truncate-end">
              <Text color={ui.color(disabled() ? 'dim' : 'command')}>{item().command}</Text>
              <Text color={disabled() ? ui.color('dim') : undefined}>{`  ${safeText(props.title(item()))}`}</Text>
            </Text>
            <StudioSection
              title={props.tr('Command details', 'Chi tiết lệnh')}
              width={props.detailWidth}
              divider={!tight()}
              marginTop={tight() ? 0 : 1}
            >
              <StudioMetaGrid width={props.detailWidth} rows={metaRows()} />
            </StudioSection>
            <Show when={descLines().length > 0}>
              <StudioSection
                title={props.tr('Description', 'Mô tả')}
                width={props.detailWidth}
                marginTop={tight() ? 0 : 1}
              >
                <For each={descLines()}>{line => <TextLine>{line}</TextLine>}</For>
              </StudioSection>
            </Show>
            <Show when={disabled()}>
              <Box marginTop={tight() ? 0 : 1} flexDirection="column" minWidth={0}>
                <For each={busyLines()}>{line => <TextLine color={ui.color('warning')}>{line}</TextLine>}</For>
              </Box>
            </Show>
            <InspectorActions
              actions={props.inspectorActions}
              focused={props.focus.detailFocused()}
              cursor={props.focus.actionCursor()}
              onInvoke={idx => props.focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }}
    </Show>
  );
}
