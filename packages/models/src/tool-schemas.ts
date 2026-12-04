import {jsonSchema, type ToolSet} from 'ai';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import {FutrynError, type ModelRequest} from '@cosmew/contracts';

// Keep Ajv aligned with `compileMcpSchema`. Ajv's strict lint rules for
// type, tuples and required properties reject valid schema compositions.
const schemaOptions = {
  strict: true,
  strictTypes: false,
  strictTuples: false,
  strictRequired: false,
  addUsedSchema: false,
  coerceTypes: false,
  removeAdditional: false,
  useDefaults: false,
  validateFormats: false,
  logger: false as const,
};

function hasSchemaIdentity(schema: unknown): boolean {
  if (schema === null || typeof schema !== 'object') return false;
  return (
    ['$id', 'id', '$anchor', '$dynamicAnchor'].some(keyword => Object.hasOwn(schema, keyword)) ||
    Object.values(schema).some(hasSchemaIdentity)
  );
}

// Requests and adapters are rebuilt across turns. Validate by content and retain
// only a bounded number of detached schemas, so an edited MCP tool gets a fresh compile.
const maxCachedSchemas = 512;
const cachedSchemas = new Map<string, {value: unknown; compiled: ReturnType<typeof jsonSchema>}>();

export function prepareToolSchemas(descriptors: ModelRequest['tools']) {
  const tools: ToolSet = {};
  const toolNames: string[] = [];
  const names = new Set<string>();
  let ajv: Ajv | undefined;
  let ajv2020: Ajv2020 | undefined;
  for (const {name, description, inputSchema} of descriptors) {
    if (names.has(name)) throw new FutrynError('INVALID_INPUT');
    names.add(name);
    toolNames.push(name);

    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(inputSchema);
    } catch {
      // The schema still goes through Ajv when it cannot be cached as JSON.
    }
    const cacheKey = serialized !== undefined && serialized.length <= 64 * 1024 ? `${name}:${serialized}` : undefined;
    const cached = cacheKey === undefined ? undefined : cachedSchemas.get(cacheKey);
    if (cached && Bun.deepEquals(cached.value, inputSchema, true)) {
      tools[name] = {description, inputSchema: cached.compiled};
      continue;
    }

    try {
      const dialect = inputSchema.$schema;
      const modern =
        dialect === 'https://json-schema.org/draft/2020-12/schema' ||
        dialect === 'https://json-schema.org/draft/2020-12/schema#';
      // Nested IDs and anchors can still populate Ajv's reference registry
      // even with addUsedSchema disabled. Each such tool owns its namespace.
      const validator = hasSchemaIdentity(inputSchema)
        ? new (modern ? Ajv2020 : Ajv)(schemaOptions)
        : modern
          ? (ajv2020 ??= new Ajv2020(schemaOptions))
          : (ajv ??= new Ajv(schemaOptions));
      const schema =
        dialect === 'https://json-schema.org/draft-07/schema' || dialect === 'https://json-schema.org/draft-07/schema#'
          ? {...inputSchema, $schema: 'http://json-schema.org/draft-07/schema#'}
          : inputSchema;
      const validate = validator.compile(schema);
      if ('$async' in validate && validate.$async) throw new Error();
    } catch {
      throw new FutrynError('INVALID_INPUT');
    }

    const snapshot = cacheKey === undefined ? undefined : JSON.parse(serialized!);
    const cacheable = cacheKey !== undefined && Bun.deepEquals(snapshot, inputSchema, true);
    // The tool router owns argument validation. The adapter only validates the definition.
    const compiled = jsonSchema(cacheable ? snapshot : inputSchema, {validate: value => ({success: true, value})});
    tools[name] = {description, inputSchema: compiled};
    if (cacheable) {
      if (cachedSchemas.size >= maxCachedSchemas) cachedSchemas.delete(cachedSchemas.keys().next().value!);
      cachedSchemas.set(cacheKey, {value: snapshot, compiled});
    }
  }
  return {tools, toolNames};
}
