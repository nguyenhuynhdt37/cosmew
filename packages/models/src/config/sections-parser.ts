import {
  BUILTIN_SUBAGENT_TYPES,
  DEFAULT_AGENT_MAX_DEPTH,
  DEFAULT_AGENT_MAX_THREADS,
  modelIdSchema,
  type HostAgentRoleConfig,
} from '@cosmew/contracts';
import {
  isRecord,
  type HostAgentsLoadedConfig,
  type HostConfigDiagnostic,
  type HostModelRoutingConfig,
  type HostPermissionConfig,
} from './types';

const REMOVED_PERMISSION_KEYS: Record<string, string> = {
  sandbox_mode: 'use sandbox.enabled in settings.json',
  approval_policy: 'use permissions.defaultMode in settings.json',
  sandbox_workspace_write: 'use sandbox.network.allowedDomains in settings.json',
};

export function loadHostPermissions(parsed: unknown): HostPermissionConfig {
  const result: HostPermissionConfig = {diagnostics: []};
  if (!isRecord(parsed)) return result;
  for (const [key, replacement] of Object.entries(REMOVED_PERMISSION_KEYS))
    if (parsed[key] !== undefined)
      result.diagnostics.push({message: `${key} is no longer supported and is ignored (ADR 0061): ${replacement}`});
  return result;
}

const AGENT_TOP_FIELDS = new Set([
  'enabled',
  'max_threads',
  'max_concurrent_threads_per_session',
  'max_depth',
  'model',
  'default_model',
  'default_subagent_model',
  'reasoning_effort',
  'default_reasoning_effort',
  'default_subagent_reasoning_effort',
  'max_child_tokens',
  'max_child_duration_ms',
  'max_child_cost_usd',
]);

const AGENT_ROLE_FIELDS = new Set([
  'model',
  'reasoning_effort',
  'model_reasoning_effort',
  'description',
  'developer_instructions',
]);

const VALID_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const VALID_ROLE_NAMES = new Set<string>([...BUILTIN_SUBAGENT_TYPES, 'explorer', 'default']);

function parseAgentRoleConfig(
  roleName: string,
  rawRole: Record<string, unknown>,
  diagnostics: HostConfigDiagnostic[],
): HostAgentRoleConfig {
  const role: HostAgentRoleConfig = {};
  for (const [roleKey, roleVal] of Object.entries(rawRole)) {
    if (!AGENT_ROLE_FIELDS.has(roleKey)) {
      diagnostics.push({message: `agents.${roleName}.${roleKey} is not a supported role field.`});
      continue;
    }
    if (roleKey === 'model') {
      if (typeof roleVal === 'string' && modelIdSchema.safeParse(roleVal.trim()).success) {
        role.model = roleVal.trim();
      } else {
        diagnostics.push({message: `agents.${roleName}.model must be a valid model id.`});
      }
      continue;
    }
    if (roleKey === 'reasoning_effort' || roleKey === 'model_reasoning_effort') {
      if (typeof roleVal === 'string' && VALID_REASONING_EFFORTS.has(roleVal.trim().toLowerCase())) {
        role.reasoningEffort = roleVal.trim().toLowerCase();
      } else {
        diagnostics.push({message: `agents.${roleName}.${roleKey} must be a valid reasoning effort.`});
      }
      continue;
    }
    if (roleKey === 'description') {
      if (typeof roleVal === 'string' && roleVal.trim().length > 0 && roleVal.trim().length <= 1000) {
        role.description = roleVal.trim();
      } else {
        diagnostics.push({message: `agents.${roleName}.description must be a string <= 1000 chars.`});
      }
      continue;
    }
    if (roleKey === 'developer_instructions') {
      if (typeof roleVal === 'string' && roleVal.trim().length > 0 && roleVal.trim().length <= 8000) {
        role.developerInstructions = roleVal.trim();
      } else {
        diagnostics.push({message: `agents.${roleName}.developer_instructions must be a string <= 8000 chars.`});
      }
    }
  }
  return role;
}

/**
 * Cấu hình subagent trong `~/.cosmew/config.toml` (`[agents]` và `[agents.<role>]`, Wave 2 S5).
 * Bộ phân tích thuần: giá trị không hợp lệ phát cảnh báo chẩn đoán và fallback về mặc định Codex (`max_threads = 6`, `max_depth = 1`).
 */
export function loadHostAgents(parsed: unknown): HostAgentsLoadedConfig {
  const result: HostAgentsLoadedConfig = {
    enabled: true,
    maxThreads: DEFAULT_AGENT_MAX_THREADS,
    maxDepth: DEFAULT_AGENT_MAX_DEPTH,
    roles: {},
    diagnostics: [],
  };
  if (!isRecord(parsed) || parsed.agents === undefined) return result;
  const agents = parsed.agents;
  if (!isRecord(agents)) {
    result.diagnostics.push({message: 'agents must be a table; using defaults.'});
    return result;
  }

  if (agents.enabled !== undefined) {
    if (typeof agents.enabled === 'boolean') result.enabled = agents.enabled;
    else result.diagnostics.push({message: 'agents.enabled must be true or false; using true.'});
  }

  const rawMaxThreads = agents.max_threads ?? agents.max_concurrent_threads_per_session;
  if (rawMaxThreads !== undefined) {
    if (
      typeof rawMaxThreads === 'number' &&
      Number.isSafeInteger(rawMaxThreads) &&
      rawMaxThreads >= 1 &&
      rawMaxThreads <= 64
    ) {
      result.maxThreads = rawMaxThreads;
    } else {
      result.diagnostics.push({
        message: `agents.max_threads must be an integer between 1 and 64; using ${DEFAULT_AGENT_MAX_THREADS}.`,
      });
    }
  }

  if (agents.max_depth !== undefined) {
    if (
      typeof agents.max_depth === 'number' &&
      Number.isSafeInteger(agents.max_depth) &&
      agents.max_depth >= 1 &&
      agents.max_depth <= 8
    ) {
      result.maxDepth = agents.max_depth;
    } else {
      result.diagnostics.push({
        message: `agents.max_depth must be an integer between 1 and 8; using ${DEFAULT_AGENT_MAX_DEPTH}.`,
      });
    }
  }

  const childLimit = (key: string, max: number, integer: boolean): number | undefined => {
    const raw = agents[key];
    if (raw === undefined) return undefined;
    if (
      typeof raw === 'number' &&
      Number.isFinite(raw) &&
      raw > 0 &&
      raw <= max &&
      (!integer || Number.isSafeInteger(raw))
    )
      return raw;
    result.diagnostics.push({
      message: `agents.${key} must be ${integer ? 'an integer' : 'a number'} greater than 0 and at most ${max}; no per-child limit.`,
    });
    return undefined;
  };
  const maxChildTokens = childLimit('max_child_tokens', 1_000_000_000, true);
  if (maxChildTokens !== undefined) result.maxChildTokens = maxChildTokens;
  const maxChildDurationMs = childLimit('max_child_duration_ms', 86_400_000, true);
  if (maxChildDurationMs !== undefined) result.maxChildDurationMs = Math.max(1000, maxChildDurationMs);
  const maxChildCostUSD = childLimit('max_child_cost_usd', 1000, false);
  if (maxChildCostUSD !== undefined) result.maxChildCostUSD = maxChildCostUSD;

  const rawDefaultModel = agents.default_model ?? agents.default_subagent_model ?? agents.model;
  if (rawDefaultModel !== undefined) {
    if (typeof rawDefaultModel === 'string' && modelIdSchema.safeParse(rawDefaultModel.trim()).success) {
      result.defaultModel = rawDefaultModel.trim();
    } else {
      result.diagnostics.push({message: 'agents.default_model must be a valid model id.'});
    }
  }

  const rawDefaultEffort =
    agents.default_reasoning_effort ?? agents.default_subagent_reasoning_effort ?? agents.reasoning_effort;
  if (rawDefaultEffort !== undefined) {
    if (typeof rawDefaultEffort === 'string' && VALID_REASONING_EFFORTS.has(rawDefaultEffort.trim().toLowerCase())) {
      result.defaultReasoningEffort = rawDefaultEffort.trim().toLowerCase();
    } else {
      result.diagnostics.push({
        message: 'agents.reasoning_effort must be one of none, minimal, low, medium, high, xhigh, max.',
      });
    }
  }

  for (const [key, value] of Object.entries(agents)) {
    if (AGENT_TOP_FIELDS.has(key)) continue;
    if (!isRecord(value) || !VALID_ROLE_NAMES.has(key.toLowerCase())) {
      result.diagnostics.push({message: `agents.${key} is not a recognized field or role table.`});
      continue;
    }
    result.roles[key.toLowerCase()] = parseAgentRoleConfig(key, value, result.diagnostics);
  }

  return result;
}

const MODEL_ROUTING_FIELDS = new Set([
  'small_model',
  'compact',
  'title',
  'goal_evaluator',
  'image_model',
  'image_fallback',
  'voice_model',
  'voice_fallback',
]);
const IMAGE_MODEL_SCOPE_RE = /^[^\x00-\x1f\x7f]{1,100}$/;

function isValidImageModelConfig(raw: string): boolean {
  const colon = raw.indexOf(':');
  if (colon === -1) return modelIdSchema.safeParse(raw).success;
  if (colon === 0 || colon === raw.length - 1) return false;
  const prefix = raw.slice(0, colon);
  const modelId = raw.slice(colon + 1);
  return IMAGE_MODEL_SCOPE_RE.test(prefix) && modelIdSchema.safeParse(modelId).success;
}

/**
 * Định tuyến model theo vai trò ở cấp người dùng trong `~/.cosmew/config.toml` (`[model_routing]`, ADR 0188, ADR 0200).
 * Phản chiếu `small_model` và định tuyến vai trò của OpenCode bằng khóa TOML kiểu Codex
 * (`small_model`, `compact`, `title`, `goal_evaluator`, `image_model`, `image_fallback`).
 * Bộ phân tích thuần: giá trị sai hoặc khóa lạ chỉ phát chẩn đoán và bỏ qua mà không làm hỏng bước tải cấu hình.
 */
export function loadHostModelRouting(parsed: unknown): HostModelRoutingConfig {
  const result: HostModelRoutingConfig = {diagnostics: []};
  if (!isRecord(parsed) || parsed.model_routing === undefined) return result;
  const table = parsed.model_routing;
  if (!isRecord(table)) {
    result.diagnostics.push({message: 'model_routing must be a table; ignoring model routing settings.'});
    return result;
  }

  for (const [key, value] of Object.entries(table)) {
    if (!MODEL_ROUTING_FIELDS.has(key)) {
      result.diagnostics.push({message: `model_routing.${key} is not a supported field.`});
      continue;
    }
    if (key === 'image_fallback') {
      if (typeof value === 'boolean') result.imageFallback = value;
      else result.diagnostics.push({message: 'model_routing.image_fallback must be true or false; using false.'});
      continue;
    }
    if (key === 'voice_fallback') {
      if (typeof value === 'boolean') result.voiceFallback = value;
      else result.diagnostics.push({message: 'model_routing.voice_fallback must be true or false; using false.'});
      continue;
    }
    if (typeof value !== 'string') {
      result.diagnostics.push({message: `model_routing.${key} must be a valid model id.`});
      continue;
    }
    const modelId = value.trim();
    const valid =
      key === 'image_model' || key === 'voice_model'
        ? isValidImageModelConfig(modelId)
        : modelIdSchema.safeParse(modelId).success;
    if (!valid) {
      result.diagnostics.push({message: `model_routing.${key} must be a valid model id.`});
      continue;
    }
    if (key === 'small_model') result.smallModel = modelId;
    else if (key === 'compact') result.compact = modelId;
    else if (key === 'title') result.title = modelId;
    else if (key === 'goal_evaluator') result.goalEvaluator = modelId;
    else if (key === 'image_model') result.imageModel = modelId;
    else if (key === 'voice_model') result.voiceModel = modelId;
  }

  return result;
}
