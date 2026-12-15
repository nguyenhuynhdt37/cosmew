import type {UserAnswers} from '@cosmew/contracts';
import {
  choicesForProperty,
  MANUAL_CHOICE_PLACEHOLDER,
  MANUAL_TEXT_PLACEHOLDER,
  NONE_OPTION_LABEL,
  SKIP_OPTION_LABEL,
  USE_DEFAULT_LABEL,
} from './elicitation-questions';
import type {McpElicitationFormSchema} from './types';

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

/**
 * Validates collected `UserAnswers` against `requestedSchema` and produces the typed
 * `content` payload for `ElicitResult`. Optional skipped fields are omitted so the SDK
 * can apply schema defaults when `applyDefaults` is enabled.
 */
export function parseElicitationAnswers(
  requestedSchema: McpElicitationFormSchema,
  collectedAnswers: UserAnswers,
): {ok: true; content: Record<string, string | number | boolean | string[]>} | {ok: false; reason: string} {
  const entries = Object.entries(requestedSchema.properties);
  if (entries.length === 0) {
    const ans = collectedAnswers.q_0?.answers;
    if (!ans?.length) return {ok: false, reason: 'Confirmation response is missing.'};
    return {ok: true, content: {}};
  }

  const requiredSet = new Set(requestedSchema.required ?? []);
  const content: Record<string, string | number | boolean | string[]> = {};

  for (let index = 0; index < entries.length; index++) {
    const [key, prop] = entries[index]!;
    const qId = `q_${index}`;
    const rawAnswers = collectedAnswers[qId]?.answers ?? [];
    const isRequired = requiredSet.has(key);

    if (rawAnswers.length === 0) {
      if (isRequired) return {ok: false, reason: `Missing required field "${key}".`};
      continue;
    }
    if (rawAnswers.includes(SKIP_OPTION_LABEL)) {
      if (isRequired || rawAnswers.length > 1) {
        return {ok: false, reason: `Field "${key}" cannot be skipped.`};
      }
      continue;
    }

    if (prop.type === 'boolean') {
      const token = rawAnswers[0]!.trim().toLowerCase();
      if (token === 'yes' || token === 'true' || token === '1') {
        content[key] = true;
      } else if (token === 'no' || token === 'false' || token === '0') {
        content[key] = false;
      } else {
        return {ok: false, reason: `Field "${key}" requires a boolean answer.`};
      }
      continue;
    }

    if (prop.type === 'number' || prop.type === 'integer') {
      const raw = rawAnswers[0]!.trim();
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
      content[key] = num;
      continue;
    }

    if (prop.type === 'array') {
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
          if (allowedValues.has(item)) {
            resolved.push(item);
          } else if (labelToValue.has(item)) {
            resolved.push(labelToValue.get(item)!);
          } else {
            return {ok: false, reason: `Field "${key}" contains an unsupported choice "${item}".`};
          }
        }
        resolved = [...new Set(resolved)];
      }
      if (prop.minItems !== undefined && resolved.length < prop.minItems) {
        return {ok: false, reason: `Field "${key}" requires at least ${prop.minItems} items.`};
      }
      if (prop.maxItems !== undefined && resolved.length > prop.maxItems) {
        return {ok: false, reason: `Field "${key}" allows at most ${prop.maxItems} items.`};
      }
      content[key] = resolved;
      continue;
    }

    if (prop.type === 'string' && ('enum' in prop || 'oneOf' in prop)) {
      const choices = choicesForProperty(prop);
      const allowedValues = new Set(choices.map(c => c.value));
      const labelToValue = new Map(choices.map(c => [c.label, c.value]));
      const chosen = rawAnswers[0]!;
      if (chosen === MANUAL_CHOICE_PLACEHOLDER) {
        return {ok: false, reason: `Field "${key}" requires selecting a valid option.`};
      }
      if (allowedValues.has(chosen)) {
        content[key] = chosen;
      } else if (labelToValue.has(chosen)) {
        content[key] = labelToValue.get(chosen)!;
      } else {
        return {ok: false, reason: `Field "${key}" value "${chosen}" is not in allowed options.`};
      }
      continue;
    }

    if (prop.type === 'string') {
      let text = rawAnswers[0]!;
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
      content[key] = text;
    }
  }

  return {ok: true, content};
}
