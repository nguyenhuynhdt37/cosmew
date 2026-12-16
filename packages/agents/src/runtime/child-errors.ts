import {FutrynError} from '@cosmew/contracts';

const UNEXPECTED_SUBAGENT_ERROR = 'The subagent encountered an unexpected error.';

export interface ClassifiedChildError {
  cancelled: boolean;
  status: 'cancelled' | 'failed';
  errorCode: string;
  safeMessage: string;
}

/** Phân loại lỗi ném ra từ lượt chạy con thành trạng thái cuối, mã lỗi và thông điệp an toàn chưa redact. */
export function classifyChildError(error: unknown, aborted: boolean): ClassifiedChildError {
  const cancelled = aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
  const status = cancelled ? 'cancelled' : 'failed';
  const errorCode = cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'EXECUTION_FAILED';
  const safeMessage = error instanceof FutrynError ? error.message : UNEXPECTED_SUBAGENT_ERROR;
  return {cancelled, status, errorCode, safeMessage};
}
