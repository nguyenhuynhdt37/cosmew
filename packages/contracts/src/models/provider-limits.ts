import {z} from 'zod';
import {modelIdSchema} from '../core/primitives';

const MAX_DECLARED_CONTEXT_LIMIT = 100_000_000;
const MAX_DECLARED_OUTPUT_LIMIT = 10_000_000;

/** Khai báo giới hạn ngữ cảnh/đầu ra từ cấu hình host cấp người dùng; vắng mặt nghĩa là dùng mặc định. Contract 1.118. */
const limitsDeclarationFields = {
  contextLimit: z.number().int().positive().max(MAX_DECLARED_CONTEXT_LIMIT).optional(),
  outputLimit: z.number().int().positive().max(MAX_DECLARED_OUTPUT_LIMIT).optional(),
};

const hasValidLimitsRange = (value: {contextLimit?: number; outputLimit?: number}) =>
  value.contextLimit === undefined || value.outputLimit === undefined || value.outputLimit < value.contextLimit;

export const modelLimitsDeclarationSchema = z
  .strictObject(limitsDeclarationFields)
  .refine(v => v.contextLimit !== undefined || v.outputLimit !== undefined, {
    message: 'model limits declaration must specify contextLimit or outputLimit',
  })
  .refine(hasValidLimitsRange, {
    message: 'outputLimit must be smaller than contextLimit',
  });
export type ModelLimitsDeclaration = z.infer<typeof modelLimitsDeclarationSchema>;

export const providerLimitsSchema = z
  .strictObject({
    ...limitsDeclarationFields,
    models: z
      .record(modelIdSchema, modelLimitsDeclarationSchema)
      .refine(models => Object.keys(models).length <= 500)
      .optional(),
  })
  .refine(
    v =>
      v.contextLimit !== undefined ||
      v.outputLimit !== undefined ||
      (v.models !== undefined && Object.keys(v.models).length > 0),
    {
      message: 'provider limits must specify contextLimit, outputLimit, or models',
    },
  )
  .refine(hasValidLimitsRange, {
    message: 'outputLimit must be smaller than contextLimit',
  });
export type ProviderLimits = z.infer<typeof providerLimitsSchema>;
