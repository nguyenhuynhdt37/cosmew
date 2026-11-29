import type {SolidRuntimeOptions} from './solid/runtime';

/** CLI startup seam: load native UI while the backend connects, before its first snapshot. */
export async function runPendingSolidTui(ready: Promise<SolidRuntimeOptions>): Promise<void> {
  const {prepareSolidRuntime} = await import('./solid/plugin');
  await prepareSolidRuntime();
  const runtime = await import('./solid/runtime');
  await runtime.runPendingSolidTui(ready);
}
