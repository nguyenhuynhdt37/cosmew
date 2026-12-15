/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {useKeymap} from '../../../contexts/keymap';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useUiText} from '../../../contexts/ui-language';
import {DialogBody, DialogFrame} from '../../../ui/dialog/dialog-layout';
import {ClickableFooterBar, type FooterActionItem} from '../../../ui/layout/action-bar';
import {TextLine} from '../../../ui/primitives/text-line';
import type {SecurityNotesProps} from '../types';

export function SecurityNotes(props: SecurityNotesProps) {
  const terminal = useTerminalSize();
  const theme = useTheme();
  const copy = useUiText(
    {
      title: 'Security notes:',
      mistakes: 'Cosmew can make mistakes.',
      review: 'Review edits and commands before approving them.',
      trusted: 'Trusted code reduces prompt injection risk.',
      keys: 'Shift+Tab cycles permission mode · Esc stops a turn · /view switches Inline & Fullscreen · ? opens help.',
      continue: 'to continue',
      back: 'back',
      exit: 'exit',
    },
    {
      title: 'Lưu ý bảo mật',
      mistakes: 'Cosmew có thể mắc lỗi.',
      review: 'Xem kỹ thay đổi và lệnh trước khi phê duyệt.',
      trusted: 'Mã nguồn đáng tin cậy giúp giảm nguy cơ bị chèn chỉ dẫn độc hại.',
      keys: 'Shift+Tab đổi chế độ quyền · Esc dừng lượt · /view đổi Inline và Fullscreen · ? mở trợ giúp.',
      continue: 'tiếp tục',
      back: 'quay lại',
      exit: 'thoát',
    },
  );

  useKeymap({
    submit: () => {
      props.onContinue();
    },
    ...(props.onBack || props.onExit
      ? {
          close: () => {
            if (props.onBack) props.onBack();
            else props.onExit?.();
          },
        }
      : {}),
  });

  const footerItems = createMemo<FooterActionItem[]>(() => [
    {id: 'continue', keys: 'Enter', label: copy().continue, onTrigger: () => props.onContinue()},
    ...(props.onBack
      ? [{id: 'back', keys: 'Esc', label: copy().back, onTrigger: () => props.onBack?.()}]
      : props.onExit
        ? [{id: 'exit', keys: 'Esc', label: copy().exit, onTrigger: () => props.onExit?.()}]
        : []),
  ]);

  return (
    <DialogFrame
      width={props.width ?? terminal().columns}
      header={{title: copy().title, subtitle: props.progress}}
      body={
        <DialogBody>
          <TextLine bold>{copy().mistakes}</TextLine>
          <TextLine>{copy().review}</TextLine>
          <TextLine>{copy().trusted}</TextLine>
          <TextLine color={theme.color('foregroundMuted')}>{copy().keys}</TextLine>
        </DialogBody>
      }
      footer={<ClickableFooterBar wrap items={footerItems()} />}
    />
  );
}
