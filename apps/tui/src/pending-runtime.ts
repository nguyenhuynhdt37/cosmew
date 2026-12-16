import {readOptimizationFlags} from '@cosmew/contracts';
import type {SolidRuntimeOptions} from './platform/solid-runtime';

/** Giữ nguyên terminal chưa đụng chạm cho đến khi khởi động backend và chọn cấu hình khởi chạy thành công. */
export async function runPendingSolidTui(ready: Promise<SolidRuntimeOptions>): Promise<void> {
  if (!readOptimizationFlags().runtime) await ready;
  const load = import('./solid/plugin').then(() => import('./platform/solid-runtime'));
  const [options, {runSolidTui}] = await Promise.all([ready, load]);
  await runSolidTui(options);
}
