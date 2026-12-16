import {FutrynError} from '@cosmew/contracts';

/** Chẩn đoán an toàn dùng chung bởi cả hai adapter renderer. */
export function describeDialogError(error: unknown): string {
  return error instanceof FutrynError
    ? error.code === 'UNSUPPORTED'
      ? `${error.code}: ${error.message}`
      : `${error.code}: Action failed; review current state and retry.`
    : 'Action failed; review current state and retry.';
}
