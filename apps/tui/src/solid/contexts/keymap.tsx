/** @jsxImportSource @opentui/solid */
import {createContext, createMemo, createSignal, onCleanup, useContext, type Accessor} from 'solid-js';
import {useKeyboard, type JSX} from '@opentui/solid';
import {
  KeyRouter,
  type ContextHandlers,
  type Registration,
  type KeyRouterOptions,
} from '../../core/hooks/keymap/router';
import {keymapStore} from '../../core/hooks/keymap/store';
import {keyLabels} from '../../core/hooks/keymap/keymap';
import type {KeyContext} from '../../core/hooks/keymap/defaults';
import type {Keystroke} from '../../core/hooks/keymap/keystroke';
import {fromOpenTuiKey, keyInput} from '../core/key';
import {useInputEnabled} from './input-scope';

export type {ContextHandlers, Keystroke};
const RouterContext = createContext<KeyRouter>();
function listen(router: KeyRouter, active: Accessor<boolean>): void {
  useKeyboard(event => {
    if (!active() || event.defaultPrevented || event.propagationStopped || event.eventType === 'release') return;
    if (router.dispatchStroke(fromOpenTuiKey(event), () => keyInput(event))) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
}
export function KeymapProvider(props: {
  children: JSX.Element;
  onCommand?: KeyRouterOptions['onCommand'];
  onNotice?: KeyRouterOptions['onNotice'];
}) {
  const router = new KeyRouter({
    keymap: () => keymapStore.get(),
    onCommand: name => (props.onCommand ? props.onCommand(name) : false),
    onNotice: message => props.onNotice?.(message),
  });
  listen(router, useInputEnabled());
  onCleanup(() => router.reset());
  return <RouterContext.Provider value={router}>{props.children}</RouterContext.Provider>;
}
export function useKeyRouter(): KeyRouter | undefined {
  return useContext(RouterContext);
}
export interface KeybindingOptions {
  isActive?: boolean | Accessor<boolean>;
  onKey?: Registration['onKey'];
  rawFirst?: boolean;
}
/** Register once; active/handler getters are read at dispatch, including immediately after a dialog opens. */
export function createKeybindings(
  handlers: ContextHandlers | Accessor<ContextHandlers>,
  options: KeybindingOptions = {},
): void {
  const shared = useKeyRouter();
  const router = shared ?? new KeyRouter({keymap: () => keymapStore.get()});
  const enabled = useInputEnabled(() =>
    typeof options.isActive === 'function' ? options.isActive() : options.isActive !== false,
  );
  const registration = router.register({
    get handlers() {
      return typeof handlers === 'function' ? handlers() : handlers;
    },
    get active() {
      return enabled();
    },
    get onKey() {
      return options.onKey;
    },
    get rawFirst() {
      return options.rawFirst;
    },
  });
  onCleanup(() => registration.dispose());
  if (!shared) {
    listen(router, enabled);
    onCleanup(() => router.reset());
  }
}
export const useKeybindings = createKeybindings;
export function useChordPending(): Accessor<string> {
  const router = useKeyRouter();
  const [pending, setPending] = createSignal(router?.pending ?? '');
  if (router) onCleanup(router.subscribe(() => setPending(router.pending)));
  return pending;
}
export function useBindingLabel(context: KeyContext, action: string): Accessor<string> {
  const [map, setMap] = createSignal(keymapStore.get());
  onCleanup(keymapStore.subscribe(() => setMap(keymapStore.get())));
  return createMemo(() => keyLabels(map(), context, action).join('/') || 'unbound');
}
export type KeyAction =
  'close' | 'submit' | 'newline' | 'previous' | 'next' | 'expand' | 'history' | 'permissions' | 'exit';
export type KeyHandlers = Partial<Record<KeyAction, () => void>>;
export function useKeymap(handlers: KeyHandlers, options: KeybindingOptions = {}): void {
  const select: Record<string, (stroke: Keystroke) => boolean | void> = {};
  const global: Record<string, () => void> = {};
  const chat: Record<string, () => void> = {};
  if (handlers.previous)
    select['select:previous'] = stroke => {
      if (stroke.key === 'j' || stroke.key === 'k') return false;
      handlers.previous?.();
    };
  if (handlers.next)
    select['select:next'] = stroke => {
      if (stroke.key === 'j' || stroke.key === 'k') return false;
      handlers.next?.();
    };
  if (handlers.submit) select['select:accept'] = () => handlers.submit?.();
  if (handlers.close) select['select:cancel'] = () => handlers.close?.();
  if (handlers.expand) global['app:toggleTranscript'] = () => handlers.expand?.();
  if (handlers.history) global['history:search'] = () => handlers.history?.();
  if (handlers.exit) global['app:interrupt'] = () => handlers.exit?.();
  if (handlers.permissions) chat['chat:cycleMode'] = () => handlers.permissions?.();
  if (handlers.newline) chat['chat:newline'] = () => handlers.newline?.();
  const map: ContextHandlers = {};
  if (Object.keys(select).length) map.Select = select;
  if (Object.keys(global).length) map.Global = global;
  if (Object.keys(chat).length) map.Chat = chat;
  createKeybindings(map, options);
}
