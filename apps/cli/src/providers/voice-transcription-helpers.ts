import {createHash} from 'node:crypto';
import {
  CosmewError,
  DEDICATED_VOICE_PRESETS,
  DEFAULT_VOICE_PREFERENCES,
  dedicatedVoiceConfigSchema,
  isVoiceLanguage,
  isVoiceMode,
  modelIdSchema,
  selectionSchema,
  type DedicatedVoiceConfig,
  type DedicatedVoicePatch,
  type DedicatedVoicePresetId,
  type DedicatedVoiceStatus,
  type Selection,
  type SettingsStore,
  type VoiceKeySource,
  type VoicePreferences,
} from '@cosmew/contracts';
import {
  inferDefaultVoiceModelForWire,
  isVoiceSupportedProvider,
  validateBaseURL,
  type DedicatedVoiceEndpointInput,
  type HostVoiceTomlConfig,
} from '@cosmew/models';
import type {Redactor} from '@cosmew/security';

const VAULT_KEY_NAMESPACE = 'cosmew-voice-v1:';
const MAX_API_KEY_LENGTH = 4096;

/** Khóa vault UUID v4 tất định cho từng preset Dedicated Voice API, khớp chuẩn `credentialRefSchema`. */
export function voiceVaultKey(preset: DedicatedVoicePresetId): string {
  const hash = createHash('sha256').update(`${VAULT_KEY_NAMESPACE}${preset}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export interface StoredUserVoiceSettings {
  preferences: VoicePreferences;
  pinnedKind?: 'dedicated' | 'local' | null;
  dedicated?: DedicatedVoiceConfig | null;
}

export interface VoicePreferenceStore {
  readVoiceSettings(): StoredUserVoiceSettings;
  writeVoiceSettings(next: StoredUserVoiceSettings): void;
  notices?(): readonly string[];
}

export function invalidVoiceInput(message: string): CosmewError {
  const err = new CosmewError('INVALID_INPUT');
  err.message = message;
  return err;
}

export function validateVoiceSecretKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_API_KEY_LENGTH || /[\r\n\0]/.test(trimmed)) {
    throw invalidVoiceInput('Voice API key must be a non-empty single-line string (at most 4096 characters).');
  }
  return trimmed;
}

export function parseStoredUserVoiceSettings(raw: unknown): StoredUserVoiceSettings {
  const base: StoredUserVoiceSettings = {
    preferences: {...DEFAULT_VOICE_PREFERENCES},
    pinnedKind: null,
    dedicated: null,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.enabled === 'boolean') base.preferences.enabled = rec.enabled;
  if (isVoiceMode(rec.mode)) base.preferences.mode = rec.mode;
  if (typeof rec.autoSubmit === 'boolean') base.preferences.autoSubmit = rec.autoSubmit;
  if (isVoiceLanguage(rec.language)) base.preferences.language = rec.language.trim();
  if (typeof rec.deviceName === 'string' && rec.deviceName.trim().length > 0 && rec.deviceName.trim().length <= 200) {
    base.preferences.deviceName = rec.deviceName.trim();
  }
  if (rec.pinnedKind === 'dedicated' || rec.pinnedKind === 'local') base.pinnedKind = rec.pinnedKind;
  if (rec.dedicated && typeof rec.dedicated === 'object') {
    const parsed = dedicatedVoiceConfigSchema.safeParse(rec.dedicated);
    if (parsed.success) base.dedicated = parsed.data;
  }
  return base;
}

export function serializeStoredUserVoiceSettings(next: StoredUserVoiceSettings): Record<string, unknown> {
  return {
    enabled: next.preferences.enabled,
    mode: next.preferences.mode,
    autoSubmit: next.preferences.autoSubmit,
    language: next.preferences.language,
    deviceName: next.preferences.deviceName,
    ...(next.pinnedKind ? {pinnedKind: next.pinnedKind} : {}),
    ...(next.dedicated ? {dedicated: next.dedicated} : {}),
  };
}

export function createScopedVoiceSettings(
  settings: SettingsStore,
  getActiveAccountId?: () => string | null,
): SettingsStore {
  if (!getActiveAccountId) return settings;
  return {
    read: () => {
      const state = settings.read();
      let sessionAccountId: string | null = null;
      try {
        sessionAccountId = getActiveAccountId();
      } catch {
        sessionAccountId = null;
      }
      if (!sessionAccountId || sessionAccountId === state.activeAccountId) return state;
      const eligible = state.accounts.some(
        a => a.id === sessionAccountId && a.status !== 'logged-out' && a.status !== 'invalid',
      );
      return eligible ? {...state, activeAccountId: sessionAccountId} : state;
    },
    update: change => settings.update(change),
  };
}

export function buildDedicatedFromPatch(
  prev: DedicatedVoiceConfig | null | undefined,
  patch: DedicatedVoicePatch,
): DedicatedVoiceConfig {
  const presetMeta = DEDICATED_VOICE_PRESETS.find(item => item.id === patch.preset);
  if (!presetMeta) throw invalidVoiceInput(`Unsupported dedicated voice preset "${patch.preset}".`);
  const samePreset = prev?.preset === patch.preset ? prev : undefined;
  const wire = patch.wire ?? samePreset?.wire ?? presetMeta.wire;
  const rawBase = patch.baseURL?.trim() || samePreset?.baseURL || presetMeta.defaultBaseURL;
  const baseURL = wire === 'local-cli' ? 'local://whisper' : validateBaseURL(rawBase, 'voice.base_url');
  const modelId = (patch.modelId?.trim() || samePreset?.modelId || presetMeta.defaultModel).trim();
  if (!modelIdSchema.safeParse(modelId).success) throw invalidVoiceInput(`Invalid voice model ID "${modelId}".`);
  const envKey =
    patch.envKey === null
      ? undefined
      : (patch.envKey?.trim() || samePreset?.envKey || presetMeta.defaultEnvVar)?.trim() || undefined;
  const requiresAuth =
    wire === 'local-cli' ? false : (patch.requiresAuth ?? samePreset?.requiresAuth ?? presetMeta.requiresAuth);
  const command =
    patch.command === null ? undefined : (patch.command?.trim() || samePreset?.command)?.trim() || undefined;
  const modelPath =
    patch.modelPath === null ? undefined : (patch.modelPath?.trim() || samePreset?.modelPath)?.trim() || undefined;
  return dedicatedVoiceConfigSchema.parse({
    enabled: patch.enabled ?? true,
    preset: patch.preset,
    wire,
    baseURL,
    modelId,
    requiresAuth,
    ...(envKey ? {envKey} : {}),
    ...(command ? {command} : {}),
    ...(modelPath ? {modelPath} : {}),
  });
}

export function resolveDedicatedVoiceEndpoint(params: {
  stored: StoredUserVoiceSettings;
  voiceToml: Omit<HostVoiceTomlConfig, 'diagnostics'>;
  vaultKeys: ReadonlyMap<DedicatedVoicePresetId, string>;
  env: Record<string, string | undefined>;
  redactor: Redactor;
}): DedicatedVoiceEndpointInput | null {
  const {stored, voiceToml, vaultKeys, env, redactor} = params;
  const hasToml = Boolean(voiceToml.baseURL || voiceToml.wire || voiceToml.command || voiceToml.envKey);
  const cfg: DedicatedVoiceConfig | null = stored.dedicated
    ? stored.dedicated
    : hasToml
      ? {
          enabled: voiceToml.enabled ?? true,
          preset:
            voiceToml.wire === 'local-cli' ? 'local-cli' : voiceToml.wire === 'gemini-audio' ? 'gemini' : 'custom-http',
          wire: voiceToml.wire ?? 'openai-audio',
          baseURL:
            voiceToml.baseURL ?? (voiceToml.wire === 'local-cli' ? 'local://whisper' : 'https://api.openai.com/v1'),
          modelId: voiceToml.modelId ?? inferDefaultVoiceModelForWire(voiceToml.wire ?? 'openai-audio'),
          requiresAuth: voiceToml.requiresAuth ?? voiceToml.wire !== 'local-cli',
          ...(voiceToml.envKey ? {envKey: voiceToml.envKey} : {}),
          ...(voiceToml.command ? {command: voiceToml.command} : {}),
          ...(voiceToml.modelPath ? {modelPath: voiceToml.modelPath} : {}),
        }
      : null;
  if (!cfg) return null;

  const meta = DEDICATED_VOICE_PRESETS.find(item => item.id === cfg.preset);
  const vaultSecret = vaultKeys.get(cfg.preset);
  const envVarName = cfg.envKey ?? meta?.defaultEnvVar;
  const envSecret = envVarName ? env[envVarName]?.trim() || undefined : undefined;
  if (envSecret) redactor.register(envSecret);
  const apiKey = vaultSecret ?? envSecret;
  const keySource: VoiceKeySource = vaultSecret ? 'vault' : envSecret ? 'env' : 'none';

  const status: DedicatedVoiceStatus = {
    enabled: cfg.enabled,
    preset: cfg.preset,
    label: meta?.label ?? cfg.preset,
    wire: cfg.wire,
    baseURL: cfg.baseURL,
    modelId: cfg.modelId,
    requiresAuth: cfg.requiresAuth,
    ...(envVarName ? {envKey: envVarName} : {}),
    keySource,
    hasVaultKey: Boolean(vaultSecret),
    hasEnvKey: Boolean(envSecret),
    fromConfigToml: !stored.dedicated && hasToml,
  };

  return {
    status,
    ...(apiKey ? {apiKey} : {}),
    ...(voiceToml.httpHeaders ? {httpHeaders: voiceToml.httpHeaders} : {}),
    ...(voiceToml.envHttpHeaders ? {envHttpHeaders: voiceToml.envHttpHeaders} : {}),
    ...(voiceToml.queryParams ? {queryParams: voiceToml.queryParams} : {}),
    env,
  };
}

export function applyAccountVoicePin(store: SettingsStore, selection: Selection | null): void {
  if (selection === null) {
    store.update(s => {
      s.voiceSelection = null;
    });
    return;
  }
  const parsed = selectionSchema.safeParse(selection);
  if (!parsed.success) throw invalidVoiceInput('Voice account selection requires a valid accountId and modelId.');
  store.update(next => {
    const acc = next.accounts.find(a => a.id === parsed.data.accountId);
    if (!acc) throw invalidVoiceInput(`Account "${parsed.data.accountId}" was not found.`);
    if (acc.status === 'logged-out' || acc.status === 'invalid') {
      throw invalidVoiceInput(
        `Account "${acc.alias}" is ${acc.status} and cannot be selected for voice transcription.`,
      );
    }
    const prov = next.providers.find(p => p.id === acc.providerId);
    if (!prov || !isVoiceSupportedProvider(prov)) {
      throw invalidVoiceInput(`Provider "${prov?.name ?? acc.providerId}" does not support voice transcription.`);
    }
    next.voiceSelection = {accountId: acc.id, modelId: parsed.data.modelId};
  });
}
