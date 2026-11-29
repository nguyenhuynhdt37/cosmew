import type {FutrynTuiOptions} from './types';

/** Solid/OpenTUI owns interactive sessions and deterministic non-TTY previews. */
export async function runInteractiveTui(options: FutrynTuiOptions & {initialCommand?: string}): Promise<void> {
  // Works for SDK callers launched outside the repository as well as the CLI.
  const {prepareSolidRuntime} = await import('./solid/plugin');
  await prepareSolidRuntime();
  const {runSolidTui} = await import('./solid/runtime');
  return runSolidTui(options);
}
