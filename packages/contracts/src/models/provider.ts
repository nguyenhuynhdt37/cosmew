import {z} from 'zod';
import {idSchema, modelIdSchema} from '../core/primitives';
import {providerLimitsSchema} from './provider-limits';

export const CONTRACT_VERSION = '1.119' as const;

export const protocolSchema = z.enum([
  'chat',
  'responses',
  'anthropic',
  'gemini',
  'azure',
  'bedrock',
  'vertex',
  'vertex-anthropic',
]);

const ANTHROPIC_FAST_MODE_MODEL = /^claude-(?:opus|sonnet|haiku)-(?:[4-9]|[1-9]\d)(?:[.-]\d+)?(?:[-@].+)?$/i;

/** Provider trực tiếp có chấp nhận tùy chọn wire Fast Mode cho model này hay không. */
export function supportsFastMode(
  provider: {id: string; protocol: string} | null | undefined,
  modelId: string | null | undefined,
): boolean {
  if (!provider || !modelId) return false;
  if (provider.protocol === 'anthropic' || provider.protocol === 'vertex-anthropic') {
    return ANTHROPIC_FAST_MODE_MODEL.test(modelId);
  }
  if (provider.id !== 'openai' && provider.id !== 'chatgpt-api') return false;
  // Registry của provider lưu tên rút gọn cho các giao thức wire của OpenAI.
  if (
    provider.protocol !== 'responses' &&
    provider.protocol !== 'chat' &&
    provider.protocol !== 'openai-responses' &&
    provider.protocol !== 'openai-chat'
  )
    return false;

  if (/^(?:gpt-4|o3(?:-|$)|o4-mini(?:-|$))/i.test(modelId)) return true;
  const version = /^gpt-([5-9]|[1-9]\d)(?:\.\d+)?(?:-(.+))?$/i.exec(modelId);
  return Boolean(version && !/^(?:nano|chat)/i.test(version[2] ?? ''));
}

export const envNameSchema = z.string().regex(/^[A-Z_][A-Z0-9_]{0,99}$/);
/** Tên HTTP header (RFC 9110 token); thông tin xác thực không bao giờ đi trong header tĩnh (ADR 0046). */
export const headerNameSchema = z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/);
/** Khai báo suy luận chỉ từ phía người dùng; vắng mặt nghĩa là chưa rõ. Contract 1.40, ADR 0078. */
export const reasoningEffortsSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(40)
      .regex(/^[^\s\x00-\x1f\x7f]+$/)
      .refine(value => value !== 'default'),
  )
  .min(1)
  .max(20)
  .refine(values => new Set(values).size === values.length);
export const budgetEfforts = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const reasoningBudgetsSchema = z.partialRecord(z.enum(budgetEfforts), z.number().int().positive());
const reasoningDeclarationFields = {
  supported: z.boolean().optional(),
  efforts: reasoningEffortsSchema.optional(),
  budgets: reasoningBudgetsSchema.optional(),
};
const reasoningDeclaration = z.strictObject(reasoningDeclarationFields);
const permitsReasoningDeclaration = (value: z.infer<typeof reasoningDeclaration>) =>
  value.supported !== false || (value.efforts === undefined && value.budgets === undefined);
const reasoningDeclarationSchema = reasoningDeclaration.refine(permitsReasoningDeclaration, {
  message: 'unsupported reasoning cannot declare efforts or budgets',
});
export const providerReasoningSchema = z
  .strictObject({
    ...reasoningDeclarationFields,
    models: z
      .record(modelIdSchema, reasoningDeclarationSchema)
      .refine(models => Object.keys(models).length <= 500)
      .optional(),
  })
  .refine(permitsReasoningDeclaration, {
    message: 'unsupported reasoning cannot declare efforts or budgets',
  });
export const providerSchema = z.strictObject({
  id: idSchema,
  name: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  protocol: protocolSchema,
  baseURL: z.string().url().max(2048),
  /**
   * `command`: bearer token do lệnh người dùng cấu hình in ra (chỉ cấu hình host, ADR 0046).
   * `oauth`: access token do luồng đăng nhập tự làm mới (ADR 0047).
   * `aws-sigv4`: thông tin xác thực AWS IAM ký từng request bằng SigV4 (ADR 0122).
   * `google-adc`: JSON Google Cloud ADC / service-account đổi lấy OAuth2 Bearer token (ADR 0122).
   */
  auth: z.enum(['api-key', 'none', 'command', 'oauth', 'aws-sigv4', 'google-adc']),
  catalog: z.enum(['openai', 'anthropic', 'gemini', 'ollama', 'bedrock', 'manual']),
  metadataVersion: z.literal(1),
  /** Các request lấy metadata. Luồng streaming của model dùng `streamIdleTimeoutMs`. */
  timeoutMs: z.number().int().min(100).max(300000).default(60000),
  /** Thời gian im lặng cho phép trong luồng model (Codex stream_idle_timeout_ms); mặc định GENERATION_LIMITS. Contract 1.17. */
  streamIdleTimeoutMs: z.number().int().min(100).max(3_600_000).optional(),
  streamUsage: z.boolean().optional(),
  family: idSchema.optional(),
  /** Khai báo trong cấu hình host cấp người dùng (~/.cosmew/config.toml; gốc cũ vẫn đọc được), nguồn chân lý cho mục này. Contract 1.20. */
  source: z.literal('config').optional(),
  /** Biến môi trường theo quy ước chứa khóa API (Codex `env_key`). */
  envKey: envNameSchema.optional(),
  envKeyInstructions: z
    .string()
    .max(500)
    .regex(/^[^\x00-\x08\x0b-\x1f\x7f]*$/)
    .optional(),
  /** Gắn thêm vào mọi URL request (Codex `query_params`); tuyệt đối không chứa thông tin xác thực. */
  queryParams: z
    .record(z.string().min(1).max(100), z.string().max(500))
    .refine(v => Object.keys(v).length <= 20)
    .optional(),
  /** Header tĩnh cho request (Codex `http_headers`); tuyệt đối không chứa thông tin xác thực. */
  httpHeaders: z
    .record(headerNameSchema, z.string().max(500))
    .refine(v => Object.keys(v).length <= 20)
    .optional(),
  /** Tên header -> biến môi trường giữ giá trị (Codex `env_http_headers`); bỏ qua nếu chưa đặt. */
  envHttpHeaders: z
    .record(headerNameSchema, envNameSchema)
    .refine(v => Object.keys(v).length <= 20)
    .optional(),
  /** Tương ứng `request_max_retries` / `stream_max_retries` của Codex (trần cứng 100). */
  requestMaxRetries: z.number().int().min(0).max(100).optional(),
  streamMaxRetries: z.number().int().min(0).max(100).optional(),
  /** URL danh mục cùng nguồn nằm dưới base URL (Codex `model_catalog_url`). */
  modelCatalogURL: z.string().url().max(2048).optional(),
  /** Danh sách model khai báo thủ công cho các gateway không phục vụ /models. */
  models: z.array(modelIdSchema).max(500).optional(),
  /** Nén phần thân request lớn bằng zstd (đăng nhập ChatGPT từ chối body không nén trên ~1 MiB, ADR 0047). */
  requestEncoding: z.literal('zstd').optional(),
  /** Gửi lại phần suy luận trước đó của assistant dưới dạng `reasoning_content` (DeepSeek, ADR 0048). */
  replayReasoning: z.boolean().optional(),
  reasoning: providerReasoningSchema.optional(),
  /** Giới hạn ngữ cảnh/đầu ra khai báo thủ công cho custom provider (chỉ cấu hình host cấp người dùng). Contract 1.118. */
  limits: providerLimitsSchema.optional(),
  /** Cấu hình không nhạy cảm của AWS Bedrock (chỉ cấu hình host cấp người dùng, ADR 0122). Contract 1.67. */
  aws: z
    .strictObject({
      region: z.string().regex(/^[a-z]{2}(?:-[a-z]+)+-\d$/),
      profile: z
        .string()
        .min(1)
        .max(100)
        .regex(/^[A-Za-z0-9._-]+$/)
        .optional(),
    })
    .optional(),
  /** Cấu hình không nhạy cảm của Google Vertex AI (chỉ cấu hình host cấp người dùng, ADR 0122). Contract 1.67. */
  vertex: z
    .strictObject({
      projectId: z.string().regex(/^[a-z0-9][a-z0-9.:-]{2,99}$/),
      location: z.string().regex(/^(?:global|[a-z]{2,12}-[a-z0-9-]{2,20})$/),
      credentialFile: z
        .string()
        .min(1)
        .max(1024)
        .regex(/^[^\x00-\x1f\x7f]+$/)
        .optional(),
    })
    .optional(),
  /** Cấu hình không nhạy cảm của Azure OpenAI / AI Foundry (chỉ cấu hình host cấp người dùng, ADR 0122). Contract 1.67. */
  azure: z
    .strictObject({
      apiVersion: z
        .string()
        .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:-[a-z0-9-]+)?$/)
        .optional(),
      apiMode: z.enum(['chat', 'responses']).optional(),
      useDeploymentBasedUrls: z.boolean().optional(),
    })
    .optional(),
});
export type Provider = z.infer<typeof providerSchema>;

/** Metadata của registry được giới thiệu ở contract 1.1; không byte thông tin xác thực nào vượt qua ranh giới này. */
export interface AuthMethod {
  id: 'api-key' | 'env' | 'none' | 'openrouter-oauth' | 'oauth-browser';
  name: string;
  description: string;
  providerId?: string;
  advanced?: boolean;
  available?: boolean;
  diagnostic?: string;
  autoComplete?: boolean;
}
export interface ProviderAuthChallenge {
  id: string;
  authorizationURL: string;
  expiresAt: string;
  autoComplete?: boolean;
  userCode?: string;
  message?: string;
}
export interface ProviderAuthProgress {
  state: 'pending' | 'ready' | 'failed';
  authorizationURL?: string;
  userCode?: string;
  message?: string;
}
export interface Integration {
  provider: Provider;
  providerIds?: string[];
  methods: AuthMethod[];
  notice: string;
  /** Metadata hiển thị từ snapshot provider models.dev đã được rà soát. */
  modelsDev?: {modelCount: number; env: readonly string[]};
}

export const credentialRefSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('keyring'), key: z.string().uuid()}),
  z.strictObject({kind: z.literal('env'), name: z.string().regex(/^[A-Z_][A-Z0-9_]{0,99}$/)}),
  z.strictObject({kind: z.literal('none')}),
]);
export type CredentialRef = z.infer<typeof credentialRefSchema>;
export const accountSchema = z.strictObject({
  id: z.string().uuid(),
  providerId: idSchema,
  alias: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  credential: credentialRefSchema,
  status: z.enum(['unvalidated', 'valid', 'invalid', 'logged-out']),
  validatedAt: z.string().datetime().nullable(),
  defaultModel: modelIdSchema.optional(),
  authGeneration: z.number().int().positive().optional(),
  verifiedModels: z.array(modelIdSchema).max(200).optional(),
});
export type Account = z.infer<typeof accountSchema>;
/** Định danh không chứa nội dung cho một lần thăm dò sinh phản hồi thành công của tài khoản/model. */
export interface AccountVerificationKey {
  accountId: string;
  authGeneration: number;
  providerId: string;
  modelId: string;
}
const capability = z.enum(['supported', 'unsupported', 'unknown']);
export const capabilitiesSchema = z.strictObject({
  text: capability.default('unknown'),
  tools: capability.default('unknown'),
  streaming: capability.default('unknown'),
  vision: capability.default('unknown'),
  reasoning: capability.default('unknown'),
});
export type Capabilities = z.infer<typeof capabilitiesSchema>;
export const modelSchema = z.strictObject({
  id: modelIdSchema,
  name: z.string().min(1).max(300),
  capabilities: capabilitiesSchema,
  /** Dữ liệu tham khảo từ models.dev chỉ dùng để liệt kê, không khẳng định năng lực (ADR 0078, contract 1.40). */
  codingEvidence: z.strictObject({text: capability, tools: capability}).optional(),
  reasoningEfforts: z.array(z.string().min(1).max(40)).max(20).optional(),
  /** Tham số điều khiển wire tham khảo từ models.dev. Ngân sách tối thiểu áp dụng khi bật thinking. */
  reasoningOptions: z
    .strictObject({
      efforts: reasoningEffortsSchema.optional(),
      toggle: z.literal(true).optional(),
      budgetMin: z.number().int().nonnegative().optional(),
    })
    .optional(),
  defaultReasoningEffort: z.string().max(40).optional(),
  contextLimit: z.number().int().positive().nullable(),
  outputLimit: z.number().int().positive().nullable(),
  pricing: z
    .strictObject({
      inputPerMillion: z.number().nonnegative(),
      outputPerMillion: z.number().nonnegative(),
      cacheReadPerMillion: z.number().nonnegative().optional(),
      cacheWritePerMillion: z.number().nonnegative().optional(),
      currency: z.literal('USD'),
    })
    .nullable(),
  source: z.enum(['provider', 'manual']),
  /** Nguồn gốc model khai báo thủ công; bỏ trống ở các mục cache cũ để tương thích ngược. */
  manualOrigin: z.enum(['user', 'provider-config']).optional(),
  fetchedAt: z.string().datetime(),
  metadataSource: z.string().max(2048).nullable(),
  metadataFetchedAt: z.string().datetime().nullable(),
});
export type ModelInfo = z.infer<typeof modelSchema>;
/** Độ phù hợp lập trình chỉ dựa trên metadata; các lựa chọn chưa rõ, thủ công và hiện tại vẫn dùng được. */
export function isCodingModel(model: ModelInfo, selectedModelId?: string): boolean {
  return (
    model.source === 'manual' ||
    model.id === selectedModelId ||
    (model.capabilities.text !== 'unsupported' &&
      model.capabilities.tools !== 'unsupported' &&
      model.codingEvidence?.text !== 'unsupported' &&
      model.codingEvidence?.tools !== 'unsupported')
  );
}

export interface CredentialVault {
  get(ref: CredentialRef): Promise<string | undefined>;
  set(key: string, secret: string): Promise<void>;
  delete(ref: CredentialRef): Promise<void>;
}
export interface NetworkPolicy {
  authorize(provider: Provider, account: Account): void;
}
export const cacheSchema = z.strictObject({
  accountId: z.string().uuid(),
  providerFingerprint: z.string(),
  fetchedAt: z.string().datetime(),
  models: z.array(modelSchema).max(10000),
});
