import type {MouseEvent} from '@opentui/core';
import {safeText} from '../../ui/primitives/text-layout';
/** Keep the final directory visible, using terminal cell width (including wide characters). */
export function welcomePath(path: string, width: number): string {
  const clean = safeText(path).replace(/\n/g, ' ');
  if (Bun.stringWidth(clean) <= width) return clean;
  let tail = clean.split('/').filter(Boolean).at(-1) ?? '';
  while (tail && Bun.stringWidth(`/…/${tail}`) > width) tail = Array.from(tail).slice(1).join('');
  return width >= 3 ? `/…/${tail}` : '…'.slice(0, width);
}

/** Dispatch left-click hero actions while preserving modified clicks for terminal selection. */
export function activateHeroAction(event: MouseEvent, value: string, callback?: (value: string) => void): void {
  if (!callback || event.button !== 0 || event.modifiers.shift || event.modifiers.alt || event.modifiers.ctrl) return;
  event.stopPropagation();
  callback(value);
}
