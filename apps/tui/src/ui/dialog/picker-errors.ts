import {FutrynError} from '@cosmew/contracts';

/** Safe diagnostics shared by both renderer adapters. */
export function describeDialogError(error: unknown): string {
  return error instanceof FutrynError
    ? error.code === 'UNSUPPORTED'
      ? `${error.code}: ${error.message}`
      : `${error.code}: Action failed; review current state and retry.`
    : 'Action failed; review current state and retry.';
}
