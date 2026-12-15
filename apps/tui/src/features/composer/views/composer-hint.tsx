/** @jsxImportSource @opentui/solid */
import {createMemo, For} from 'solid-js';
import {textWidth} from '../../../platform/input/text';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {KeyHint} from '../../../ui/input/key-hint';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {ComposerController} from '../use-composer';

export function ComposerHint(props: {controller: ComposerController; width: number; bash: boolean}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const complete = useBindingLabel('Autocomplete', 'autocomplete:accept');
  const previous = useBindingLabel('Autocomplete', 'autocomplete:previous');
  const next = useBindingLabel('Autocomplete', 'autocomplete:next');
  const dismiss = useBindingLabel('Autocomplete', 'autocomplete:dismiss');
  const send = useBindingLabel('Chat', 'chat:submit');
  const newline = useBindingLabel('Chat', 'chat:newline');
  const mode = useBindingLabel('Chat', 'chat:cycleMode');
  const history = useBindingLabel('Global', 'history:search');
  const palette = useBindingLabel('Global', 'app:commandPalette');

  const computed = createMemo(() => {
    const controller = props.controller;
    const prevKey = previous().split('/')[0]!;
    const nextKey = next().split('/')[0]!;
    const sendKey = send().split('/')[0]!;
    const completeKey = complete().split('/')[0]!;
    const dismissKey = dismiss().split('/')[0]!;
    const newlineKey = newline().split('/')[0]!;
    const modeKey = mode().split('/')[0]!;
    const historyKey = history().split('/')[0]!;
    const paletteKey = palette().split('/')[0]!;
    const compact = props.width < 56;
    const suggestions = [
      [prevKey, nextKey].filter(key => key !== 'unbound').join('/'),
      compact ? '' : tr('select', 'chọn'),
    ];
    const enterAction =
      controller.selected < 0
        ? compact
          ? tr('send', 'gửi')
          : tr('send as typed', 'gửi nội dung đã nhập')
        : controller.completionRunsCommand
          ? tr('run', 'chạy')
          : tr('insert', 'chèn');
    const hints = controller.items.length
      ? [
          [sendKey, enterAction],
          [completeKey, compact ? tr('fill', 'điền') : tr('complete', 'hoàn thành')],
          suggestions,
          [dismissKey, compact ? '' : tr('dismiss', 'đóng')],
        ]
      : controller.startupSuggestion
        ? [
            [[completeKey, '→'].filter(key => key !== 'unbound').join('/'), tr('accept suggestion', 'dùng gợi ý')],
            [modeKey, tr('permissions', 'quyền')],
            ['/', tr('commands', 'lệnh')],
            ...(controller.workspaceAccess ? [['@', tr('files', 'tệp')]] : []),
            [paletteKey, tr('palette', 'bảng lệnh')],
            [historyKey, tr('history', 'lịch sử')],
          ]
        : [
            [
              sendKey,
              controller.busy
                ? tr('queue/steer', 'xếp hàng / điều hướng')
                : props.bash
                  ? tr('run shell', 'chạy lệnh shell')
                  : tr('send', 'gửi'),
            ],
            [newlineKey, tr('new line', 'xuống dòng')],
            ...(!controller.busy ? [[modeKey, tr('permissions', 'quyền')]] : []),
            ...(!controller.draft.value && !controller.busy
              ? [
                  ['/', tr('commands', 'lệnh')],
                  ...(controller.workspaceAccess ? [['@', tr('files', 'tệp')]] : []),
                  [paletteKey, tr('palette', 'bảng lệnh')],
                  [historyKey, tr('history', 'lịch sử')],
                ]
              : []),
          ];
    const vimHint = controller.vimMode === 'INSERT' ? '-- INSERT --' : '';
    let remaining = Math.max(0, props.width - 2 - textWidth(vimHint));
    const displayed: [string, string][] = [];
    for (const [key, label] of hints) {
      if (!key || key === 'unbound') continue;
      const size = textWidth(label ? `${key} ${label}` : key) + (vimHint || displayed.length ? 3 : 0);
      if (size > remaining) continue;
      displayed.push([key, label ?? '']);
      remaining -= size;
    }
    return {vimHint, displayed};
  });

  return (
    <Box width={props.width} paddingLeft={2}>
      <Text wrap="truncate-end" color={ui.color('dim')}>
        {computed().vimHint}
        <For each={computed().displayed}>
          {(entry, index) => (
            <Text>
              {computed().vimHint || index() ? ' · ' : ''}
              <KeyHint keys={entry[0]} label={entry[1]} />
            </Text>
          )}
        </For>
      </Text>
    </Box>
  );
}
