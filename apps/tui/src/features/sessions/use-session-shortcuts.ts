import {createEffect} from 'solid-js';
import {createKeybindings, type Keystroke} from '../../contexts/keymap';

function isPlainCtrl(stroke: Keystroke | undefined, key: string): boolean {
  return Boolean(stroke && stroke.ctrl && !stroke.alt && !stroke.shift && !stroke.super && stroke.key === key);
}

export interface SessionShortcutsOptions {
  isActive?: () => boolean;
  onNew: () => void;
  onRename: () => void;
  onFork: () => void;
  onDelete: () => void;
  hasHighlighted: () => boolean;
  disabled?: () => boolean;
}

/**
 * Đăng ký phím tắt Ctrl+N/R/F/D cho danh sách session gốc.
 * Hoãn trong effect theo dõi `isActive` để việc đăng ký chạy SAU các binding của ListPicker con
 * (KeyRouter điều phối kiểu LIFO, giúp Ctrl+N chặn trước select:next mà vẫn cho phím mũi tên đi qua).
 */
export function useSessionShortcuts(options: SessionShortcutsOptions): void {
  const canActOnHighlighted = () => !options.disabled?.() && options.hasHighlighted();
  createEffect(() => {
    if (options.isActive && !options.isActive()) return;
    createKeybindings(
      {
        Select: {
          'select:next': stroke => {
            if (isPlainCtrl(stroke, 'n')) {
              if (!options.disabled?.()) {
                options.onNew();
              }
              return true;
            }
            return false;
          },
        },
        Global: {
          'history:search': stroke => {
            if (isPlainCtrl(stroke, 'r') && canActOnHighlighted()) {
              options.onRename();
              return true;
            }
            return false;
          },
          'app:exit': stroke => {
            if (isPlainCtrl(stroke, 'd') && canActOnHighlighted()) {
              options.onDelete();
              return true;
            }
            return false;
          },
        },
      },
      {
        isActive: options.isActive,
        onKey: (_input, key, stroke) => {
          if (key.eventType === 'release' || !canActOnHighlighted()) return;
          if (isPlainCtrl(stroke, 'f')) {
            options.onFork();
            return true;
          }
          if (isPlainCtrl(stroke, 'r')) {
            options.onRename();
            return true;
          }
          if (isPlainCtrl(stroke, 'd')) {
            options.onDelete();
            return true;
          }
        },
      },
    );
  });
}
