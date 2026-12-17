import {
  envNameSchema,
  headerNameSchema,
  idSchema,
  modelIdSchema,
  protocolSchema,
  providerReasoningSchema,
  providerSchema,
  type Provider,
} from '@cosmew/contracts';
import {
  parseAwsConfig,
  parseAzureConfig,
  parseVertexConfig,
  resolveProviderBaseURL,
  validateBaseURL,
} from './cloud-parser';
import {parseProviderLimits} from './limits-parser';
import {
  Invalid,
  defaultAuthForProtocol,
  defaultCatalogForProtocol,
  fail,
  isRecord,
  type HostConfig,
  type HostProviderEntry,
  type TokenCommand,
} from './types';

/** Các trường Codex có tồn tại nhưng Cosmew từ chối hoặc chưa triển khai, kèm lý do hiển thị cho người dùng. */
const REFUSED_FIELDS: Record<string, string> = {
  experimental_bearer_token:
    'plaintext tokens are never stored in config files; use env_key, the keyring or an auth command',
  gateway_oauth: 'not supported',
  capabilities: 'not supported',
  requires_openai_auth: 'not supported',
  supports_websockets: 'not supported',
  supports_standalone_web_search: 'not supported',
  websocket_connect_timeout_ms: 'not supported',
};

const ALLOWED_FIELDS = new Set([
  'name',
  'base_url',
  'wire_api',
  'env_key',
  'env_key_instructions',
  'query_params',
  'http_headers',
  'env_http_headers',
  'request_max_retries',
  'stream_max_retries',
  'stream_idle_timeout_ms',
  'stream_usage',
  'model_catalog_url',
  'models',
  'catalog',
  'requires_auth',
  'auth_mode',
  'replay_reasoning',
  'reasoning',
  'limits',
  'context_limit',
  'output_limit',
  'auth',
  'aws',
  'vertex',
  'azure',
  'project_id',
  'location',
  'credential_file',
  'api_version',
]);

const ALLOWED_AUTH_FIELDS = new Set(['command', 'args', 'timeout_ms', 'refresh_interval_ms']);
const CATALOGS = ['openai', 'anthropic', 'gemini', 'ollama', 'bedrock', 'manual'] as const;
const AUTH_MODES = ['api-key', 'none', 'aws-sigv4', 'google-adc'] as const;

/** Chu kỳ làm mới / DEFAULT_PROVIDER_AUTH_TIMEOUT_MS của Codex. Cosmew giới hạn timeout tối đa một phút. */
const AUTH_TIMEOUT_MS = 5_000;
const AUTH_TIMEOUT_MAX_MS = 60_000;
const AUTH_REFRESH_MS = 300_000;

const SENSITIVE_NAME =
  /(^|[-_])(authorization|api[-_]?key|apikey|token|secret|passw(or)?d|cookie|credential|sig(nature)?|auth)($|[-_])/i;
/** Giá trị tĩnh trông giống bí mật: tiền tố khóa provider, JWT, chuỗi bearer hoặc chuỗi ngẫu nhiên dài. */
const TOKEN_LIKE =
  /^(bearer\s|basic\s|sk-|sk_|pk-|ghp_|gho_|ghu_|ghs_|github_pat_|xox[abprs]-|AIza|ya29\.|glpat-|eyJ[\w-]{8,}\.)|^[A-Za-z0-9_+/=-]{32,}$/i;

function stringMap(value: unknown, field: string): Record<string, string> {
  if (!isRecord(value)) return fail(`${field} must be a table of strings`);
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== 'string') return fail(`${field}.${key} must be a string`);
    out[key] = item;
  }
  if (Object.keys(out).length > 20) return fail(`${field} has more than 20 entries`);
  return out;
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min)
    return fail(`${field} must be an integer >= ${min}`);
  return Math.min(value, max);
}

function tokenCommand(value: unknown): TokenCommand {
  if (!isRecord(value)) return fail('auth must be a table with a command');
  for (const key of Object.keys(value)) if (!ALLOWED_AUTH_FIELDS.has(key)) fail(`auth.${key} is not supported`);
  const command = value.command;
  if (typeof command !== 'string' || !command.trim()) return fail('auth.command is required');
  // Codex: phải là đường dẫn tuyệt đối hoặc tên tệp thực thi trần; không chấp nhận đường dẫn tương đối hay dòng lệnh shell.
  const bare = /^[A-Za-z0-9._+-]+$/.test(command);
  const absolute = /^(\/|[A-Za-z]:[\\/])/.test(command) && !/[\x00-\x1f]/.test(command);
  if (!bare && !absolute) return fail('auth.command must be an absolute path or a bare executable name');
  const args = value.args ?? [];
  if (!Array.isArray(args) || args.length > 32 || args.some(a => typeof a !== 'string' || a.length > 1000))
    return fail('auth.args must be a list of at most 32 strings');
  return {
    command,
    args: args as string[],
    timeoutMs:
      value.timeout_ms === undefined
        ? AUTH_TIMEOUT_MS
        : integer(value.timeout_ms, 'auth.timeout_ms', 1, AUTH_TIMEOUT_MAX_MS),
    refreshIntervalMs:
      value.refresh_interval_ms === undefined
        ? AUTH_REFRESH_MS
        : integer(value.refresh_interval_ms, 'auth.refresh_interval_ms', 0, 86_400_000),
  };
}

function parseProviderHeadersAndQuery(raw: Record<string, unknown>): {
  queryParams?: Record<string, string>;
  httpHeaders?: Record<string, string>;
  envHttpHeaders?: Record<string, string>;
} {
  const queryParams = raw.query_params === undefined ? undefined : stringMap(raw.query_params, 'query_params');
  for (const [name, value] of Object.entries(queryParams ?? {})) {
    if (SENSITIVE_NAME.test(name) || name.toLowerCase() === 'key')
      fail(`query_params.${name}: credentials do not belong in the URL; use env_key, the keyring or an auth command`);
    if (TOKEN_LIKE.test(value)) fail(`query_params.${name} looks like a credential`);
  }

  const httpHeaders = raw.http_headers === undefined ? undefined : stringMap(raw.http_headers, 'http_headers');
  for (const [name, value] of Object.entries(httpHeaders ?? {})) {
    if (!headerNameSchema.safeParse(name).success) fail(`http_headers.${name} is not a valid header name`);
    if (SENSITIVE_NAME.test(name))
      fail(`http_headers.${name}: credential headers are set from env_http_headers, env_key or an auth command`);
    if (/[\x00-\x1f\x7f]/.test(value)) fail(`http_headers.${name} contains control characters`);
    if (TOKEN_LIKE.test(value)) fail(`http_headers.${name} looks like a credential; use env_http_headers`);
  }

  const envHttpHeaders =
    raw.env_http_headers === undefined ? undefined : stringMap(raw.env_http_headers, 'env_http_headers');
  for (const [name, envName] of Object.entries(envHttpHeaders ?? {})) {
    if (!headerNameSchema.safeParse(name).success) fail(`env_http_headers.${name} is not a valid header name`);
    if (!envNameSchema.safeParse(envName).success) fail(`env_http_headers.${name} must name an environment variable`);
  }

  return {queryParams, httpHeaders, envHttpHeaders};
}

function validateProviderScalarFields(raw: Record<string, unknown>): void {
  if (raw.env_key !== undefined && !envNameSchema.safeParse(raw.env_key).success)
    fail('env_key must be an environment variable NAME, not a key');
  if (raw.env_key_instructions !== undefined && typeof raw.env_key_instructions !== 'string')
    fail('env_key_instructions must be a string');
  if (raw.requires_auth !== undefined && typeof raw.requires_auth !== 'boolean')
    fail('requires_auth must be true or false');
  if (raw.stream_usage !== undefined && typeof raw.stream_usage !== 'boolean')
    fail('stream_usage must be true or false');
  if (raw.replay_reasoning !== undefined && typeof raw.replay_reasoning !== 'boolean')
    fail('replay_reasoning must be true or false');
}

function parseProviderCatalogAndModels(
  raw: Record<string, unknown>,
  protocol: Provider['protocol'],
  baseURL: string,
): {models?: string[]; catalog: Provider['catalog']; modelCatalogURL?: string} {
  let models: string[] | undefined;
  if (raw.models !== undefined) {
    if (
      !Array.isArray(raw.models) ||
      raw.models.length > 500 ||
      raw.models.some(m => !modelIdSchema.safeParse(m).success)
    )
      fail('models must be a list of model ids');
    models = raw.models as string[];
  }

  let catalog: Provider['catalog'] = defaultCatalogForProtocol(protocol);
  if (raw.catalog !== undefined) {
    if (!(CATALOGS as readonly unknown[]).includes(raw.catalog)) fail(`catalog must be one of ${CATALOGS.join(', ')}`);
    catalog = raw.catalog as Provider['catalog'];
  } else if (models?.length && raw.model_catalog_url === undefined) {
    catalog = 'manual';
  }

  let modelCatalogURL: string | undefined;
  if (raw.model_catalog_url !== undefined) {
    modelCatalogURL = validateBaseURL(raw.model_catalog_url, 'model_catalog_url');
    const base = new URL(baseURL);
    const catalogURL = new URL(modelCatalogURL);
    const prefix = base.pathname.replace(/\/$/, '') + '/';
    if (catalogURL.origin !== base.origin || !catalogURL.pathname.startsWith(prefix))
      fail('model_catalog_url must be on the same origin and below base_url');
  }

  return {models, catalog, modelCatalogURL};
}

function resolveProviderAuth(
  raw: Record<string, unknown>,
  protocol: Provider['protocol'],
): {auth: Provider['auth']; tokenCommand?: TokenCommand} {
  let command: TokenCommand | undefined;
  if (raw.auth !== undefined) {
    if (raw.requires_auth === false || raw.auth_mode !== undefined)
      fail('auth command cannot be combined with requires_auth = false or auth_mode');
    command = tokenCommand(raw.auth);
  }
  if (raw.auth_mode !== undefined && !(AUTH_MODES as readonly unknown[]).includes(raw.auth_mode))
    fail(`auth_mode must be one of ${AUTH_MODES.join(', ')}`);
  if (raw.auth_mode !== undefined && raw.requires_auth === false && raw.auth_mode !== 'none')
    fail('auth_mode and requires_auth = false contradict each other');

  const auth: Provider['auth'] = command
    ? 'command'
    : raw.auth_mode !== undefined
      ? (raw.auth_mode as Provider['auth'])
      : raw.requires_auth === false
        ? 'none'
        : defaultAuthForProtocol(protocol, Boolean(raw.env_key));

  if (auth === 'aws-sigv4' && protocol !== 'bedrock') fail('auth_mode = "aws-sigv4" requires wire_api = "bedrock"');
  if (auth === 'google-adc' && !['vertex', 'vertex-anthropic', 'gemini'].includes(protocol))
    fail('auth_mode = "google-adc" requires wire_api = "vertex", "vertex-anthropic" or "gemini"');

  return {auth, ...(command ? {tokenCommand: command} : {})};
}

function convert(id: string, raw: unknown): HostProviderEntry {
  if (!idSchema.safeParse(id).success)
    return fail('provider id may only use letters, digits, dot, dash and underscore');
  if (!isRecord(raw)) return fail('must be a table');
  for (const key of Object.keys(raw)) {
    if (REFUSED_FIELDS[key]) fail(`${key}: ${REFUSED_FIELDS[key]}`);
    if (!ALLOWED_FIELDS.has(key)) fail(`${key} is not a supported field`);
  }
  const reasoning = raw.reasoning === undefined ? undefined : providerReasoningSchema.safeParse(raw.reasoning);
  if (reasoning && !reasoning.success)
    fail(
      'reasoning must use known keys, a boolean supported, 1–20 unique effort strings (1–40 characters; default is reserved), and positive integer budgets keyed by minimal, low, medium, high, xhigh or max',
    );
  const limits = parseProviderLimits(raw);
  const protocol = protocolSchema.safeParse(raw.wire_api ?? 'chat');
  if (!protocol.success)
    return fail('wire_api must be chat, responses, anthropic, gemini, azure, bedrock, vertex or vertex-anthropic');

  const parsedAws = parseAwsConfig(raw, protocol.data);
  const vertex = parseVertexConfig(raw, protocol.data);
  const {baseURL, aws} = resolveProviderBaseURL(raw, protocol.data, parsedAws, vertex);
  const azure = parseAzureConfig(raw, protocol.data, baseURL);

  const {queryParams, httpHeaders, envHttpHeaders} = parseProviderHeadersAndQuery(raw);
  validateProviderScalarFields(raw);
  const {models, catalog, modelCatalogURL} = parseProviderCatalogAndModels(raw, protocol.data, baseURL);
  const {auth: resolvedAuth, tokenCommand: command} = resolveProviderAuth(raw, protocol.data);

  const provider = providerSchema.safeParse({
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : id,
    protocol: protocol.data,
    baseURL,
    auth: resolvedAuth,
    catalog,
    metadataVersion: 1,
    timeoutMs: 60000,
    source: 'config',
    ...(raw.stream_idle_timeout_ms !== undefined
      ? {streamIdleTimeoutMs: integer(raw.stream_idle_timeout_ms, 'stream_idle_timeout_ms', 100, 3_600_000)}
      : {}),
    ...(raw.env_key ? {envKey: raw.env_key} : {}),
    ...(raw.env_key_instructions ? {envKeyInstructions: raw.env_key_instructions} : {}),
    ...(queryParams && Object.keys(queryParams).length ? {queryParams} : {}),
    ...(httpHeaders && Object.keys(httpHeaders).length ? {httpHeaders} : {}),
    ...(envHttpHeaders && Object.keys(envHttpHeaders).length ? {envHttpHeaders} : {}),
    ...(raw.request_max_retries !== undefined
      ? {requestMaxRetries: integer(raw.request_max_retries, 'request_max_retries', 0, 100)}
      : {}),
    ...(raw.stream_max_retries !== undefined
      ? {streamMaxRetries: integer(raw.stream_max_retries, 'stream_max_retries', 0, 100)}
      : {}),
    ...(modelCatalogURL ? {modelCatalogURL} : {}),
    ...(models?.length ? {models} : {}),
    ...(raw.replay_reasoning === true ? {replayReasoning: true} : {}),
    ...(reasoning?.success ? {reasoning: reasoning.data} : {}),
    ...(limits ? {limits} : {}),
    ...(aws ? {aws} : {}),
    ...(vertex ? {vertex} : {}),
    ...(azure ? {azure} : {}),
    // Stream khá ồn; chat gateway chỉ báo cáo usage khi được yêu cầu.
    ...(protocol.data === 'chat' || (protocol.data === 'azure' && azure?.apiMode === 'chat')
      ? {streamUsage: raw.stream_usage !== false}
      : {}),
  });
  if (!provider.success) return fail('invalid provider definition');
  return {provider: provider.data, ...(command ? {tokenCommand: command} : {})};
}

/** Kiểm tra TOML đã phân tích. Provider lỗi sẽ được báo cáo và bỏ qua, không làm chặn các provider khác. */
export function loadHostConfig(parsed: unknown, reserved: ReadonlySet<string> = new Set()): HostConfig {
  const result: HostConfig = {providers: [], diagnostics: []};
  if (!isRecord(parsed)) return result;
  const table = parsed.model_providers;
  if (table === undefined) return result;
  if (!isRecord(table)) {
    result.diagnostics.push({message: 'model_providers must be a table of providers'});
    return result;
  }
  for (const [id, raw] of Object.entries(table)) {
    try {
      if (reserved.has(id)) fail('this id belongs to a built-in subscription provider and cannot be redefined');
      result.providers.push(convert(id, raw));
    } catch (error) {
      result.diagnostics.push({
        providerId: id,
        message: error instanceof Invalid ? error.message : 'invalid definition',
      });
    }
  }
  return result;
}
