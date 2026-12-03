import {readOptimizationFlags} from '@cosmew/contracts';
import type {SolidRuntimeOptions} from './solid/runtime';

/** Keep the terminal untouched until backend startup and launch selections succeed. */
export async function runPendingSolidTui(ready: Promise<SolidRuntimeOptions>): Promise<void> {
  if (!readOptimizationFlags().runtime) await ready;
  const load = import('./solid/plugin').then(() => import('./solid/runtime'));
  const [options, {runSolidTui}] = await Promise.all([ready, load]);
  await runSolidTui(options);
}
