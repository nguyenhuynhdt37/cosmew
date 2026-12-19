import {envNameSchema, headerNameSchema, isVoiceLanguage, modelIdSchema, type VoiceWireKind} from '@cosmew/contracts';
import {validateBaseURL} from './cloud-parser';
import {Invalid, isRecord, loopback, type HostConfigDiagnostic, type HostVoiceTomlConfig} from './types';

const REFUSED_VOICE_SECRET_FIELDS = new Set([
  'api_key',
  'token',
  'bearer_token',
  'experimental_bearer_token',
  'secret',
]);

const ALLOWED_VOICE_FIELDS = new Set([
  'enabled',
  'wire_api',
  'base_url',
  'env_key',
  'requires_auth',
  'http_headers',
  'env_http_headers',
  'query_params',
  'model',
  'language',
  'fallback',
  'command',
  'model_path',
]);

function parseVoiceWire(raw: unknown): VoiceWireKind | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'openai' || normalized === 'openai-audio' || normalized === 'openai-compatible') {
    return 'openai-audio';
  }
  if (normalized === 'gemini' || normalized === 'gemini-audio' || normalized === 'google') {
    return 'gemini-audio';
  }
  if (normalized === 'chat' || normalized === 'chat-audio' || normalized === 'chat-completions') {
    return 'chat-audio';
  }
  if (normalized === 'local' || normalized === 'local-cli' || normalized === 'whisper-cpp') {
    return 'local-cli';
  }
  return null;
}

function parseStringMap(
  raw: unknown,
  field: string,
  validateValue: (key: string, val: string) => string | null,
  diagnostics: HostConfigDiagnostic[],
): Record<string, string> | undefined {
  if (!isRecord(raw)) {
    diagnostics.push({message: `voice.${field} must be a table of strings.`});
    return undefined;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string' || /[\r\n\0]/.test(v)) {
      diagnostics.push({message: `voice.${field}.${k} must be a single-line string.`});
      continue;
    }
    const err = validateValue(k, v.trim());
    if (err) {
      diagnostics.push({message: err});
      continue;
    }
    out[k] = v.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Phân tích bảng `[voice]` trong `~/.cosmew/config.toml` (cấu hình endpoint STT riêng cấp người dùng, ADR 0203).
 * Từ chối tuyệt đối mọi trường lưu token dạng chữ (`api_key`, `bearer_token`...); chỉ nhận `env_key` hoặc OS keyring.
 */
export function loadHostVoiceConfig(parsed: unknown): HostVoiceTomlConfig {
  const result: HostVoiceTomlConfig = {diagnostics: []};
  if (!isRecord(parsed) || parsed.voice === undefined) return result;
  const table = parsed.voice;
  if (!isRecord(table)) {
    result.diagnostics.push({message: 'voice must be a table; ignoring [voice] settings.'});
    return result;
  }

  for (const [key, value] of Object.entries(table)) {
    if (REFUSED_VOICE_SECRET_FIELDS.has(key)) {
      result.diagnostics.push({
        message: `voice.${key} is refused: plaintext tokens are never stored in config.toml; use voice.env_key or /voice setup (OS keyring).`,
      });
      continue;
    }
    if (!ALLOWED_VOICE_FIELDS.has(key)) {
      result.diagnostics.push({message: `voice.${key} is not a supported field.`});
      continue;
    }
    if (key === 'enabled') {
      if (typeof value === 'boolean') result.enabled = value;
      else result.diagnostics.push({message: 'voice.enabled must be true or false.'});
    } else if (key === 'fallback') {
      if (typeof value === 'boolean') result.fallback = value;
      else result.diagnostics.push({message: 'voice.fallback must be true or false.'});
    } else if (key === 'requires_auth') {
      if (typeof value === 'boolean') result.requiresAuth = value;
      else result.diagnostics.push({message: 'voice.requires_auth must be true or false.'});
    } else if (key === 'wire_api') {
      const wire = parseVoiceWire(value);
      if (wire) result.wire = wire;
      else result.diagnostics.push({message: 'voice.wire_api must be "openai", "gemini", or "local".'});
    } else if (key === 'base_url') {
      try {
        result.baseURL = validateBaseURL(value, 'voice.base_url');
      } catch (err) {
        result.diagnostics.push({message: err instanceof Invalid ? err.message : 'voice.base_url is invalid.'});
      }
    } else if (key === 'env_key') {
      if (typeof value === 'string' && envNameSchema.safeParse(value.trim()).success) {
        result.envKey = value.trim();
      } else {
        result.diagnostics.push({message: 'voice.env_key must be a valid environment variable name.'});
      }
    } else if (key === 'model') {
      if (typeof value === 'string' && modelIdSchema.safeParse(value.trim()).success) {
        result.modelId = value.trim();
      } else {
        result.diagnostics.push({message: 'voice.model must be a valid model id.'});
      }
    } else if (key === 'language') {
      if (typeof value === 'string' && isVoiceLanguage(value.trim())) {
        result.language = value.trim();
      } else {
        result.diagnostics.push({message: 'voice.language must be "auto" or an ISO language tag (e.g. "vi", "en").'});
      }
    } else if (key === 'command') {
      if (
        typeof value === 'string' &&
        value.trim().length > 0 &&
        value.trim().length <= 512 &&
        !/[\r\n\0]/.test(value)
      ) {
        result.command = value.trim();
      } else {
        result.diagnostics.push({message: 'voice.command must be a non-empty single-line executable name or path.'});
      }
    } else if (key === 'model_path') {
      if (
        typeof value === 'string' &&
        value.trim().length > 0 &&
        value.trim().length <= 2048 &&
        !/[\r\n\0]/.test(value)
      ) {
        result.modelPath = value.trim();
      } else {
        result.diagnostics.push({message: 'voice.model_path must be a non-empty file path.'});
      }
    } else if (key === 'http_headers') {
      result.httpHeaders = parseStringMap(
        value,
        'http_headers',
        k => {
          if (!headerNameSchema.safeParse(k).success) return `voice.http_headers.${k} is not a valid header name.`;
          if (/^(?:authorization|x-api-key|x-goog-api-key|api-key)$/i.test(k)) {
            return `voice.http_headers.${k} is refused: never embed auth credentials in http_headers; use env_http_headers or env_key.`;
          }
          return null;
        },
        result.diagnostics,
      );
    } else if (key === 'env_http_headers') {
      result.envHttpHeaders = parseStringMap(
        value,
        'env_http_headers',
        (k, v) =>
          !headerNameSchema.safeParse(k).success
            ? `voice.env_http_headers.${k} is not a valid header name.`
            : !envNameSchema.safeParse(v).success
              ? `voice.env_http_headers.${k} must reference a valid environment variable name.`
              : null,
        result.diagnostics,
      );
    } else if (key === 'query_params') {
      result.queryParams = parseStringMap(
        value,
        'query_params',
        k =>
          /^(?:key|api_key|token|access_token)$/i.test(k)
            ? `voice.query_params.${k} is refused: credentials must not appear in URL query parameters.`
            : !/^[A-Za-z0-9._-]{1,64}$/.test(k)
              ? `voice.query_params.${k} is not a valid query parameter name.`
              : null,
        result.diagnostics,
      );
    }
  }

  if (result.wire === undefined && (result.baseURL || result.modelId || result.command)) {
    result.wire = result.command ? 'local-cli' : 'openai-audio';
  }
  if (result.requiresAuth === undefined && result.baseURL) {
    try {
      const host = new URL(result.baseURL).hostname;
      result.requiresAuth = result.envKey ? true : !loopback(host);
    } catch {
      result.requiresAuth = true;
    }
  }
  return result;
}
