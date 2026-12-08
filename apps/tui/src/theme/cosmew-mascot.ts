/**
 * Terminal brand mark matching the web SVG logo (`apps/web/public/logo.svg` & `CosmewLogo.tsx`):
 * a 9×4 cat silhouette with a `❯_` prompt cutout inside the face and subtle cursor-blink frames.
 */
export const COSMEW_MASCOT_FRAMES = [
  ['██▄   ▄██', '█████████', '██❯  ▂▂██', ' ▀█████▀ '],
  ['██▄   ▄██', '█████████', '██❯    ██', ' ▀█████▀ '],
  ['██▄   ▄██', '█████████', '██❯  ▁▁██', ' ▀█████▀ '],
] as const;

export const COSMEW_MASCOT_COMPACT = '▀❯▀';
export const COSMEW_MASCOT_FRAME_MS = 520;
export const COSMEW_MASCOT_COLOR = 'accent';
export const cosmewMascotWidth = (columns: number) => (columns < 32 ? 3 : 9);

export interface CosmewMascotOptions {
  frame?: number;
  width?: number;
  reducedMotion?: boolean;
}

export function renderCosmewMascot(options: CosmewMascotOptions = {}): string[] {
  const width = Math.max(1, Math.floor(options.width ?? 9));
  if (width < 9) return [COSMEW_MASCOT_COMPACT.slice(0, width)];
  const frame = options.reducedMotion ? 0 : Math.abs(Math.floor(options.frame ?? 0)) % COSMEW_MASCOT_FRAMES.length;
  return COSMEW_MASCOT_FRAMES[frame]!.map(row => row.slice(0, width));
}
