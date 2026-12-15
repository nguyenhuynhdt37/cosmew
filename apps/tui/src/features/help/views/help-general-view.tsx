/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {DialogBody} from '../../../ui/dialog/dialog-layout';
import {PillBar, type ActionPill} from '../../../ui/layout/action-bar';
import {TextLine} from '../../../ui/primitives/text-line';
import {HELP_INTRO, HELP_MORE} from '../logic';

export interface HelpGeneralViewProps {
  vietnamese: boolean;
  fullScreen: boolean;
  width: number;
  quickJumpPills: readonly ActionPill[];
  shortcuts: readonly string[];
  copy: (text: string) => string;
}

export function HelpGeneralView(props: HelpGeneralViewProps) {
  const theme = useTheme();

  return (
    <DialogBody arrowKeys>
      <TextLine>
        {props.vietnamese
          ? 'Cosmew hiểu kho mã, sửa tệp khi được bạn cho phép và chạy lệnh ngay trong terminal.'
          : HELP_INTRO}
      </TextLine>
      <TextLine color={theme.color('foregroundMuted')}>
        {props.vietnamese
          ? 'Chế độ hiển thị: toàn màn hình (mặc định) hoặc cuộn trực tiếp trong terminal. Đổi bằng /view, /inline, /fullscreen hoặc Alt+V.'
          : 'Display modes: Fullscreen workspace (default) or Inline native terminal scrollback — switch anytime with /view, /inline, /fullscreen, or Alt+V.'}
      </TextLine>
      <Show when={props.fullScreen && props.width >= 92}>
        <Box marginTop={1}>
          <PillBar items={props.quickJumpPills} />
        </Box>
      </Show>
      <Box height={1} />
      <TextLine bold>{props.copy('Shortcuts')}</TextLine>
      <For each={props.shortcuts}>{row => <TextLine>{row}</TextLine>}</For>
      <Box height={1} />
      <TextLine>{props.vietnamese ? 'Xem thêm tài liệu Cosmew trong kho mã (docs/).' : HELP_MORE}</TextLine>
    </DialogBody>
  );
}
