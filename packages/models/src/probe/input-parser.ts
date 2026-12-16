import {FutrynError, idSchema, modelIdSchema, type ModelInfo, type Provider} from '@cosmew/contracts';
import {validateBaseURL} from '../config/cloud-parser';

export interface ParsedQuickProviderInput {
  baseURL: string;
  apiKey?: string;
  modelId?: string;
}

export interface ProbeCustomProviderOptions {
  baseURL: string;
  apiKey?: string;
  modelId?: string;
  fetch?: typeof fetch;
  chooseModel?: (models: readonly ModelInfo[], signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  existingProviderIds?: ReadonlySet<string>;
  reservedProviderIds?: ReadonlySet<string>;
  providerId?: string;
}

export interface ProbeCustomProviderResult {
  provider: Provider;
  models: ModelInfo[];
  selectedModel: ModelInfo;
  protocol: Provider['protocol'];
  catalog: Provider['catalog'];
  validation: 'generation';
}

export interface FetchCustomModelsOptions {
  baseURL: string;
  protocol: 'chat' | 'responses' | 'anthropic';
  apiKey?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/**
 * Kiểm tra base URL provider tùy chỉnh theo cùng ranh giới với `validateEndpoint` của `@cosmew/security`:
 * chỉ HTTPS (cho phép HTTP loopback), không có thông tin xác thực, query hay fragment.
 */
export function validateQuickBaseURL(raw: string): string {
  const trimmed = raw.trim();
  if (CONTROL_CHARS.test(trimmed)) throw new FutrynError('INVALID_INPUT');
  try {
    return validateBaseURL(trimmed);
  } catch (error) {
    const policy = error instanceof Error && (error as {policyViolation?: boolean}).policyViolation === true;
    throw new FutrynError(policy ? 'POLICY' : 'INVALID_INPUT');
  }
}

/**
 * Phân tích chuỗi khai báo provider bên thứ ba trên một dòng:
 * - `https://gateway.example/v1 | api-key | model-id`
 * - `https://gateway.example/v1 | api-key`
 * - `https://gateway.example/v1`
 */
export function parseQuickProviderInput(raw: string): ParsedQuickProviderInput {
  const trimmed = raw.trim();
  if (!trimmed) throw new FutrynError('INVALID_INPUT');
  const parts = trimmed.split('|');
  if (parts.length > 3) throw new FutrynError('INVALID_INPUT');
  const urlPart = parts[0]?.trim() ?? '';
  if (!urlPart) throw new FutrynError('INVALID_INPUT');
  const baseURL = validateQuickBaseURL(urlPart);

  const keyPart = parts[1]?.trim() ?? '';
  if (keyPart.length > 8192 || CONTROL_CHARS.test(keyPart)) throw new FutrynError('INVALID_INPUT');

  const modelPart = parts[2]?.trim() ?? '';
  if (modelPart && !modelIdSchema.safeParse(modelPart).success) throw new FutrynError('INVALID_INPUT');

  return {
    baseURL,
    ...(keyPart ? {apiKey: keyPart} : {}),
    ...(modelPart ? {modelId: modelPart} : {}),
  };
}

/** Suy ra ID provider duy nhất, an toàn cho cấu hình host từ base URL đã xác thực. */
export function deriveProviderId(
  baseURL: string,
  existingIds: ReadonlySet<string> = new Set(),
  reservedIds: ReadonlySet<string> = new Set(),
): string {
  const url = new URL(validateQuickBaseURL(baseURL));
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const rawBase = LOOPBACK_HOSTS.has(url.hostname) && url.port ? `${host}-${url.port}` : host;
  let base = rawBase
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '');
  if (!base || !/^[a-zA-Z0-9]/.test(base)) base = base ? `custom-${base}` : 'custom-provider';
  base = base.slice(0, 80);

  if (!existingIds.has(base) && !reservedIds.has(base) && idSchema.safeParse(base).success) return base;
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base.slice(0, 99 - String(suffix).length - 1)}-${suffix}`;
    if (!existingIds.has(candidate) && !reservedIds.has(candidate) && idSchema.safeParse(candidate).success)
      return candidate;
  }
  throw new FutrynError('INVALID_INPUT');
}

/** Nhãn hạn mức token gọn dễ đọc (vd `1M`, `200k`, `64k`). */
export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) {
    if (tokens === 1_048_576 || tokens === 1_000_000) return '1M';
    if (tokens === 2_097_152 || tokens === 2_000_000) return '2M';
    const millions = tokens / 1_000_000;
    const rounded = Number.isInteger(millions) ? String(millions) : millions.toFixed(1).replace(/\.0$/, '');
    return `${rounded}M`;
  }
  if (tokens >= 1_000) {
    if (tokens >= 4096 && tokens % 1024 === 0 && tokens % 1000 !== 0) return `${tokens / 1024}k`;
    if (tokens % 1000 === 0) return `${tokens / 1000}k`;
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

export function protocolOrderFor(baseURL: string): Provider['protocol'][] {
  const url = new URL(baseURL);
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (host === 'api.anthropic.com' || path.includes('/anthropic')) return ['anthropic', 'chat', 'responses', 'gemini'];
  if (host === 'generativelanguage.googleapis.com' || path.includes('/gemini'))
    return ['gemini', 'chat', 'responses', 'anthropic'];
  return ['chat', 'responses', 'anthropic', 'gemini'];
}
