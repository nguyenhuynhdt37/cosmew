export const MCP_KEYRING_PREFIX = 'cosmew-keyring:';
export const MCP_IMPORT_PREFIX = 'cosmew-import:';
const OPAQUE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HOST_ENV = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^{}]*))?\}/g;
const AUTH_VALUE = /^(?:Bearer|Basic|Digest|Token|ApiKey)\s+(.+)$/i;
const TOKEN_VALUE =
  /^(?:gh[pousr]_|github_pat_|sk-|rk-|xox[\w-]*-|npm_|glpat-|pypi-|eyJ[\w-]+\.)|^[a-f0-9]{32,}$|^[a-z0-9+/_-]{32,}={0,2}$/i;

export function mcpKeyringId(value: string): string | undefined {
  if (!value.startsWith(MCP_KEYRING_PREFIX)) return undefined;
  const id = value.slice(MCP_KEYRING_PREFIX.length);
  return OPAQUE_ID.test(id) ? id : undefined;
}

// Chỉ khớp PAT/AUTH khi là thành phần trọn vẹn trong tên: PATH, AUTHOR hay OAUTH_CALLBACK_PORT không phải bí mật.
const SECRET_NAME =
  /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|AUTHORIZATION|(?:^|[_-])(?:PAT|AUTH)(?:[_-]|$)/i;

/**
 * Placeholder (`<YOUR_KEY>`, `${input:x}`, `your-token-here`) luôn cần giá trị thực. Giá trị rỗng chỉ cần
 * điền khi khóa có tên dạng thông tin xác thực: nhiều tool cố tình đặt cấu hình rỗng như
 * `NODE_REPL_INSTRUCTIONS_USE_CASE_BROWSER = ""`, nên từ chối chúng sẽ khiến server không khởi động được.
 */
export function mcpValueNeedsInput(value: string, key: string): boolean {
  const normalized = value.trim();
  const unwrapped = AUTH_VALUE.exec(normalized)?.[1] ?? normalized;
  return (
    (!unwrapped && SECRET_NAME.test(key)) ||
    /^(?:Bearer|Basic|Digest|Token|ApiKey)$/i.test(unwrapped) ||
    /\$\{input:[^}]*\}/i.test(unwrapped) ||
    /^(?:<[^<>]+>|x{3,}|(?:your|insert|replace|paste)[ _-][\w -]+|change[ _-]?me|placeholder)$/i.test(unwrapped)
  );
}

export function mcpValueLooksSecret(key: string, value: string): boolean {
  const normalized = value.trim();
  return (
    SECRET_NAME.test(key) ||
    AUTH_VALUE.test(normalized) ||
    TOKEN_VALUE.test(normalized) ||
    /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(normalized)
  );
}

export function hasMcpHostReference(value: string): boolean {
  return [...value.matchAll(HOST_ENV)].length > 0;
}

export function mcpValueNeedsVault(key: string, value: string): boolean {
  if (mcpValueNeedsInput(value, key)) return false;
  if (!hasMcpHostReference(value)) return mcpValueLooksSecret(key, value);
  // Một tham chiếu có thể chứa thông tin xác thực dạng chuỗi trực tiếp ở nhánh fallback hoặc cạnh biến.
  const literal = value.replace(HOST_ENV, '');
  if (
    literal.trim() &&
    !/^(?:Bearer|Basic|Digest|Token|ApiKey)$/i.test(literal.trim()) &&
    mcpValueLooksSecret(key, literal)
  )
    return true;
  return [...value.matchAll(HOST_ENV)].some(([, , fallback]) => fallback && mcpValueLooksSecret(key, fallback));
}

export class MissingMcpValue extends Error {
  constructor(key: string) {
    super(`Missing value for ${key}`);
  }
}

/** Phân giải giá trị từ đầu vào do host quản lý. Caller chỉ bật cho cấu hình Cosmew của người dùng. */
export async function resolveMcpValues(
  entries: Record<string, string>,
  environment: Readonly<Record<string, string | undefined>>,
  readSecret: (key: string, id: string) => Promise<{value: string; expand: boolean} | undefined>,
  registerSecret: (secret: string) => void,
): Promise<Record<string, string>> {
  const resolved: [string, string][] = [];
  for (const [key, original] of Object.entries(entries)) {
    let value = original;
    let expand = true;
    if (original.startsWith(MCP_KEYRING_PREFIX)) {
      const id = mcpKeyringId(original);
      const stored = id ? await readSecret(key, id).catch(() => undefined) : undefined;
      if (!stored) throw new MissingMcpValue(key);
      ({value, expand} = stored);
      registerSecret(value);
    } else if (original.startsWith(MCP_IMPORT_PREFIX) || mcpValueNeedsInput(original, key)) {
      throw new MissingMcpValue(key);
    }
    if (expand) {
      value = value.replace(HOST_ENV, (_match, name: string, fallback: string | undefined) => {
        const replacement = (Object.hasOwn(environment, name) ? environment[name] : undefined) || fallback;
        if (!replacement) throw new MissingMcpValue(key);
        registerSecret(replacement);
        return replacement;
      });
    }
    if (mcpValueNeedsInput(value, key) || /[\r\n\0]/.test(value)) throw new MissingMcpValue(key);
    if (value !== original || mcpValueLooksSecret(key, value)) {
      registerSecret(value);
      const credential = AUTH_VALUE.exec(value)?.[1];
      if (credential) registerSecret(credential);
    }
    resolved.push([key, value]);
  }
  return Object.fromEntries(resolved);
}
