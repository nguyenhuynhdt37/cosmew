import type {SolidRuntimeOptions} from './solid/runtime';

/** Keep the terminal untouched until backend startup and launch selections succeed. */
export async function runPendingSolidTui(ready: Promise<SolidRuntimeOptions>): Promise<void> {
  const options = await ready;
  await import('./solid/plugin');
  const {runSolidTui} = await import('./solid/runtime');
  await runSolidTui(options);
}
