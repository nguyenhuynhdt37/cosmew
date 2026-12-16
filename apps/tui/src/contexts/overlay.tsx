/** @jsxImportSource @opentui/solid */
import {createContext, createSignal, onCleanup, useContext} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useKeyRouter} from './keymap';

/** Các factory được mount bên dưới owner của view overlay, nên khi đóng sẽ hủy mọi đăng ký của chúng. */
export type OverlayContent = JSX.Element | (() => JSX.Element);
export interface OverlayOpenOptions {
  fullScreen?: boolean;
  trapEscape?: boolean;
}
export interface OverlayEntry {
  id: string;
  content: OverlayContent;
  fullScreen?: boolean;
  trapEscape?: boolean;
}
export interface OverlayRouter {
  readonly active: OverlayEntry | null;
  selections: Map<string, string>;
  tasks: Map<AbortController, Promise<unknown>>;
  open(id: string, content: OverlayContent, options?: OverlayOpenOptions): void;
  push(id: string, content: OverlayContent, options?: OverlayOpenOptions): void;
  replace(id: string, content: OverlayContent, options?: OverlayOpenOptions): void;
  close(): void;
  setFullScreen(id: string, enabled: boolean): void;
  setTrapEscape(id: string, enabled: boolean): void;
}
function createEntry(id: string, content: OverlayContent, options?: OverlayOpenOptions): OverlayEntry {
  if (!options) return {id, content};
  return {
    id,
    content,
    ...(options.fullScreen !== undefined ? {fullScreen: options.fullScreen} : {}),
    ...(options.trapEscape !== undefined ? {trapEscape: options.trapEscape} : {}),
  };
}
export function createOverlayRouter(onChange?: () => void): OverlayRouter {
  const [active, setActive] = createSignal<OverlayEntry | null>(null);
  const stack: OverlayEntry[] = [];
  const tasks = new Map<AbortController, Promise<unknown>>();
  const selections = new Map<string, string>();
  function change(next: OverlayEntry | null) {
    onChange?.();
    setActive(next);
  }
  onCleanup(() => {
    for (const controller of tasks.keys()) controller.abort();
    tasks.clear();
    stack.length = 0;
    selections.clear();
  });
  return {
    get active() {
      return active();
    },
    tasks,
    selections,
    open(id, content, options) {
      stack.length = 0;
      change(createEntry(id, content, options));
    },
    push(id, content, options) {
      const current = active();
      if (current) stack.push(current);
      change(createEntry(id, content, options));
    },
    replace(id, content, options) {
      change(createEntry(id, content, options));
    },
    close() {
      change(stack.pop() ?? null);
    },
    setFullScreen(id, enabled) {
      const current = active();
      if (current?.id === id && !!current.fullScreen !== enabled) setActive({...current, fullScreen: enabled});
    },
    setTrapEscape(id, enabled) {
      const current = active();
      if (current?.id === id && !!current.trapEscape !== enabled) setActive({...current, trapEscape: enabled});
    },
  };
}
const OverlayContext = createContext<OverlayRouter>();
export function OverlayProvider(props: {children: JSX.Element}) {
  const keys = useKeyRouter();
  const router = createOverlayRouter(() => keys?.reset());
  return <OverlayContext.Provider value={router}>{props.children}</OverlayContext.Provider>;
}
export function useOverlay(): OverlayRouter {
  const router = useContext(OverlayContext);
  if (!router) throw new Error('useOverlay requires OverlayProvider');
  return router;
}
