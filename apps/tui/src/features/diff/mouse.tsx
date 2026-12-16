/** @jsxImportSource @opentui/solid */
import type {Renderable} from '@opentui/core';
import {type Accessor, splitProps} from 'solid-js';
import {Box, type BoxProps} from '../../ui/primitives/primitives';
import {useInputEnabled} from '../../contexts/input-scope';

type DiffMouseEvent = {direction: number} | {kind: 'click'};
/** Kiểm tra trúng đích gốc giới hạn thao tác cuộn và nhấp chuột đúng vào mục tiêu đã đo. */
export function useMouseTarget(handler: (event: DiffMouseEvent) => void, active: Accessor<boolean>) {
  const enabled = useInputEnabled(active);
  return (node: Renderable) => {
    node.onMouseDown = event => {
      if (!enabled()) return;
      handler({kind: 'click'});
      event.stopPropagation();
    };
    node.onMouseScroll = event => {
      if (!enabled() || !event.scroll) return;
      if (event.scroll.direction !== 'up' && event.scroll.direction !== 'down') return;
      handler({direction: event.scroll.direction === 'up' ? -1 : 1});
      event.stopPropagation();
    };
  };
}
export function MouseRow(props: BoxProps & {isActive?: boolean; onHighlight?: () => void}) {
  const [local, rest] = splitProps(props, ['isActive', 'onHighlight']);
  const enabled = useInputEnabled(() => local.isActive !== false && !!local.onHighlight);
  return (
    <Box
      {...rest}
      flexShrink={0}
      onMouseDown={event => {
        if (!enabled()) return;
        local.onHighlight?.();
        event.stopPropagation();
      }}
    />
  );
}
