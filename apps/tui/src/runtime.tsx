import {runInkTui} from './ink/runtime';
import type {FutrynTuiOptions} from './types';

/** Transitional UI selector (ADR 0129); React/Ink remains the default. */
export async function runInteractiveTui(options: FutrynTuiOptions & {initialCommand?: string}): Promise<void> {
  if ((options.env ?? process.env).COSMEW_UI === 'solid') {
    // Runtime import also works for SDK callers launched outside the repository.
    await import('./solid/plugin');
    const {runSolidTui} = await import('./solid/runtime');
    return runSolidTui(options);
  }
  return runInkTui(options);
}
