import type {UserAnswers} from '@cosmew/contracts';
import {
  choicesForProperty,
  MANUAL_CHOICE_PLACEHOLDER,
  MANUAL_TEXT_PLACEHOLDER,
  NONE_OPTION_LABEL,
  SKIP_OPTION_LABEL,
  USE_DEFAULT_LABEL,
} from './elicitation-questions';
import type {McpElicitationFormProperty, McpElicitationFormSchema} from './types';

type AnswerValue = string | number | boolean | string[];
type FieldParseResult = {ok: true; value: AnswerValue} | {ok: false; reason: string};

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isValidIsoDateTime(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match) return false;
  if (!isValidIsoDate(match[1]!)) return false;
  return Number.isFinite(Date.parse(value));
}

export function isValidElicitationFormat(value: string, format: 'date' | 'uri' | 'email' | 'date-time'): boolean {
  switch (format) {
    case 'email':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    case 'uri':
      try {
        new URL(value);
        return true;
      } catch {
        return false;
      }
    case 'date':
      return isValidIsoDate(value);
    case 'date-time':
      return isValidIsoDateTime(value);
  }
}

function resolveChoiceValue(
  chosen: string,
  allowedValues: ReadonlySet<string>,
  labelToValue: ReadonlyMap<string, string>,
): string | undefined {
  if (allowedValues.has(chosen)) return chosen;
  return labelToValue.get(chosen);
}

function parseBooleanAnswer(key: string, raw: string): FieldParseResult {
  const token = raw.trim().toLowerCase();
  if (token === 'yes' || token === 'true' || token === '1') return {ok: true, value: true};
  if (token === 'no' || token === 'false' || token === '0') return {ok: true, value: false};
  return {ok: false, reason: `Field "${key}" requires a boolean answer.`};
}

function parseNumericAnswer(
  key: string,
  prop: Extract<McpElicitationFormProperty, {type: 'number' | 'integer'}>,
  rawAnswer: string,
): FieldParseResult {
  const raw = rawAnswer.trim();
  if (!raw) return {ok: false, reason: `Field "${key}" requires a numeric answer.`};
  const num = Number(raw);
  if (!Number.isFinite(num)) return {ok: false, reason: `Field "${key}" must be a valid number.`};
  if (prop.type === 'integer' && !Number.isInteger(num)) {
    return {ok: false, reason: `Field "${key}" must be an integer.`};
  }
  if (prop.minimum !== undefined && num < prop.minimum) {
    return {ok: false, reason: `Field "${key}" is below minimum ${prop.minimum}.`};
  }
  if (prop.maximum !== undefined && num > prop.maximum) {
    return {ok: false, reason: `Field "${key}" exceeds maximum ${prop.maximum}.`};
  }
  return {ok: true, value: num};
}

function parseArrayAnswer(
  key: string,
  prop: Extract<McpElicitationFormProperty, {type: 'array'}>,
  rawAnswers: readonly string[],
): FieldParseResult {
  const choices = choicesForProperty(prop);
  const allowedValues = new Set(choices.map(c => c.value));
  const labelToValue = new Map(choices.map(c => [c.label, c.value]));
  let resolved: string[];
  if (rawAnswers.length === 1 && rawAnswers[0] === NONE_OPTION_LABEL && prop.minItems === 0) {
    resolved = [];
  } else {
    resolved = [];
    for (const item of rawAnswers) {
      if (item === MANUAL_CHOICE_PLACEHOLDER) {
        return {ok: false, reason: `Field "${key}" requires selecting a valid choice.`};
      }
      const mapped = resolveChoiceValue(item, allowedValues, labelToValue);
      if (mapped === undefined) {
        return {ok: false, reason: `Field "${key}" contains an unsupported choice "${item}".`};
      }
      resolved.push(mapped);
    }
    resolved = [...new Set(resolved)];
  }
  if (prop.minItems !== undefined && resolved.length < prop.minItems) {
    return {ok: false, reason: `Field "${key}" requires at least ${prop.minItems} items.`};
  }
  if (prop.maxItems !== undefined && resolved.length > prop.maxItems) {
    return {ok: false, reason: `Field "${key}" allows at most ${prop.maxItems} items.`};
  }
  return {ok: true, value: resolved};
}

function parseStringAnswer(
  key: string,
  prop: Extract<McpElicitationFormProperty, {type: 'string'}>,
  rawAnswer: string,
): FieldParseResult {
  if ('enum' in prop || 'oneOf' in prop) {
    const choices = choicesForProperty(prop);
    const allowedValues = new Set(choices.map(c => c.value));
    const labelToValue = new Map(choices.map(c => [c.label, c.value]));
    if (rawAnswer === MANUAL_CHOICE_PLACEHOLDER) {
      return {ok: false, reason: `Field "${key}" requires selecting a valid option.`};
    }
    const mapped = resolveChoiceValue(rawAnswer, allowedValues, labelToValue);
    if (mapped === undefined) {
      return {ok: false, reason: `Field "${key}" value "${rawAnswer}" is not in allowed options.`};
    }
    return {ok: true, value: mapped};
  }
  let text = rawAnswer;
  if (text === MANUAL_TEXT_PLACEHOLDER) {
    return {ok: false, reason: `Field "${key}" requires user-provided text.`};
  }
  if (text === USE_DEFAULT_LABEL && prop.default !== undefined) {
    text = prop.default;
  }
  if (prop.minLength !== undefined && text.length < prop.minLength) {
    return {ok: false, reason: `Field "${key}" is shorter than minLength ${prop.minLength}.`};
  }
  if (prop.maxLength !== undefined && text.length > prop.maxLength) {
    return {ok: false, reason: `Field "${key}" exceeds maxLength ${prop.maxLength}.`};
  }
  if (prop.format !== undefined && !isValidElicitationFormat(text, prop.format)) {
    return {ok: false, reason: `Field "${key}" does not match format "${prop.format}".`};
  }
  return {ok: true, value: text};
}

function parseFieldAnswer(
  key: string,
  prop: McpElicitationFormProperty,
  rawAnswers: readonly string[],
): FieldParseResult {
  switch (prop.type) {
    case 'boolean':
      return parseBooleanAnswer(key, rawAnswers[0]!);
    case 'number':
    case 'integer':
      return parseNumericAnswer(key, prop, rawAnswers[0]!);
    case 'array':
      return parseArrayAnswer(key, prop, rawAnswers);
    case 'string':
      return parseStringAnswer(key, prop, rawAnswers[0]!);
  }
}

/**
 * Kiểm tra `UserAnswers` thu thập được đối chiếu với `requestedSchema` và tạo payload `content`
 * có kiểu cho `ElicitResult`. Các trường tùy chọn bị bỏ qua sẽ không đưa vào để SDK
 * có thể áp dụng giá trị mặc định của schema khi bật `applyDefaults`.
 */
export function parseElicitationAnswers(
  requestedSchema: McpElicitationFormSchema,
  collectedAnswers: UserAnswers,
): {ok: true; content: Record<string, AnswerValue>} | {ok: false; reason: string} {
  const entries = Object.entries(requestedSchema.properties);
  if (entries.length === 0) {
    const ans = collectedAnswers.q_0?.answers;
    if (!ans?.length) return {ok: false, reason: 'Confirmation response is missing.'};
    return {ok: true, content: {}};
  }

  const requiredSet = new Set(requestedSchema.required ?? []);
  const content: Record<string, AnswerValue> = {};

  for (let index = 0; index < entries.length; index++) {
    const [key, prop] = entries[index]!;
    const rawAnswers = collectedAnswers[`q_${index}`]?.answers ?? [];
    const isRequired = requiredSet.has(key);

    if (rawAnswers.length === 0) {
      if (isRequired) return {ok: false, reason: `Missing required field "${key}".`};
      continue;
    }
    if (rawAnswers.includes(SKIP_OPTION_LABEL)) {
      if (isRequired || rawAnswers.length > 1) return {ok: false, reason: `Field "${key}" cannot be skipped.`};
      continue;
    }

    const parsed = parseFieldAnswer(key, prop, rawAnswers);
    if (!parsed.ok) return parsed;
    content[key] = parsed.value;
  }

  return {ok: true, content};
}
