import type {HostAgentsConfig, Provider, VoiceWireKind} from '@cosmew/contracts';

/**
 * Cấu hình provider phía host (ADR 0046): các bảng `[model_providers.<id>]` trong tệp cấp người dùng
 * `~/.cosmew/config.toml` (vẫn đọc thư mục gốc cũ), dùng tên trường kiểu Codex. Module này thuần túy:
 * chỉ kiểm tra TOML đã phân tích và dựng văn bản TOML. Việc đọc tệp, chạy lệnh lấy token và mọi gọi mạng
 * thuộc về composition root và tầng transport.
 */

/** Bảng `auth` của Codex: một lệnh in ra bearer token, chạy không qua shell. */
export interface TokenCommand {
  command: string;
  args: string[];
  timeoutMs: number;
  refreshIntervalMs: number;
}

export interface HostProviderEntry {
  provider: Provider;
  tokenCommand?: TokenCommand;
}

export interface HostConfigDiagnostic {
  /** ID provider gặp sự cố; bỏ trống với sự cố ở cấp tệp. */
  providerId?: string;
  message: string;
}

export interface HostConfig {
  providers: HostProviderEntry[];
  diagnostics: HostConfigDiagnostic[];
}

/**
 * Cấu hình quyền đã chuyển sang tệp settings kiểu Claude Code (ADR 0061): `~/.cosmew/settings.json` và
 * `.cosmew/settings.json` / `settings.local.json` của dự án (vẫn đọc thư mục gốc cũ). Các khóa Codex của ADR 0053/0055
 * không còn được đọc; nếu phát hiện trong `config.toml` sẽ báo lại để tránh hiểu nhầm rằng chúng còn hiệu lực.
 */
export interface HostPermissionConfig {
  diagnostics: HostConfigDiagnostic[];
}

export interface HostAgentsLoadedConfig extends HostAgentsConfig {
  diagnostics: HostConfigDiagnostic[];
}

export interface HostModelRoutingConfig {
  smallModel?: string;
  compact?: string;
  title?: string;
  goalEvaluator?: string;
  imageModel?: string;
  imageFallback?: boolean;
  voiceModel?: string;
  voiceFallback?: boolean;
  diagnostics: HostConfigDiagnostic[];
}

export interface HostVoiceTomlConfig {
  enabled?: boolean;
  wire?: VoiceWireKind;
  baseURL?: string;
  envKey?: string;
  requiresAuth?: boolean;
  httpHeaders?: Record<string, string>;
  envHttpHeaders?: Record<string, string>;
  queryParams?: Record<string, string>;
  modelId?: string;
  language?: string;
  fallback?: boolean;
  command?: string;
  modelPath?: string;
  diagnostics: HostConfigDiagnostic[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]'].includes(host);

export class Invalid extends Error {
  constructor(
    message: string,
    readonly policyViolation = false,
  ) {
    super(message);
  }
}

export const fail = (message: string, policyViolation = false): never => {
  throw new Invalid(message, policyViolation);
};

export function defaultCatalogForProtocol(protocol: Provider['protocol']): Provider['catalog'] {
  if (protocol === 'anthropic') return 'anthropic';
  if (protocol === 'gemini') return 'gemini';
  if (protocol === 'bedrock') return 'bedrock';
  if (protocol === 'vertex' || protocol === 'vertex-anthropic') return 'manual';
  return 'openai';
}

export function defaultAuthForProtocol(protocol: Provider['protocol'], hasEnvKey: boolean): Provider['auth'] {
  if (protocol === 'bedrock') return hasEnvKey ? 'api-key' : 'aws-sigv4';
  if (protocol === 'vertex' || protocol === 'vertex-anthropic') return hasEnvKey ? 'api-key' : 'google-adc';
  return 'api-key';
}
