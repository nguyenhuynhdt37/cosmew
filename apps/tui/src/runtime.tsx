import type {FutrynTuiOptions} from './types';

/** Solid/OpenTUI đảm nhiệm phiên tương tác và các bản xem trước không-TTY tất định. */
export async function runInteractiveTui(options: FutrynTuiOptions & {initialCommand?: string}): Promise<void> {
  // Hoạt động cho cả bên gọi SDK khởi chạy ngoài repository lẫn CLI.
  await import('./solid/plugin');
  const {runSolidTui} = await import('./platform/solid-runtime');
  return runSolidTui(options);
}
