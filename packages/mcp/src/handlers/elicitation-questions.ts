import type {UserQuestion} from '@cosmew/contracts';
import {stripControlChars, type McpElicitationFormProperty, type McpElicitationFormSchema} from './types';

export const SKIP_OPTION_LABEL = '(Skip / leave unset)';
export const NONE_OPTION_LABEL = '(None)';
export const MANUAL_TEXT_PLACEHOLDER = 'Type text via "Other"';
export const MANUAL_NUMBER_PLACEHOLDER = 'Type number via "Other"';
export const MANUAL_CHOICE_PLACEHOLDER = 'Type choice via "Other"';
export const USE_DEFAULT_LABEL = 'Use default';

function clipChars(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return value.slice(0, maxChars);
  let slice = value.slice(0, maxChars - 1);
  // Tránh để sót mã high surrogate lẻ trước dấu ba chấm.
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

export interface ChoiceMapping {
  value: string;
  label: string;
  description: string;
}

export function choicesForProperty(prop: McpElicitationFormProperty): ChoiceMapping[] {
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
 * Ánh xạ schema elicitation dạng biểu mẫu của MCP thành các nhóm phân trang tối đa 3 prompt
 * `UserQuestion` tương thích với `askUser` / `userQuestionSchema`.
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
      // Trường chuỗi thuần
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
