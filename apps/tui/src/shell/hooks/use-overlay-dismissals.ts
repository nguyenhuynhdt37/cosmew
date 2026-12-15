import {createKeybindings} from '../../contexts/keymap';
import type {OverlayRouter} from '../../contexts/overlay';

/** Fallback overlay dismissal below Select/dialog contexts so multi-step wizards step back first. */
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
