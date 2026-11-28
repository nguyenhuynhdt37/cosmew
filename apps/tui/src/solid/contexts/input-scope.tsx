/** @jsxImportSource @opentui/solid */
import {createContext, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';

const InputContext = createContext<Accessor<boolean>>(() => true);
export function InputScope(props: {active: boolean; children: JSX.Element}) {
  const parent = useContext(InputContext);
  return <InputContext.Provider value={() => parent() && props.active}>{props.children}</InputContext.Provider>;
}
export function useInputEnabled(isActive: boolean | Accessor<boolean> = true): Accessor<boolean> {
  const parent = useContext(InputContext);
  return () => parent() && (typeof isActive === 'function' ? isActive() : isActive);
}
