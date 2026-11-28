/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, useContext, type Accessor} from 'solid-js';
import {useTerminalDimensions, type JSX} from '@opentui/solid';

export interface TerminalSize {
  columns: number;
  rows: number;
}
const TerminalSizeContext = createContext<Accessor<TerminalSize>>();
function createTerminalSize(): Accessor<TerminalSize> {
  const dimensions = useTerminalDimensions();
  return createMemo(() => ({columns: dimensions().width, rows: dimensions().height}));
}
/** Share one renderer resize subscription across transcript rows and dialogs. */
export function TerminalSizeProvider(props: {children: JSX.Element}) {
  const size = createTerminalSize();
  return <TerminalSizeContext.Provider value={size}>{props.children}</TerminalSizeContext.Provider>;
}
export function useTerminalSize(): Accessor<TerminalSize> {
  return useContext(TerminalSizeContext) ?? createTerminalSize();
}
