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

function parseFormProperty(name: string, raw: unknown, redact: (text: string) => string): McpElicitationFormProperty {
  if (!isPlainRecord(raw)) {
    throw new McpError(ErrorCode.InvalidParams, `Elicitation field "${name}" must be a schema object.`);
  }
  const title = typeof raw.title === 'string' ? redact(raw.title) : undefined;
  const description = typeof raw.description === 'string' ? redact(raw.description) : undefined;
  const base = {
    ...(title !== undefined ? {title} : {}),
    ...(description !== undefined ? {description} : {}),
  };

  if (raw.type === 'boolean') {
    if (raw.default !== undefined && typeof raw.default !== 'boolean') {
      throw new McpError(ErrorCode.InvalidParams, `Boolean field "${name}" has a non-boolean default.`);
    }
    return {type: 'boolean', ...base, ...(raw.default !== undefined ? {default: raw.default} : {})};
  }

  if (raw.type === 'number' || raw.type === 'integer') {
    if (raw.minimum !== undefined && (typeof raw.minimum !== 'number' || !Number.isFinite(raw.minimum))) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid minimum.`);
    }
    if (raw.maximum !== undefined && (typeof raw.maximum !== 'number' || !Number.isFinite(raw.maximum))) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid maximum.`);
    }
    if (
      raw.minimum !== undefined &&
      raw.maximum !== undefined &&
      (raw.minimum > raw.maximum || (raw.type === 'integer' && Math.ceil(raw.minimum) > Math.floor(raw.maximum)))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has minimum greater than maximum.`);
    }
    if (
      raw.default !== undefined &&
      (typeof raw.default !== 'number' ||
        !Number.isFinite(raw.default) ||
        (raw.type === 'integer' && !Number.isInteger(raw.default)))
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" has an invalid default.`);
    }
    if (raw.default !== undefined) {
      if (raw.minimum !== undefined && raw.default < raw.minimum) {
        throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" default is below minimum.`);
      }
      if (raw.maximum !== undefined && raw.default > raw.maximum) {
        throw new McpError(ErrorCode.InvalidParams, `Numeric field "${name}" default exceeds maximum.`);
      }
    }
    return {
      type: raw.type,
      ...base,
      ...(raw.minimum !== undefined ? {minimum: raw.minimum} : {}),
      ...(raw.maximum !== undefined ? {maximum: raw.maximum} : {}),
      ...(raw.default !== undefined ? {default: raw.default} : {}),
    };
  }

  if (raw.type === 'string') {
    if (raw.default !== undefined && typeof raw.default !== 'string') {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has a non-string default.`);
    }
    if (Array.isArray(raw.enum)) {
      if (raw.enum.length === 0 || raw.enum.length > 100 || raw.enum.some(v => typeof v !== 'string')) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" must have 1 to 100 string options.`);
      }
      if (raw.default !== undefined && !raw.enum.includes(raw.default)) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" default is not in allowed options.`);
      }
      let enumNames: string[] | undefined;
      if (raw.enumNames !== undefined) {
        if (!Array.isArray(raw.enumNames) || raw.enumNames.some(v => typeof v !== 'string')) {
          throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" has invalid enumNames.`);
        }
        enumNames = raw.enumNames.map(v => redact(v));
      }
      return {
        type: 'string',
        ...base,
        enum: raw.enum,
        ...(enumNames ? {enumNames} : {}),
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    if (Array.isArray(raw.oneOf)) {
      if (raw.oneOf.length === 0 || raw.oneOf.length > 100) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" must have 1 to 100 oneOf options.`);
      }
      const oneOf = raw.oneOf.map(item => {
        if (!isPlainRecord(item) || typeof item.const !== 'string' || typeof item.title !== 'string') {
          throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" has an invalid oneOf item.`);
        }
        return {const: item.const, title: redact(item.title)};
      });
      if (raw.default !== undefined && !oneOf.some(item => item.const === raw.default)) {
        throw new McpError(ErrorCode.InvalidParams, `Enum field "${name}" default is not in allowed oneOf options.`);
      }
      return {
        type: 'string',
        ...base,
        oneOf,
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    if (
      raw.minLength !== undefined &&
      (typeof raw.minLength !== 'number' || !Number.isInteger(raw.minLength) || raw.minLength < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has an invalid minLength.`);
    }
    if (
      raw.maxLength !== undefined &&
      (typeof raw.maxLength !== 'number' || !Number.isInteger(raw.maxLength) || raw.maxLength < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has an invalid maxLength.`);
    }
    if (raw.minLength !== undefined && raw.maxLength !== undefined && raw.minLength > raw.maxLength) {
      throw new McpError(ErrorCode.InvalidParams, `String field "${name}" has minLength greater than maxLength.`);
    }
    let format: 'date' | 'uri' | 'email' | 'date-time' | undefined;
    if (raw.format !== undefined) {
      if (raw.format !== 'date' && raw.format !== 'uri' && raw.format !== 'email' && raw.format !== 'date-time') {
        throw new McpError(
          ErrorCode.InvalidParams,
          `String field "${name}" has unsupported format "${String(raw.format)}".`,
        );
      }
      format = raw.format;
    }
    if (raw.default !== undefined) {
      if (raw.minLength !== undefined && raw.default.length < raw.minLength) {
        throw new McpError(ErrorCode.InvalidParams, `String field "${name}" default is shorter than minLength.`);
      }
      if (raw.maxLength !== undefined && raw.default.length > raw.maxLength) {
        throw new McpError(ErrorCode.InvalidParams, `String field "${name}" default exceeds maxLength.`);
      }
      if (format !== undefined && !isValidElicitationFormat(raw.default, format)) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `String field "${name}" default does not match format "${format}".`,
        );
      }
    }
    return {
      type: 'string',
      ...base,
      ...(raw.minLength !== undefined ? {minLength: raw.minLength} : {}),
      ...(raw.maxLength !== undefined ? {maxLength: raw.maxLength} : {}),
      ...(format !== undefined ? {format} : {}),
      ...(raw.default !== undefined ? {default: raw.default} : {}),
    };
  }

  if (raw.type === 'array') {
    if (
      raw.minItems !== undefined &&
      (typeof raw.minItems !== 'number' || !Number.isInteger(raw.minItems) || raw.minItems < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid minItems.`);
    }
    if (
      raw.maxItems !== undefined &&
      (typeof raw.maxItems !== 'number' || !Number.isInteger(raw.maxItems) || raw.maxItems < 0)
    ) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid maxItems.`);
    }
    const minItems = raw.minItems;
    const maxItems = raw.maxItems;
    if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has minItems greater than maxItems.`);
    }
    if (raw.default !== undefined && (!Array.isArray(raw.default) || raw.default.some(v => typeof v !== 'string'))) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid default.`);
    }
    const validateArrayDefault = (allowed: ReadonlySet<string>): void => {
      if (raw.default === undefined) return;
      const defaults = raw.default as string[];
      if (defaults.some(v => !allowed.has(v))) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" default contains an unsupported option.`);
      }
      const uniqueCount = new Set(defaults).size;
      if (minItems !== undefined && (defaults.length < minItems || uniqueCount < minItems)) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" default has fewer items than minItems.`);
      }
      if (maxItems !== undefined && defaults.length > maxItems) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" default exceeds maxItems.`);
      }
    };
    if (!isPlainRecord(raw.items)) {
      throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" requires an items schema.`);
    }
    if (raw.items.type === 'string' && Array.isArray(raw.items.enum)) {
      if (
        raw.items.enum.length === 0 ||
        raw.items.enum.length > 100 ||
        raw.items.enum.some(v => typeof v !== 'string')
      ) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" must have 1 to 100 enum options.`);
      }
      validateArrayDefault(new Set(raw.items.enum as string[]));
      return {
        type: 'array',
        ...base,
        ...(raw.minItems !== undefined ? {minItems: raw.minItems} : {}),
        ...(raw.maxItems !== undefined ? {maxItems: raw.maxItems} : {}),
        items: {type: 'string', enum: raw.items.enum},
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    if (Array.isArray(raw.items.anyOf)) {
      if (raw.items.anyOf.length === 0 || raw.items.anyOf.length > 100) {
        throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" must have 1 to 100 anyOf options.`);
      }
      const anyOf = raw.items.anyOf.map(item => {
        if (!isPlainRecord(item) || typeof item.const !== 'string' || typeof item.title !== 'string') {
          throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" has an invalid anyOf item.`);
        }
        return {const: item.const, title: redact(item.title)};
      });
      validateArrayDefault(new Set(anyOf.map(item => item.const)));
      return {
        type: 'array',
        ...base,
        ...(raw.minItems !== undefined ? {minItems: raw.minItems} : {}),
        ...(raw.maxItems !== undefined ? {maxItems: raw.maxItems} : {}),
        items: {anyOf},
        ...(raw.default !== undefined ? {default: raw.default} : {}),
      };
    }
    throw new McpError(ErrorCode.InvalidParams, `Array field "${name}" items schema is unsupported.`);
  }

  throw new McpError(ErrorCode.InvalidParams, `Unsupported elicitation field type for "${name}".`);
}

/**
 * Validates and normalizes an untrusted MCP `elicitation/create` request (both `form` and `url` modes).
 */
export function parseElicitationRequest(
  serverName: string,
  params: unknown,
  redact: (text: string) => string,
): McpElicitationRequest {
  if (!isPlainRecord(params)) throw new McpError(ErrorCode.InvalidParams, 'Invalid elicitation parameters.');
  if (params.task !== undefined) {
    throw new McpError(ErrorCode.InvalidParams, 'Task-based MCP elicitation is not supported.');
  }
  if (typeof params.message !== 'string' || params.message.length > 8192) {
    throw new McpError(ErrorCode.InvalidParams, 'Elicitation message must be a bounded string.');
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
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL mode requires a valid elicitationId.');
    }
    if (typeof params.url !== 'string') {
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation URL mode requires a url string.');
    }
    const validUrl = validateElicitationUrl(params.url);
    return {
      mode: 'url',
      serverName,
      message,
      elicitationId: params.elicitationId,
      url: validUrl.toString(),
    };
  }

  if (mode !== 'form') {
    throw new McpError(ErrorCode.InvalidParams, `Unsupported elicitation mode "${String(mode)}".`);
  }

  if (
    !isPlainRecord(params.requestedSchema) ||
    params.requestedSchema.type !== 'object' ||
    !isPlainRecord(params.requestedSchema.properties)
  ) {
    throw new McpError(
      ErrorCode.InvalidParams,
      'Form elicitation requires requestedSchema with type="object" and properties.',
    );
  }
  const entries = Object.entries(params.requestedSchema.properties);
  if (entries.length > MAX_ELICITATION_PROPERTIES) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `Form elicitation exceeds maximum of ${MAX_ELICITATION_PROPERTIES} fields.`,
    );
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
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation property key is invalid.');
    }
    properties[key] = parseFormProperty(key, value, redact);
  }
  let required: string[] | undefined;
  if (params.requestedSchema.required !== undefined) {
    if (
      !Array.isArray(params.requestedSchema.required) ||
      params.requestedSchema.required.some(k => typeof k !== 'string')
    ) {
      throw new McpError(ErrorCode.InvalidParams, 'Elicitation requestedSchema.required must be an array of strings.');
    }
    required = params.requestedSchema.required.filter(k => Object.hasOwn(properties, k));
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
