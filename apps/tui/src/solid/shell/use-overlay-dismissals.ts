import type {KeyContext} from '../../core/hooks/keymap/defaults';
import type {ActionHandler, ContextHandlers} from '../../core/hooks/keymap/router';
import {createKeybindings} from '../contexts/keymap';
import type {OverlayRouter} from '../contexts/overlay';

interface OverlayDismissalSpec {
  context: KeyContext;
  action: string;
  allowAgents?: boolean;
}

const OVERLAY_DISMISSALS: readonly OverlayDismissalSpec[] = [
  {context: 'Select', action: 'select:cancel', allowAgents: true},
  // Fullscreen conversations and the agents menu own Select cancel; higher-ranked
  // dialog contexts must yield so Esc returns to the child menu before closing.
  {context: 'Confirmation', action: 'confirm:no'},
  {context: 'Settings', action: 'settings:close'},
  {context: 'Help', action: 'help:dismiss'},
  {context: 'EffortSlider', action: 'effort:cancel'},
  {context: 'MessageSelector', action: 'rewind:cancel'},
  {context: 'DiffDialog', action: 'diff:back'},
];

export function useOverlayDismissals(overlay: OverlayRouter, closeOverlay: () => void): void {
  const bindings: Partial<Record<KeyContext, Record<string, ActionHandler>>> = {};
  for (const spec of OVERLAY_DISMISSALS) {
    bindings[spec.context] = {
      [spec.action]: () => {
        if (!overlay.active || overlay.active.fullScreen || (!spec.allowAgents && overlay.active.id === 'agents'))
          return false;
        closeOverlay();
      },
    };
  }
  createKeybindings(bindings as ContextHandlers);
}
