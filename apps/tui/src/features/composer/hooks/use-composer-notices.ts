import {createEffect, createSignal, onCleanup} from 'solid-js';

export function useComposerNotices(options: {onNotice?: (message: string) => void; isMounted: () => boolean}) {
  const [shortcuts, setShortcuts] = createSignal(false);
  let shortcutsRef = false;
  const openShortcuts = () => {
    shortcutsRef = true;
    setShortcuts(true);
  };
  const dismissShortcuts = () => {
    if (!shortcutsRef) return false;
    shortcutsRef = false;
    setShortcuts(false);
    return true;
  };

  /** Thông báo tạm thời ngay phía trên đường kẻ trên của ô nhập (vị trí của dòng mức effort). */
  const [slotNotice, setSlotNotice] = createSignal('');
  let slotTimer: ReturnType<typeof setTimeout> | undefined;
  let noticeTtl = 2500;
  const [notice, setNotice] = createSignal('');
  const [exitKey, setExitKey] = createSignal<'Ctrl+C' | 'Ctrl+D'>();

  createEffect(() => {
    const current = notice();
    if (!current) return;
    const timer = setTimeout(() => {
      setNotice('');
      setExitKey(undefined);
    }, noticeTtl);
    onCleanup(() => clearTimeout(timer));
  });

  onCleanup(() => {
    clearTimeout(slotTimer);
  });

  /** Thông báo ngắn ở chân trang tự biến mất sau `ms` (mặc định bằng thời lượng thông báo thông thường). */
  const flashSlot = (message: string, ms = 2500) => {
    clearTimeout(slotTimer);
    setSlotNotice(message);
    slotTimer = setTimeout(() => setSlotNotice(''), ms);
  };

  const flash = (message: string, ms = 2500) => {
    noticeTtl = ms;
    if (options.isMounted()) {
      setExitKey(undefined);
      setNotice(message);
    }
  };

  const report = (message: string) => {
    flash(message);
    options.onNotice?.(message);
  };

  return {
    shortcuts,
    hasShortcutsRef: () => shortcutsRef,
    openShortcuts,
    dismissShortcuts,
    slotNotice,
    notice,
    setNotice,
    exitKey,
    setExitKey,
    flashSlot,
    flash,
    report,
  };
}
