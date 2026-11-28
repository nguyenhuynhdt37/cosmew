/** @jsxImportSource @opentui/solid */
import {createContext, useContext, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {Box} from './primitives';
const DialogRows = createContext<Accessor<number | undefined>>(() => undefined);
export const useDialogRows = () => useContext(DialogRows);
export function LiveDialog(props: {rows?: number; children: JSX.Element}) {
  return (
    <DialogRows.Provider value={() => props.rows}>
      <Box flexDirection="column" maxHeight={props.rows} minHeight={0} flexShrink={0}>
        {props.children}
      </Box>
    </DialogRows.Provider>
  );
}
