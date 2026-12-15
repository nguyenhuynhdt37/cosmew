import {createContext, useContext, type Accessor} from 'solid-js';

export const DialogRows = createContext<Accessor<number | undefined>>(() => undefined);
export const useDialogRows = () => useContext(DialogRows);

export const DialogFullScreen = createContext<Accessor<boolean>>(() => false);
export const useDialogFullScreen = () => useContext(DialogFullScreen);

export const BodyRows = createContext<Accessor<number>>(() => 1);
export const useDialogBodyRows = () => useContext(BodyRows);
