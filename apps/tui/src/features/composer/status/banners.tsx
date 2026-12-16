/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {useInputEnabled} from '../../../contexts/input-scope';
import {useUiLanguage, useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {formatUpdateBannerLayout, isPrimaryClick} from './helpers';
import type {UpdateBannerProps} from './types';

/** Số đếm phản ánh các kết quả SANDBOX_DENIED từ backend trong turn hiện tại, không giám sát log OS. */
export function SandboxBanner(props: {enabled: boolean; count: number; isActive?: boolean; onClick?: () => void}) {
  const tr = useTranslateText();
  const enabled = useInputEnabled(() => props.isActive !== false);
  return (
    <Show when={props.enabled && props.count > 0}>
      <TextLine
        onMouseDown={
          props.onClick
            ? event => {
                if (!enabled() || !isPrimaryClick(event)) return;
                event.stopPropagation();
                props.onClick?.();
              }
            : undefined
        }
      >
        {tr(
          `⧈ Sandbox blocked ${props.count} ${props.count === 1 ? 'operation' : 'operations'}`,
          `⧈ Sandbox đã chặn ${props.count} thao tác`,
        )}
      </TextLine>
    </Show>
  );
}

/** Thông báo cập nhật cố định một dòng phía trên chân trang ở cả hai chế độ Fullscreen và Inline. */
export function UpdateBanner(props: UpdateBannerProps) {
  const {language} = useUiLanguage();
  const ui = useUiTheme();
  const enabled = useInputEnabled(() => props.isActive !== false);
  const layout = createMemo(() =>
    formatUpdateBannerLayout(props.banner, props.width, Boolean(props.onDismiss), props.inset, language()),
  );

  const handleClick = (event: MouseEvent) => {
    const current = layout();
    if (!current || !enabled() || !isPrimaryClick(event)) return;
    const target = event.currentTarget ?? event.target;
    const col = event.x - (target?.x ?? current.pad);
    if (col < 0 || col >= current.totalWidth) return;
    event.stopPropagation();
    if (
      current.dismissStart !== undefined &&
      current.dismissEnd !== undefined &&
      col >= current.dismissStart &&
      col < current.dismissEnd &&
      props.onDismiss
    ) {
      props.onDismiss();
      return;
    }
    if (current.kind === 'available') {
      props.onUpdate?.();
    } else {
      props.onDismiss?.();
    }
  };

  return (
    <Show when={layout()}>
      {current => (
        <Box width={props.width} height={1} paddingLeft={current().pad} flexShrink={0} minWidth={0}>
          <Text
            wrap="truncate-end"
            minWidth={0}
            onMouseDown={props.onUpdate || props.onDismiss ? handleClick : undefined}
          >
            <Text color={ui.color(current().kind === 'available' ? 'accent' : 'success')}>{current().prefix}</Text>
            <Show when={current().command}>
              <Text color={ui.color('command')} bold>
                {current().command}
              </Text>
            </Show>
            <Show when={current().tail}>
              <Text color={ui.color('dim')}>{current().tail}</Text>
            </Show>
            <Show when={current().dismiss}>
              <Text color={ui.color('dim')}>{current().dismiss}</Text>
            </Show>
          </Text>
        </Box>
      )}
    </Show>
  );
}

/** Chế độ phân tích của session độc lập với chế độ quyền và công tắc sandbox cấp OS. */
export function SessionModeBanner(props: {
  mode: 'chat' | 'plan' | 'review';
  width: number;
  isActive?: boolean;
  onClick?: () => void;
}) {
  const ui = useUiTheme();
  const tr = useTranslateText();
  const enabled = useInputEnabled(() => props.isActive !== false);
  return (
    <Show when={props.mode !== 'chat'}>
      <TextLine
        width={props.width}
        color={ui.color('planMode')}
        wrap="truncate-end"
        onMouseDown={
          props.onClick
            ? event => {
                if (!enabled() || !isPrimaryClick(event)) return;
                event.stopPropagation();
                props.onClick?.();
              }
            : undefined
        }
      >
        {tr(
          `${props.mode === 'review' ? 'Review' : 'Plan'} · read-only · /chat to implement`,
          `${props.mode === 'review' ? 'Đánh giá' : 'Lập kế hoạch'} · chỉ đọc · /chat để triển khai`,
        )}
      </TextLine>
    </Show>
  );
}
