import {ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';
import {isValidElicitationFormat} from './elicitation-answers';
import {validateElicitationUrl} from './elicitation-url';
import {
  isPlainRecord,
  MAX_ELICITATION_PROPERTIES,
  stripControlChars,
  type McpElicitationFormProperty,
  type McpElicitationRequest,
} from './types';

interface PropertyBase {
  title?: string;
  description?: string;
}

function invalidParams(message: string): never {
  throw new McpError(ErrorCode.InvalidParams, message);
}

function parseNonNegativeInt(value: unknown, errorMessage: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) invalidParams(errorMessage);
  return value;
}

function parseConstTitleOptions(
  rawOptions: readonly unknown[],
  fieldLabel: string,
  kind: 'oneOf' | 'anyOf',
  redact: (text: string) => string,
): {const: string; title: string}[] {
  if (rawOptions.length === 0 || rawOptions.length > 100) {
    invalidParams(`${fieldLabel} must have 1 to 100 ${kind} options.`);
  }
  return rawOptions.map(item => {
    if (!isPlainRecord(item) || typeof item.const !== 'string' || typeof item.title !== 'string') {
      invalidParams(`${fieldLabel} has an invalid ${kind} item.`);
    }
    return {const: item.const, title: redact(item.title)};
  });
}

function parseBooleanProperty(
  name: string,
  raw: Record<string, unknown>,
  base: PropertyBase,
): McpElicitationFormProperty {
  if (raw.default !== undefined && typeof raw.default !== 'boolean') {
    invalidParams(`Boolean field "${name}" has a non-boolean default.`);
  }
  return {type: 'boolean', ...base, ...(raw.default !== undefined ? {default: raw.default} : {})};
}

function parseNumericProperty(
  name: string,
  raw: Record<string, unknown>,
  base: PropertyBase,
): McpElicitationFormProperty {
  const type = raw.type as 'number' | 'integer';
  if (raw.minimum !== undefined && (typeof raw.minimum !== 'number' || !Number.isFinite(raw.minimum))) {
    invalidParams(`Numeric field "${name}" has an invalid minimum.`);
  }
  if (raw.maximum !== undefined && (typeof raw.maximum !== 'number' || !Number.isFinite(raw.maximum))) {
    invalidParams(`Numeric field "${name}" has an invalid maximum.`);
  }
  const minimum = raw.minimum;
  const maximum = raw.maximum;
  if (
    minimum !== undefined &&
    maximum !== undefined &&
    (minimum > maximum || (type === 'integer' && Math.ceil(minimum) > Math.floor(maximum)))
  ) {
    invalidParams(`Numeric field "${name}" has minimum greater than maximum.`);
  }
  if (raw.default !== undefined) {
    if (
      typeof raw.default !== 'number' ||
      !Number.isFinite(raw.default) ||
      (type === 'integer' && !Number.isInteger(raw.default))
    ) {
      invalidParams(`Numeric field "${name}" has an invalid default.`);
    }
    if (minimum !== undefined && raw.default < minimum) {
      invalidParams(`Numeric field "${name}" default is below minimum.`);
    }
    if (maximum !== undefined && raw.default > maximum) {
      invalidParams(`Numeric field "${name}" default exceeds maximum.`);
    }
  }
  return {
    type,
    ...base,
    ...(minimum !== undefined ? {minimum} : {}),
    ...(maximum !== undefined ? {maximum} : {}),
    ...(raw.default !== undefined ? {default: raw.default} : {}),
  };
}

function parseStringProperty(
  name: string,
  raw: Record<string, unknown>,
  base: PropertyBase,
  redact: (text: string) => string,
): McpElicitationFormProperty {
  if (raw.default !== undefined && typeof raw.default !== 'string') {
    invalidParams(`String field "${name}" has a non-string default.`);
  }
  const defaultVal = raw.default;
  if (Array.isArray(raw.enum)) {
    if (raw.enum.length === 0 || raw.enum.length > 100 || raw.enum.some(v => typeof v !== 'string')) {
      invalidParams(`Enum field "${name}" must have 1 to 100 string options.`);
    }
    const enumValues = raw.enum as string[];
    if (defaultVal !== undefined && !enumValues.includes(defaultVal)) {
      invalidParams(`Enum field "${name}" default is not in allowed options.`);
    }
    let enumNames: string[] | undefined;
    if (raw.enumNames !== undefined) {
      if (!Array.isArray(raw.enumNames) || raw.enumNames.some(v => typeof v !== 'string')) {
        invalidParams(`Enum field "${name}" has invalid enumNames.`);
      }
      enumNames = (raw.enumNames as string[]).map(v => redact(v));
    }
    return {
      type: 'string',
      ...base,
      enum: enumValues,
      ...(enumNames ? {enumNames} : {}),
      ...(defaultVal !== undefined ? {default: defaultVal} : {}),
    };
  }
  if (Array.isArray(raw.oneOf)) {
    const oneOf = parseConstTitleOptions(raw.oneOf, `Enum field "${name}"`, 'oneOf', redact);
    if (defaultVal !== undefined && !oneOf.some(item => item.const === defaultVal)) {
      invalidParams(`Enum field "${name}" default is not in allowed oneOf options.`);
    }
    return {
      type: 'string',
      ...base,
      oneOf,
      ...(defaultVal !== undefined ? {default: defaultVal} : {}),
    };
  }
  const minLength = parseNonNegativeInt(raw.minLength, `String field "${name}" has an invalid minLength.`);
  const maxLength = parseNonNegativeInt(raw.maxLength, `String field "${name}" has an invalid maxLength.`);
  if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
    invalidParams(`String field "${name}" has minLength greater than maxLength.`);
  }
  let format: 'date' | 'uri' | 'email' | 'date-time' | undefined;
  if (raw.format !== undefined) {
    if (raw.format !== 'date' && raw.format !== 'uri' && raw.format !== 'email' && raw.format !== 'date-time') {
      invalidParams(`String field "${name}" has unsupported format "${String(raw.format)}".`);
    }
    format = raw.format;
  }
  if (defaultVal !== undefined) {
    if (minLength !== undefined && defaultVal.length < minLength) {
      invalidParams(`String field "${name}" default is shorter than minLength.`);
    }
    if (maxLength !== undefined && defaultVal.length > maxLength) {
      invalidParams(`String field "${name}" default exceeds maxLength.`);
    }
    if (format !== undefined && !isValidElicitationFormat(defaultVal, format)) {
      invalidParams(`String field "${name}" default does not match format "${format}".`);
    }
  }
  return {
    type: 'string',
    ...base,
    ...(minLength !== undefined ? {minLength} : {}),
    ...(maxLength !== undefined ? {maxLength} : {}),
    ...(format !== undefined ? {format} : {}),
    ...(defaultVal !== undefined ? {default: defaultVal} : {}),
  };
}

function validateArrayDefault(
  name: string,
  defaults: string[] | undefined,
  allowed: ReadonlySet<string>,
  minItems?: number,
  maxItems?: number,
): void {
  if (defaults === undefined) return;
  if (defaults.some(v => !allowed.has(v))) {
    invalidParams(`Array field "${name}" default contains an unsupported option.`);
  }
  const uniqueCount = new Set(defaults).size;
  if (minItems !== undefined && (defaults.length < minItems || uniqueCount < minItems)) {
    invalidParams(`Array field "${name}" default has fewer items than minItems.`);
  }
  if (maxItems !== undefined && defaults.length > maxItems) {
    invalidParams(`Array field "${name}" default exceeds maxItems.`);
  }
}

function parseArrayProperty(
  name: string,
  raw: Record<string, unknown>,
  base: PropertyBase,
  redact: (text: string) => string,
): McpElicitationFormProperty {
  const minItems = parseNonNegativeInt(raw.minItems, `Array field "${name}" has an invalid minItems.`);
  const maxItems = parseNonNegativeInt(raw.maxItems, `Array field "${name}" has an invalid maxItems.`);
  if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
    invalidParams(`Array field "${name}" has minItems greater than maxItems.`);
  }
  if (raw.default !== undefined && (!Array.isArray(raw.default) || raw.default.some(v => typeof v !== 'string'))) {
    invalidParams(`Array field "${name}" has an invalid default.`);
  }
  const defaults = raw.default as string[] | undefined;
  if (!isPlainRecord(raw.items)) {
    invalidParams(`Array field "${name}" requires an items schema.`);
  }
  const common = {
    type: 'array' as const,
    ...base,
    ...(minItems !== undefined ? {minItems} : {}),
    ...(maxItems !== undefined ? {maxItems} : {}),
    ...(defaults !== undefined ? {default: defaults} : {}),
  };
  if (raw.items.type === 'string' && Array.isArray(raw.items.enum)) {
    const enumValues = raw.items.enum;
    if (enumValues.length === 0 || enumValues.length > 100 || enumValues.some(v => typeof v !== 'string')) {
      invalidParams(`Array field "${name}" must have 1 to 100 enum options.`);
    }
    validateArrayDefault(name, defaults, new Set(enumValues as string[]), minItems, maxItems);
    return {...common, items: {type: 'string', enum: enumValues as string[]}};
  }
  if (Array.isArray(raw.items.anyOf)) {
    const anyOf = parseConstTitleOptions(raw.items.anyOf, `Array field "${name}"`, 'anyOf', redact);
    validateArrayDefault(name, defaults, new Set(anyOf.map(item => item.const)), minItems, maxItems);
    return {...common, items: {anyOf}};
  }
  invalidParams(`Array field "${name}" items schema is unsupported.`);
}

function parseFormProperty(name: string, raw: unknown, redact: (text: string) => string): McpElicitationFormProperty {
  if (!isPlainRecord(raw)) invalidParams(`Elicitation field "${name}" must be a schema object.`);
  const title = typeof raw.title === 'string' ? redact(raw.title) : undefined;
  const description = typeof raw.description === 'string' ? redact(raw.description) : undefined;
  const base: PropertyBase = {
    ...(title !== undefined ? {title} : {}),
    ...(description !== undefined ? {description} : {}),
  };
  switch (raw.type) {
    case 'boolean':
      return parseBooleanProperty(name, raw, base);
    case 'number':
    case 'integer':
      return parseNumericProperty(name, raw, base);
    case 'string':
      return parseStringProperty(name, raw, base, redact);
    case 'array':
      return parseArrayProperty(name, raw, base, redact);
    default:
      invalidParams(`Unsupported elicitation field type for "${name}".`);
  }
}

/** Kiểm tra và chuẩn hóa yêu cầu MCP `elicitation/create` không tin cậy (cả chế độ `form` và `url`). */
export function parseElicitationRequest(
  serverName: string,
  params: unknown,
  redact: (text: string) => string,
): McpElicitationRequest {
  if (!isPlainRecord(params)) invalidParams('Invalid elicitation parameters.');
  if (params.task !== undefined) invalidParams('Task-based MCP elicitation is not supported.');
  if (typeof params.message !== 'string' || params.message.length > 8192) {
    invalidParams('Elicitation message must be a bounded string.');
  }
  const message = stripControlChars(redact(params.message), true).trim();
  const mode = params.mode ?? 'form';

  if (mode === 'url') {
    if (
      typeof params.elicitationId !== 'string' ||
      !params.elicitationId.trim() ||
      params.elicitationId.length > 256 ||
      /[\x00-\x1f\x7f]/.test(params.elicitationId)
    ) {
      invalidParams('Elicitation URL mode requires a valid elicitationId.');
    }
    if (typeof params.url !== 'string') invalidParams('Elicitation URL mode requires a url string.');
    const validUrl = validateElicitationUrl(params.url);
    return {mode: 'url', serverName, message, elicitationId: params.elicitationId, url: validUrl.toString()};
  }

  if (mode !== 'form') invalidParams(`Unsupported elicitation mode "${String(mode)}".`);
  if (
    !isPlainRecord(params.requestedSchema) ||
    params.requestedSchema.type !== 'object' ||
    !isPlainRecord(params.requestedSchema.properties)
  ) {
    invalidParams('Form elicitation requires requestedSchema with type="object" and properties.');
  }
  const entries = Object.entries(params.requestedSchema.properties);
  if (entries.length > MAX_ELICITATION_PROPERTIES) {
    invalidParams(`Form elicitation exceeds maximum of ${MAX_ELICITATION_PROPERTIES} fields.`);
  }
  const properties: Record<string, McpElicitationFormProperty> = {};
  for (const [key, value] of entries) {
    if (
      !key ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype' ||
      /[\x00-\x1f\x7f]/.test(key) ||
      key.length > 128
    ) {
      invalidParams('Elicitation property key is invalid.');
    }
    properties[key] = parseFormProperty(key, value, redact);
  }
  let required: string[] | undefined;
  if (params.requestedSchema.required !== undefined) {
    if (
      !Array.isArray(params.requestedSchema.required) ||
      params.requestedSchema.required.some(k => typeof k !== 'string')
    ) {
      invalidParams('Elicitation requestedSchema.required must be an array of strings.');
    }
    required = (params.requestedSchema.required as string[]).filter(k => Object.hasOwn(properties, k));
  }

  return {
    mode: 'form',
    serverName,
    message,
    requestedSchema: {
      type: 'object',
      properties,
      ...(required ? {required} : {}),
    },
  };
}
