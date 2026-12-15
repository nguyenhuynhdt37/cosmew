import {createEffect, createSignal, type Accessor} from 'solid-js';
import type {InspectorActionItem, MasterDetailFocusController} from './master-detail-types';

export function useMasterDetailFocus(options: {
  enabled: Accessor<boolean>;
  actions: Accessor<readonly InspectorActionItem[]>;
  isInputBusy?: Accessor<boolean>;
}): MasterDetailFocusController {
  const [detailFocused, setDetailFocusedSignal] = createSignal(false);
  const [actionCursor, setActionCursorSignal] = createSignal(0);

  const setDetailFocused = (focused: boolean) => {
    setDetailFocusedSignal(focused);
  };
  const setActionCursor = (index: number) => {
    const max = Math.max(0, options.actions().length - 1);
    setActionCursorSignal(Math.max(0, Math.min(max, index)));
  };
  const focusDetail = (initialCursor = 0) => {
    if (!options.enabled() || options.actions().length === 0 || options.isInputBusy?.()) return;
    setActionCursor(initialCursor);
    setDetailFocusedSignal(true);
  };
  const focusMaster = () => {
    setDetailFocusedSignal(false);
  };
  const invokeAction = (index: number) => {
    if (!options.enabled() || options.isInputBusy?.()) return;
    const item = options.actions()[index];
    if (!item || item.disabled) return;
    setActionCursor(index);
    setDetailFocusedSignal(true);
    item.onTrigger();
  };

  createEffect(() => {
    const count = options.actions().length;
    if (!options.enabled() || count === 0) {
      setDetailFocusedSignal(false);
      setActionCursorSignal(0);
      return;
    }
    setActionCursorSignal(current => Math.min(current, count - 1));
  });

  return {
    detailFocused,
    actionCursor,
    setDetailFocused,
    setActionCursor,
    focusDetail,
    focusMaster,
    invokeAction,
  };
}
