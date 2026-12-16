import {jsonSchema} from 'ai';
import {OpenAICompatibleChatLanguageModel, VERSION} from '@ai-sdk/openai-compatible';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): boolean {
  return value == null || typeof value === 'string';
}

function isChatDelta(value: unknown): boolean {
  if (
    !object(value) ||
    'error' in value ||
    value.usage != null ||
    !optionalString(value.id) ||
    !optionalString(value.model) ||
    (value.created != null && (typeof value.created !== 'number' || !Number.isFinite(value.created))) ||
    !Array.isArray(value.choices) ||
    value.choices.length !== 1
  )
    return false;
  const choice: unknown = value.choices[0];
  if (!object(choice) || choice.finish_reason != null || !object(choice.delta)) return false;
  const {delta} = choice;
  return (
    (delta.role == null || delta.role === 'assistant' || delta.role === '') &&
    delta.tool_calls == null &&
    delta.refusal == null &&
    optionalString(delta.content) &&
    optionalString(delta.reasoning_content) &&
    optionalString(delta.reasoning) &&
    (typeof delta.content === 'string' ||
      typeof delta.reasoning_content === 'string' ||
      typeof delta.reasoning === 'string')
  );
}

/**
 * Chat adapter đã ghim phiên bản truyền schema của thể hiện sang bộ phân tích SSE.
 * Giữ nguyên bộ giải mã JSON/SSE, trình theo dõi tool và schema đầy đủ của SDK cho mọi
 * frame khác. Nếu phiên bản SDK hoặc slot thay đổi, dùng bộ kiểm tra gốc của nó.
 */
export function enableChatDeltaValidation<T>(model: T): T {
  if (VERSION !== '3.0.92' || !(model instanceof OpenAICompatibleChatLanguageModel)) return model;
  const slot = Object.getOwnPropertyDescriptor(model, 'chunkSchema');
  if (!slot?.writable || typeof slot.value?.safeParseAsync !== 'function') return model;
  const schema = slot.value as {
    safeParseAsync(value: unknown): Promise<{data: unknown; success: true} | {error: Error; success: false}>;
  };
  Reflect.set(
    model,
    'chunkSchema',
    jsonSchema<unknown>(
      {},
      {
        validate(value) {
          if (isChatDelta(value)) return {success: true, value};
          return schema
            .safeParseAsync(value)
            .then(result =>
              result.success ? {success: true, value: result.data} : {success: false, error: result.error},
            );
        },
      },
    ),
  );
  return model;
}
