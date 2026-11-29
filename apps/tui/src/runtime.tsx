import type {FutrynTuiOptions} from './types';

/** Explicit Ink is the transition escape hatch; source previews may explicitly select Solid. */
export function selectInteractiveUi(env: Record<string, string | undefined>, interactive: boolean): 'solid' | 'ink' {
  return env.COSMEW_UI === 'ink' ? 'ink' : env.COSMEW_UI === 'solid' || interactive ? 'solid' : 'ink';
}

/** Solid/OpenTUI is the interactive default; Ink remains the transition escape hatch. */
export async function runInteractiveTui(options: FutrynTuiOptions & {initialCommand?: string}): Promise<void> {
  if (
    selectInteractiveUi(options.env ?? process.env, Boolean(process.stdin.isTTY && process.stdout.isTTY)) === 'solid'
  ) {
    // Runtime import also works for SDK callers launched outside the repository.
    await import('./solid/plugin');
    const {runSolidTui} = await import('./solid/runtime');
    return runSolidTui(options);
  }
  const {runInkTui} = await import('./ink/runtime');
  return runInkTui(options);
}
