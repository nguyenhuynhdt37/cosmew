import {closeSync, constants, fstatSync, openSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {FutrynError} from '@cosmew/contracts';

const MAX_JSON_SCHEMA_BYTES = 256 * 1024;

export function invalidSchemaError(detail: string): FutrynError {
  const err = new FutrynError('INVALID_INPUT');
  err.message = `Invalid --json-schema: ${detail}`;
  return err;
}

export function loadJsonSchemaArg(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw invalidSchemaError('value must not be empty.');
  if (!trimmed.startsWith('@')) {
    if (Buffer.byteLength(trimmed, 'utf8') > MAX_JSON_SCHEMA_BYTES) {
      throw invalidSchemaError(`schema exceeds the ${MAX_JSON_SCHEMA_BYTES} byte size limit.`);
    }
    return trimmed;
  }
  const rawPath = trimmed.slice(1).trim();
  if (!rawPath) throw invalidSchemaError('missing file path after "@".');
  const filePath = resolve(rawPath);
  const openFlags = constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = openSync(filePath, openFlags);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException)?.code;
    throw invalidSchemaError(`cannot open schema file${code ? ` (${code})` : ''}.`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw invalidSchemaError('path must refer to a regular file.');
    }
    if (stat.size > MAX_JSON_SCHEMA_BYTES) {
      throw invalidSchemaError(`file exceeds the ${MAX_JSON_SCHEMA_BYTES} byte size limit.`);
    }
    const content = readFileSync(fd, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > MAX_JSON_SCHEMA_BYTES) {
      throw invalidSchemaError(`file exceeds the ${MAX_JSON_SCHEMA_BYTES} byte size limit.`);
    }
    return content;
  } finally {
    closeSync(fd);
  }
}
