/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, useContext, type Accessor} from 'solid-js';
import {useRenderer, useTerminalDimensions, type JSX} from '@opentui/solid';

export interface TerminalSize {
  columns: number;
  rows: number;
  /** Chiều cao terminal vật lý ngay cả khi OpenTUI render trong vùng cắt split-footer. */
  terminalRows: number;
}
const TerminalSizeContext = createContext<Accessor<TerminalSize>>();
function createTerminalSize(): Accessor<TerminalSize> {
  const dimensions = useTerminalDimensions();
  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }
  return createMemo(() => {
    const {width, height} = dimensions();
    const columns = renderer?.terminalWidth && renderer.terminalWidth > 0 ? renderer.terminalWidth : width;
    const terminalRows = renderer?.terminalHeight && renderer.terminalHeight > 0 ? renderer.terminalHeight : height;
    return {columns, rows: height, terminalRows};
  });
}
/** Dùng chung một đăng ký resize của renderer cho các hàng bản ghi và hộp thoại. */
export function TerminalSizeProvider(props: {children: JSX.Element}) {
  const size = createTerminalSize();
  return <TerminalSizeContext.Provider value={size}>{props.children}</TerminalSizeContext.Provider>;
}
export function useTerminalSize(): Accessor<TerminalSize> {
  return useContext(TerminalSizeContext) ?? createTerminalSize();
}
