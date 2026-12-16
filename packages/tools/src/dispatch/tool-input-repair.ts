/**
 * Sửa lỗi input an toàn theo schema cho các nhầm lẫn tham số phổ biến của model (bí danh, kiểu
 * nguyên thủy bị chuỗi hóa, trường tùy chọn null) trước khi Zod kiểm tra và đánh giá policy.
 *
 * Các trường nhạy cảm bảo mật không bao giờ bị ép kiểu, tự tạo hay lược bỏ, và input gốc
 * không bao giờ bị thay đổi tại chỗ.
 */

const NEVER_COERCE_FIELDS = new Set(['dangerouslyDisableSandbox', 'sandbox_permissions', 'test_auth']);
const NUMERIC_STRING = /^-?\d+(?:\.\d+)?$/;

const FILE_PATH_ALIASES: ReadonlyArray<readonly [alias: string, target: string]> = [
  ['file_path', 'path'],
  ['filePath', 'path'],
];

const SEARCH_DIR_ALIASES: ReadonlyArray<readonly [alias: string, target: string]> = [
  ['directory', 'path'],
  ['dir', 'path'],
];

const SAFE_TOOL_ALIASES: Readonly<Record<string, ReadonlyArray<readonly [alias: string, target: string]>>> = {
  exec_command: [
    ['command', 'cmd'],
    ['cwd', 'workdir'],
  ],
  read: FILE_PATH_ALIASES,
  edit: [...FILE_PATH_ALIASES, ['oldString', 'old_string'], ['newString', 'new_string'], ['replaceAll', 'replace_all']],
  multiedit: FILE_PATH_ALIASES,
  write: FILE_PATH_ALIASES,
  glob: SEARCH_DIR_ALIASES,
  grep: SEARCH_DIR_ALIASES,
  write_stdin: [
    ['sessionId', 'session_id'],
    ['input', 'chars'],
  ],
};

export function repairToolInput(toolName: string, rawInput: unknown, inputSchema?: Record<string, unknown>): unknown {
  // Không bao giờ ép kiểu hay viết lại đối số cho tool MCP từ xa/bên thứ ba; schema của chúng phải kiểm tra nghiêm ngặt.
  if (toolName.startsWith('mcp__')) return rawInput;
  if (rawInput === null || typeof rawInput !== 'object' || Array.isArray(rawInput)) return rawInput;
  if ('__cosmew_invalid_json__' in rawInput) return rawInput;

  const copy: Record<string, unknown> = {...(rawInput as Record<string, unknown>)};

  // Quy tắc 1: ánh xạ bí danh an toàn cho tool tích hợp đã biết (không bao giờ ghi đè đích sẵn có).
  const aliases = Object.hasOwn(SAFE_TOOL_ALIASES, toolName) ? SAFE_TOOL_ALIASES[toolName] : undefined;
  if (aliases) {
    for (const [alias, target] of aliases) {
      if (!Object.hasOwn(copy, alias) || NEVER_COERCE_FIELDS.has(target)) continue;
      if ((!Object.hasOwn(copy, target) || copy[target] === undefined) && copy[alias] !== undefined) {
        copy[target] = copy[alias];
      }
      delete copy[alias];
    }
  }

  // Quy tắc 2: ép kiểu theo schema cho số/boolean dạng chuỗi và lược bỏ giá trị null tùy chọn.
  const rawProperties = inputSchema?.properties;
  if (rawProperties && typeof rawProperties === 'object' && !Array.isArray(rawProperties)) {
    const properties = rawProperties as Record<string, unknown>;
    const required = new Set(
      Array.isArray(inputSchema?.required)
        ? inputSchema.required.filter((item): item is string => typeof item === 'string')
        : [],
    );

    for (const [key, value] of Object.entries(copy)) {
      if (NEVER_COERCE_FIELDS.has(key)) continue;
      if ((value === null || value === undefined) && !required.has(key)) {
        delete copy[key];
        continue;
      }
      const propSchema = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (!propSchema || typeof propSchema !== 'object' || Array.isArray(propSchema)) continue;
      const expectedType = (propSchema as Record<string, unknown>).type;

      if ((expectedType === 'integer' || expectedType === 'number') && typeof value === 'string') {
        const trimmed = value.trim();
        if (NUMERIC_STRING.test(trimmed)) {
          const parsed = Number(trimmed);
          if (Number.isFinite(parsed) && (expectedType !== 'integer' || Number.isInteger(parsed))) {
            copy[key] = parsed === 0 ? 0 : parsed;
          }
        }
      } else if (expectedType === 'boolean' && typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (normalized === 'true') copy[key] = true;
        else if (normalized === 'false') copy[key] = false;
      }
    }
  }

  return copy;
}
