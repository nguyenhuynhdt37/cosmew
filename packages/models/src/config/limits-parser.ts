import {providerLimitsSchema, type ProviderLimits} from '@cosmew/contracts';
import {fail, isRecord} from './types';

const ALLOWED_MODEL_LIMITS_FIELDS = new Set(['context_limit', 'output_limit', 'contextLimit', 'outputLimit']);
const ALLOWED_LIMITS_FIELDS = new Set([...ALLOWED_MODEL_LIMITS_FIELDS, 'models']);

type RawLimitsFields = {
  contextLimit?: unknown;
  outputLimit?: unknown;
};

/** Chuẩn hóa khóa snake_case/camelCase của một bảng giới hạn; cấm khóa lạ và cấm viết trộn hai quy ước. */
function extractLimitsFields(
  record: Record<string, unknown>,
  prefix: string,
  allowedKeys: ReadonlySet<string>,
): RawLimitsFields {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) fail(`${prefix}.${key} is not supported`);
  }
  const hasSnake = record.context_limit !== undefined || record.output_limit !== undefined;
  const hasCamel = record.contextLimit !== undefined || record.outputLimit !== undefined;
  if (hasSnake && hasCamel) {
    fail(`${prefix} cannot mix snake_case (context_limit/output_limit) and camelCase (contextLimit/outputLimit) keys`);
  }
  const contextLimit = hasSnake ? record.context_limit : record.contextLimit;
  const outputLimit = hasSnake ? record.output_limit : record.outputLimit;
  return {
    ...(contextLimit !== undefined ? {contextLimit} : {}),
    ...(outputLimit !== undefined ? {outputLimit} : {}),
  };
}

/**
 * Phân tích khai báo giới hạn ngữ cảnh/đầu ra từ bảng `[model_providers.<id>]` (cú pháp gọn
 * `context_limit`/`output_limit` hoặc bảng chuẩn `[model_providers.<id>.limits]` và `.models.<id>`).
 */
export function parseProviderLimits(raw: Record<string, unknown>): ProviderLimits | undefined {
  const hasRootContext = raw.context_limit !== undefined;
  const hasRootOutput = raw.output_limit !== undefined;
  const hasTable = raw.limits !== undefined;
  if (!hasRootContext && !hasRootOutput && !hasTable) return undefined;

  let tableFields: RawLimitsFields = {};
  let models: Record<string, RawLimitsFields> | undefined;

  if (hasTable) {
    if (!isRecord(raw.limits)) return fail('limits must be a table');
    tableFields = extractLimitsFields(raw.limits, 'limits', ALLOWED_LIMITS_FIELDS);
    if (raw.limits.models !== undefined) {
      if (!isRecord(raw.limits.models)) return fail('limits.models must be a table');
      const entries: [string, RawLimitsFields][] = [];
      for (const [modelId, entry] of Object.entries(raw.limits.models)) {
        if (!isRecord(entry)) return fail(`limits.models.${modelId} must be a table`);
        entries.push([modelId, extractLimitsFields(entry, `limits.models.${modelId}`, ALLOWED_MODEL_LIMITS_FIELDS)]);
      }
      if (entries.length > 0) models = Object.fromEntries(entries);
    }
  }

  if (hasRootContext && tableFields.contextLimit !== undefined) {
    return fail('specify context_limit either at top level or in [limits], not both');
  }
  if (hasRootOutput && tableFields.outputLimit !== undefined) {
    return fail('specify output_limit either at top level or in [limits], not both');
  }

  const contextLimit = hasRootContext ? raw.context_limit : tableFields.contextLimit;
  const outputLimit = hasRootOutput ? raw.output_limit : tableFields.outputLimit;
  const candidate = {
    ...(contextLimit !== undefined ? {contextLimit} : {}),
    ...(outputLimit !== undefined ? {outputLimit} : {}),
    ...(models ? {models} : {}),
  };

  const parsed = providerLimitsSchema.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const detail = issue
      ? issue.path.length > 0
        ? `${issue.path.join('.')}: ${issue.message}`
        : issue.message
      : 'invalid limits declaration';
    return fail(`limits: ${detail}`);
  }
  return parsed.data;
}
