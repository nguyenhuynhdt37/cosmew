/** @jsxImportSource @opentui/solid */
import {createKeybindings, type Keystroke} from '../../../contexts/keymap';

function isPlainCtrl(stroke: Keystroke | undefined, key: string): boolean {
  return Boolean(stroke && stroke.ctrl && !stroke.alt && !stroke.shift && !stroke.super && stroke.key === key);
}

export function SessionRootShortcuts(props: {
  onNew: () => void;
  onRename: () => void;
  onFork: () => void;
  onDelete: () => void;
  hasHighlighted: () => boolean;
  disabled?: () => boolean;
}) {
  const canActOnHighlighted = () => !props.disabled?.() && props.hasHighlighted();
  createKeybindings(
    {
      Select: {
        'select:next': stroke => {
          if (isPlainCtrl(stroke, 'n')) {
            if (!props.disabled?.()) props.onNew();
            return true;
          }
          return false;
        },
      },
      Global: {
        'history:search': stroke => {
          if (isPlainCtrl(stroke, 'r') && canActOnHighlighted()) {
            props.onRename();
            return true;
          }
          return false;
        },
        'app:exit': stroke => {
          if (isPlainCtrl(stroke, 'd') && canActOnHighlighted()) {
            props.onDelete();
            return true;
          }
          return false;
        },
      },
    },
    {
      onKey: (_input, key, stroke) => {
        if (key.eventType === 'release' || !canActOnHighlighted()) return;
        if (isPlainCtrl(stroke, 'f')) {
          props.onFork();
          return true;
        }
        if (isPlainCtrl(stroke, 'r')) {
          props.onRename();
          return true;
        }
        if (isPlainCtrl(stroke, 'd')) {
          props.onDelete();
          return true;
        }
      },
    },
  );
  return null;
}
