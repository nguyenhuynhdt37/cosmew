import type {SolidRuntimeOptions} from './solid/runtime';

/** CLI startup seam: load native UI while the backend connects, before its first snapshot. */
export async function runPendingSolidTui(ready: Promise<SolidRuntimeOptions>): Promise<void> {
  await import('./solid/plugin');
  const runtime = await import('./solid/runtime');
  await runtime.runPendingSolidTui(ready);
}
