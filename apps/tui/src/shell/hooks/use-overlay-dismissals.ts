import {createKeybindings} from '../../contexts/keymap';
import type {OverlayRouter} from '../../contexts/overlay';

/** Đóng overlay fallback nằm dưới ngữ cảnh Select/hộp thoại để wizard nhiều bước lùi lại trước. */
export function useOverlayDismissals(
  overlay: OverlayRouter,
  closeOverlay: () => void,
  isDetailed?: () => boolean,
): void {
  createKeybindings({
    Chat: {
      'chat:cancel': () => {
        if (!overlay.active || overlay.active.trapEscape || isDetailed?.()) return false;
        closeOverlay();
      },
    },
  });
}
