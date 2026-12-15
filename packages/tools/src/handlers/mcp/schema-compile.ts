import Ajv, {type ValidateFunction} from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  assertBounds,
  checkSchema,
  dereferenceSchemaNode,
  forEachChildSchema,
  isPlainObject,
  MAX_DEPTH,
  MAX_NODES,
  verifyDefinitionRefs,
  type SchemaMap,
} from './schema-deref';

export {isSafeRegexPattern} from './schema-regex-safety';

const MAX_INPUT_BYTES = 8192;
const MAX_INLINED_BYTES = 16384;

export interface CompiledMcpSchema {
  validate: ValidateFunction;
  /** Dereferenced, vendor-extension-sanitized schema shared with ToolDescriptor and ProviderAdapter. */
  schema: Record<string, unknown>;
}

const AJV_OPTIONS = {
  strict: true,
  strictTypes: false,
  strictTuples: false,
  strictRequired: false,
  allErrors: false,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
  validateFormats: false,
  loopRequired: 32,
  loopEnum: 32,
  addUsedSchema: false,
} as const;

const MAX_SHARED_AJV_COMPILATIONS = 64;
const sharedAjv: Partial<Record<'draft7' | 'draft2020', {instance: Ajv | Ajv2020; compilations: number}>> = {};

function hasSchemaIdentityKeyword(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (
    Object.hasOwn(value, '$id') ||
    Object.hasOwn(value, 'id') ||
    Object.hasOwn(value, '$anchor') ||
    Object.hasOwn(value, '$dynamicAnchor')
  ) {
    return true;
  }
  let found = false;
  forEachChildSchema(value, child => {
    if (!found && hasSchemaIdentityKeyword(child)) found = true;
  });
  return found;
}

function ajvFor(schema: SchemaMap, is2020: boolean): Ajv | Ajv2020 {
  const Dialect = is2020 ? Ajv2020 : Ajv;
  // Keep schema IDs and anchors isolated from meta-schemas and other tools.
  if (hasSchemaIdentityKeyword(schema)) return new Dialect(AJV_OPTIONS);

  const draft = is2020 ? 'draft2020' : 'draft7';
  let shared = sharedAjv[draft];
  // Ajv also keeps generated functions and schema objects in its code-generation scope.
  // removeSchema does not clear that scope, so rotate the shared instance to bound retention.
  if (!shared || shared.compilations >= MAX_SHARED_AJV_COMPILATIONS) {
    shared = sharedAjv[draft] = {instance: new Dialect(AJV_OPTIONS), compilations: 0};
  }
  shared.compilations++;
  return shared.instance;
}

/** Remote schemas are untrusted. Bound compilation, sanitize vendor `x-*` keywords, and refuse costly/recursive features. */
export function compileMcpSchema(schema: Record<string, unknown>): CompiledMcpSchema | undefined {
  try {
    if (!isPlainObject(schema) || schema.type !== 'object') return;
    const encoded = JSON.stringify(schema);
    if (Buffer.byteLength(encoded) > MAX_INPUT_BYTES) return;

    const cloned = JSON.parse(encoded) as SchemaMap;
    assertBounds(cloned, MAX_NODES, MAX_DEPTH);

    const defs = isPlainObject(cloned.$defs) ? cloned.$defs : undefined;
    const definitions = isPlainObject(cloned.definitions) ? cloned.definitions : undefined;
    const is2020 =
      cloned.$schema === 'https://json-schema.org/draft/2020-12/schema' ||
      cloned.$schema === 'https://json-schema.org/draft/2020-12/schema#';

    checkSchema(cloned, {allowLocalRef: true, defs, definitions});
    verifyDefinitionRefs(defs, definitions);

    const inlined = dereferenceSchemaNode(cloned, {defs, definitions, is2020, state: {ops: 0}}, new Set(), 0, true);
    if (!isPlainObject(inlined)) return;
    if (Buffer.byteLength(JSON.stringify(inlined)) > MAX_INLINED_BYTES) return;
    assertBounds(inlined, MAX_NODES, MAX_DEPTH);
    checkSchema(inlined, {allowLocalRef: false});

    // Preserve dialect semantics: never strip $schema to compile newer schemas as draft-07.
    const dialect = inlined.$schema;
    const validationSchema =
      dialect === 'https://json-schema.org/draft-07/schema' || dialect === 'https://json-schema.org/draft-07/schema#'
        ? {...inlined, $schema: 'http://json-schema.org/draft-07/schema#'}
        : inlined;
    const ajv = ajvFor(validationSchema, is2020);
    try {
      return {validate: ajv.compile(validationSchema), schema: inlined};
    } finally {
      // Even with addUsedSchema disabled, Ajv caches by object identity before compilation finishes.
      ajv.removeSchema(validationSchema);
      for (const id of [validationSchema.$id, validationSchema.id]) {
        if (typeof id === 'string' && id) ajv.removeSchema(id);
      }
    }
  } catch {
    return;
  }
}

/** Backward-compatible validator wrapper over `compileMcpSchema`. */
export function mcpValidator(schema: Record<string, unknown>): ValidateFunction | undefined {
  return compileMcpSchema(schema)?.validate;
}
