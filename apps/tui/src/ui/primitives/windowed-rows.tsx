/** @jsxImportSource @opentui/solid */
import {createContext, createEffect, createSignal, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {Renderable} from '@opentui/core';
import {Box} from './primitives';
export interface ScrollCoordinatesValue {
  topRow: Accessor<number>;
  viewRows: Accessor<number>;
  content: () => {y: number} | undefined;
  layoutRevision?: Accessor<number>;
  observe?(listener: (top: number, rows: number, composing: boolean) => void): () => void;
}
export const ScrollCoordinates = createContext<ScrollCoordinatesValue | null>(null);
export function rowWithin(element: {y: number}, root: {y: number}): number {
  return element.y - root.y;
}
/** Bảo toàn chiều cao logic trong khi chỉ mount các hàng đã ngắt sẵn gần viewport cuộn gốc. */
export function WindowedRows(props: {
  count: number;
  children?(start: number, end: number): JSX.Element;
  render?(start: Accessor<number>, end: Accessor<number>): JSX.Element;
}) {
  const scroll = useContext(ScrollCoordinates);
  const [top, setTop] = createSignal(0);
  const measure = (node: Renderable) => {
    const update = () => {
      const root = scroll?.content();
      if (root) setTop(rowWithin(node, root));
    };
    // Đo gốc cửa sổ sau khi kích thước/bố cục nội dung đổi, rồi suy ra
    // các hàng hiển thị từ cache đó và offset cuộn. Không bao giờ thăm dò toạ độ y
    // của hàng trong lượt vòng đời hay các cập nhật cuộn thông thường.
    node.onSizeChange = update;
    createEffect(() => {
      scroll?.layoutRevision?.();
      if (!node.isDestroyed) update();
    });
  };
  const first = () => (scroll ? Math.max(0, Math.min(props.count, scroll.topRow() - top() - 4)) : 0);
  const end = () =>
    scroll ? Math.max(first(), Math.min(props.count, scroll.topRow() + scroll.viewRows() - top() + 4)) : props.count;
  return (
    <Box ref={measure} height={props.count} flexDirection="column" minWidth={0} flexShrink={0}>
      {first() > 0 ? <Box height={first()} flexShrink={0} /> : null}
      {end() > first() ? (
        <Box height={end() - first()} flexDirection="column" flexShrink={0}>
          {props.render ? props.render(first, end) : props.children?.(first(), end())}
        </Box>
      ) : null}
      {end() < props.count ? <Box height={props.count - end()} flexShrink={0} /> : null}
    </Box>
  );
}
