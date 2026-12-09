import type {UserAnswers, UserQuestion} from '@cosmew/contracts';

const SKIP_OPTION_LABEL = '(Skip / leave unset)';
const NONE_OPTION_LABEL = '(None)';
const MANUAL_TEXT_PLACEHOLDER = 'Type text via "Other"';
const MANUAL_NUMBER_PLACEHOLDER = 'Type number via "Other"';
const MANUAL_CHOICE_PLACEHOLDER = 'Type choice via "Other"';
const USE_DEFAULT_LABEL = 'Use default';

export type McpElicitationFormProperty =
  | {type: 'boolean'; title?: string; description?: string; default?: boolean}
  | {
      type: 'string';
      title?: string;
      description?: string;
      minLength?: number;
      maxLength?: number;
      format?: 'date' | 'uri' | 'email' | 'date-time';
      default?: string;
    }
  | {
      type: 'string';
      title?: string;
      description?: string;
      enum: string[];
      enumNames?: string[];
      default?: string;
    }
  | {
      type: 'string';
      title?: string;
      description?: string;
      oneOf: {const: string; title: string}[];
      default?: string;
    }
  | {
      type: 'number' | 'integer';
      title?: string;
      description?: string;
      minimum?: number;
      maximum?: number;
      default?: number;
    }
  | {
      type: 'array';
      title?: string;
      description?: string;
      minItems?: number;
      maxItems?: number;
      items: {type: 'string'; enum: string[]};
      default?: string[];
    }
  | {
      type: 'array';
      title?: string;
      description?: string;
      minItems?: number;
      maxItems?: number;
      items: {anyOf: {const: string; title: string}[]};
      default?: string[];
    };

export interface McpElicitationFormSchema {
  type: 'object';
  properties: Record<string, McpElicitationFormProperty>;
  required?: string[];
}

export function stripControlChars(value: string, allowNewlines = false): string {
  return allowNewlines
    ? value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    : value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

function clipChars(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return value.slice(0, maxChars);
  let slice = value.slice(0, maxChars - 1);
  // Avoid leaving an unmatched high surrogate before the ellipsis.
  if (slice.length > 0) {
    const last = slice.charCodeAt(slice.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) slice = slice.slice(0, -1);
  }
  return slice + '…';
}

function sanitizeLabel(value: string, fallback: string, maxChars = 80): string {
  const cleaned = stripControlChars(value, false).replace(/\s+/g, ' ').trim();
  if (!cleaned) return clipChars(fallback, maxChars);
  return clipChars(cleaned, maxChars);
}

interface ChoiceMapping {
  value: string;
  label: string;
  description: string;
}

function choicesForProperty(prop: McpElicitationFormProperty): ChoiceMapping[] {
  if (prop.type === 'string' && 'enum' in prop) {
    const usedLabels = new Set<string>();
    return prop.enum.map((val, idx) => {
      const rawTitle = prop.enumNames?.[idx];
      let label = sanitizeLabel(rawTitle ?? val, `Option ${idx + 1}`, 80);
      if (usedLabels.has(label) || label === SKIP_OPTION_LABEL) {
        label = sanitizeLabel(`${label} (${val})`, `Option ${idx + 1}`, 80);
      }
      usedLabels.add(label);
      const isDefault = prop.default === val;
      const descParts: string[] = [];
      if (rawTitle && rawTitle !== val) descParts.push(val);
      if (isDefault) descParts.push('(default)');
      return {value: val, label, description: clipChars(descParts.join(' '), 300)};
    });
  }
  if (prop.type === 'string' && 'oneOf' in prop) {
    const usedLabels = new Set<string>();
    return prop.oneOf.map((item, idx) => {
      let label = sanitizeLabel(item.title || item.const, `Option ${idx + 1}`, 80);
      if (usedLabels.has(label) || label === SKIP_OPTION_LABEL) {
        label = sanitizeLabel(`${label} (${item.const})`, `Option ${idx + 1}`, 80);
      }
      usedLabels.add(label);
      const isDefault = prop.default === item.const;
      const descParts: string[] = [];
      if (item.title && item.title !== item.const) descParts.push(item.const);
      if (isDefault) descParts.push('(default)');
      return {value: item.const, label, description: clipChars(descParts.join(' '), 300)};
    });
  }
  if (prop.type === 'array' && 'enum' in prop.items) {
    const defaults = new Set(prop.default ?? []);
    return prop.items.enum.map((val, idx) => ({
      value: val,
      label: sanitizeLabel(val, `Item ${idx + 1}`, 80),
      description: defaults.has(val) ? '(default)' : '',
    }));
  }
  if (prop.type === 'array' && 'anyOf' in prop.items) {
    const defaults = new Set(prop.default ?? []);
    const usedLabels = new Set<string>();
    return prop.items.anyOf.map((item, idx) => {
      let label = sanitizeLabel(item.title || item.const, `Item ${idx + 1}`, 80);
      if (usedLabels.has(label) || label === SKIP_OPTION_LABEL) {
        label = sanitizeLabel(`${label} (${item.const})`, `Item ${idx + 1}`, 80);
      }
      usedLabels.add(label);
      const descParts: string[] = [];
      if (item.title && item.title !== item.const) descParts.push(item.const);
      if (defaults.has(item.const)) descParts.push('(default)');
      return {value: item.const, label, description: clipChars(descParts.join(' '), 300)};
    });
  }
  return [];
}

function formatConstraints(prop: McpElicitationFormProperty, isRequired: boolean): string[] {
  const notes: string[] = [isRequired ? 'required' : 'optional'];
  if (prop.type === 'string') {
    if (!('enum' in prop) && !('oneOf' in prop)) {
      if (prop.format) notes.push(`format: ${prop.format}`);
      if (prop.minLength !== undefined) notes.push(`minLength: ${prop.minLength}`);
      if (prop.maxLength !== undefined) notes.push(`maxLength: ${prop.maxLength}`);
    }
    if (prop.default !== undefined) notes.push(`default: ${JSON.stringify(prop.default)}`);
  } else if (prop.type === 'number' || prop.type === 'integer') {
    notes.push(prop.type);
    if (prop.minimum !== undefined) notes.push(`min: ${prop.minimum}`);
    if (prop.maximum !== undefined) notes.push(`max: ${prop.maximum}`);
    if (prop.default !== undefined) notes.push(`default: ${prop.default}`);
  } else if (prop.type === 'boolean') {
    notes.push('boolean');
    if (prop.default !== undefined) notes.push(`default: ${prop.default}`);
  } else if (prop.type === 'array') {
    notes.push('multi-select');
    if (prop.minItems !== undefined) notes.push(`minItems: ${prop.minItems}`);
    if (prop.maxItems !== undefined) notes.push(`maxItems: ${prop.maxItems}`);
  }
  return notes;
}

/**
 * Maps an MCP form elicitation schema into paged groups of at most 3 `UserQuestion` prompts
 * compatible with `askUser` / `userQuestionSchema`.
 */
export function buildElicitationQuestionPages(
  message: string,
  requestedSchema: McpElicitationFormSchema,
  serverName?: string,
): UserQuestion[][] {
  const entries = Object.entries(requestedSchema.properties);
  const cleanMessage = stripControlChars(message, true).trim();
  const cleanServer = serverName ? stripControlChars(serverName, false).trim().slice(0, 64) : '';
  const sourceBadge = cleanServer ? `[MCP server "${cleanServer}"] ` : '';

  if (entries.length === 0) {
    return [
      [
        {
          id: 'q_0',
          header: 'Confirm',
          question: clipChars(`${sourceBadge}${cleanMessage || 'Confirm MCP server request.'}`, 500),
          options: [{label: 'Confirm', description: 'Accept and continue'}],
        },
      ],
    ];
  }

  const requiredSet = new Set(requestedSchema.required ?? []);
  const questions: UserQuestion[] = entries.map(([key, prop], index) => {
    const isRequired = requiredSet.has(key);
    const title = prop.title ? stripControlChars(prop.title, false).trim() : key;
    const header = sanitizeLabel(title, `Field ${index + 1}`, 24);
    const constraintText = formatConstraints(prop, isRequired).join(', ');
    const description = prop.description ? stripControlChars(prop.description, true).trim() : '';

    const prefix = index === 0 ? `${sourceBadge}${cleanMessage ? `${clipChars(cleanMessage, 220)}\n\n` : ''}` : '';
    const details = `${title} (${constraintText})${description ? `: ${description}` : ''}`;

    const options: {label: string; description: string}[] = [];
    let multiple = false;
    let extraAllowedNote = '';

    if (prop.type === 'boolean') {
      options.push(
        {label: 'Yes', description: prop.default === true ? 'true (default)' : 'true'},
        {label: 'No', description: prop.default === false ? 'false (default)' : 'false'},
      );
      if (!isRequired) options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
    } else if ((prop.type === 'string' && ('enum' in prop || 'oneOf' in prop)) || prop.type === 'array') {
      multiple = prop.type === 'array';
      const choices = choicesForProperty(prop);
      const maxSlots = isRequired ? 6 : 5;
      if (choices.length <= maxSlots) {
        for (const choice of choices) {
          options.push({label: choice.label, description: choice.description});
        }
      } else {
        const directSlots = maxSlots - 1;
        for (const choice of choices.slice(0, directSlots)) {
          options.push({label: choice.label, description: choice.description});
        }
        options.push({
          label: MANUAL_CHOICE_PLACEHOLDER,
          description: 'Select "Other" below to enter an allowed choice',
        });
        extraAllowedNote = ` Allowed: ${choices.map(c => c.value).join(', ')}`;
      }
      if (prop.type === 'array' && isRequired && prop.minItems === 0 && options.length < 6) {
        options.push({label: NONE_OPTION_LABEL, description: 'Select zero items'});
      }
      if (!isRequired) {
        options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
      }
    } else if (prop.type === 'number' || prop.type === 'integer') {
      if (prop.default !== undefined && Number.isFinite(prop.default)) {
        options.push({label: String(prop.default), description: 'Default value'});
      } else if (isRequired) {
        options.push({
          label: MANUAL_NUMBER_PLACEHOLDER,
          description: 'Select "Other" below to type a numeric value',
        });
      }
      if (!isRequired) {
        options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
      }
    } else if (prop.type === 'string') {
      // Plain string field
      if (prop.default !== undefined) {
        const displayDefault = stripControlChars(prop.default, false);
        const canUseDirectLabel =
          prop.default.length > 0 &&
          prop.default.length <= 80 &&
          displayDefault === prop.default &&
          prop.default === prop.default.trim() &&
          prop.default !== SKIP_OPTION_LABEL &&
          prop.default !== USE_DEFAULT_LABEL &&
          prop.default !== MANUAL_TEXT_PLACEHOLDER;
        const defaultLabel = canUseDirectLabel ? prop.default : USE_DEFAULT_LABEL;
        options.push({
          label: defaultLabel,
          description:
            defaultLabel === USE_DEFAULT_LABEL
              ? `Default: ${clipChars(JSON.stringify(displayDefault), 280)}`
              : 'Default value',
        });
      } else if (isRequired) {
        options.push({
          label: MANUAL_TEXT_PLACEHOLDER,
          description: 'Select "Other" below to enter your answer',
        });
      }
      if (!isRequired) {
        options.push({label: SKIP_OPTION_LABEL, description: 'Leave this optional field unset'});
      }
    }

    const questionText = clipChars(`${prefix}${details}${extraAllowedNote}`, 500);
    return {
      id: `q_${index}`,
      header,
      question: questionText,
      options: options.slice(0, 6),
      ...(multiple ? {multiple: true} : {}),
    };
  });

  const pages: UserQuestion[][] = [];
  for (let i = 0; i < questions.length; i += 3) {
    pages.push(questions.slice(i, i + 3));
  }
  return pages;
}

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
