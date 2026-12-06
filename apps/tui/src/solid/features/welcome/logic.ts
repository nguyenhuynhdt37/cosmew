import {safeText} from '../../../core/ui/text-layout';
/** Keep the final directory visible, using terminal cell width (including wide characters). */
export function welcomePath(path: string, width: number): string {
  const clean = safeText(path).replace(/\n/g, ' ');
  if (Bun.stringWidth(clean) <= width) return clean;
  let tail = clean.split('/').filter(Boolean).at(-1) ?? '';
  while (tail && Bun.stringWidth(`/…/${tail}`) > width) tail = Array.from(tail).slice(1).join('');
  return width >= 3 ? `/…/${tail}` : '…'.slice(0, width);
}
