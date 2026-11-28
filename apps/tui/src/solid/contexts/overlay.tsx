/** @jsxImportSource @opentui/solid */
import {createContext, createSignal, onCleanup, useContext} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useKeyRouter} from './keymap';

/** Factories mount beneath the overlay view's owner, so closing disposes their subscriptions. */
export type OverlayContent = JSX.Element | (() => JSX.Element);
export interface OverlayEntry {
  id: string;
  content: OverlayContent;
  fullScreen?: boolean;
}
export interface OverlayRouter {
  readonly active: OverlayEntry | null;
  selections: Map<string, string>;
  tasks: Map<AbortController, Promise<unknown>>;
  open(id: string, content: OverlayContent): void;
  push(id: string, content: OverlayContent): void;
  replace(id: string, content: OverlayContent): void;
  close(): void;
  setFullScreen(id: string, enabled: boolean): void;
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
    open(id, content) {
      stack.length = 0;
      change({id, content});
    },
    push(id, content) {
      const current = active();
      if (current) stack.push(current);
      change({id, content});
    },
    replace(id, content) {
      change({id, content});
    },
    close() {
      change(stack.pop() ?? null);
    },
    setFullScreen(id, enabled) {
      const current = active();
      if (current?.id === id && !!current.fullScreen !== enabled) setActive({...current, fullScreen: enabled});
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
