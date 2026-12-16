import {jsonSchema, type ToolSet} from 'ai';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import {FutrynError, type ModelRequest} from '@cosmew/contracts';

// Giữ Ajv đồng nhất với `compileMcpSchema`. Các quy tắc lint nghiêm ngặt của Ajv về
// kiểu, tuple và thuộc tính bắt buộc hay từ chối các tổ hợp schema hợp lệ.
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

// Request và adapter được tạo mới qua từng turn. Kiểm tra theo nội dung và chỉ giữ
// số lượng có giới hạn các schema tách rời, để MCP tool khi chỉnh sửa luôn được biên dịch mới.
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
      // Schema vẫn đi qua Ajv khi không thể lưu cache dưới dạng JSON.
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
      // ID và anchor lồng nhau vẫn có thể ghi vào sổ đăng ký tham chiếu của Ajv
      // dù đã tắt addUsedSchema. Mỗi tool như vậy cần một namespace riêng.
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
    // Tool router chịu trách nhiệm kiểm tra đối số. Adapter chỉ kiểm tra phần định nghĩa.
    const compiled = jsonSchema(cacheable ? snapshot : inputSchema, {validate: value => ({success: true, value})});
    tools[name] = {description, inputSchema: compiled};
    if (cacheable) {
      if (cachedSchemas.size >= maxCachedSchemas) cachedSchemas.delete(cachedSchemas.keys().next().value!);
      cachedSchemas.set(cacheKey, {value: snapshot, compiled});
    }
  }
  return {tools, toolNames};
}
