import {z} from 'zod';
import {MAX_ATTACHMENT_BYTES, idSchema, modelIdSchema, type Selection} from '../core/primitives';

/** Trần cứng (20 MiB) cho dữ liệu âm thanh WAV gửi đi phiên âm qua IPC, HTTP và provider wire. */
export const MAX_VOICE_AUDIO_BYTES = MAX_ATTACHMENT_BYTES;

/** Thời lượng thu âm tối đa cho một lượt dictation (10 phút). */
export const MAX_VOICE_DURATION_MS = 10 * 60 * 1000;

/** Ngưỡng im lặng liên tục để tự động chốt lượt thu âm (60 giây). */
export const VOICE_SILENCE_AUTO_STOP_MS = 60 * 1000;

export const VOICE_MODES = ['hold', 'tap'] as const;
export type VoiceMode = (typeof VOICE_MODES)[number];
export const voiceModeSchema = z.enum(VOICE_MODES);

export const VOICE_WIRE_KINDS = ['openai-audio', 'gemini-audio', 'chat-audio', 'local-cli'] as const;
export type VoiceWireKind = (typeof VOICE_WIRE_KINDS)[number];
export const voiceWireKindSchema = z.enum(VOICE_WIRE_KINDS);

export const VOICE_CANDIDATE_KINDS = ['dedicated', 'account', 'local'] as const;
export type VoiceCandidateKind = (typeof VOICE_CANDIDATE_KINDS)[number];

export const VOICE_KEY_SOURCES = ['vault', 'env', 'account', 'none'] as const;
export type VoiceKeySource = (typeof VOICE_KEY_SOURCES)[number];

export const VOICE_SELECTION_SOURCES = [
  'explicit',
  'dedicated',
  'pinned',
  'config',
  'active-account',
  'priority-ranked',
  'local-offline',
] as const;
export type VoiceSelectionSource = (typeof VOICE_SELECTION_SOURCES)[number];

export const DEDICATED_VOICE_PRESET_IDS = ['groq', 'openai', 'gemini', 'custom-http', 'local-cli'] as const;
export type DedicatedVoicePresetId = (typeof DEDICATED_VOICE_PRESET_IDS)[number];
export const dedicatedVoicePresetIdSchema = z.enum(DEDICATED_VOICE_PRESET_IDS);

export const VOICE_LANGUAGE_RE = /^(?:auto|[a-z]{2,3}(?:-[A-Za-z]{2,4})?)$/;
export const voiceLanguageSchema = z.string().regex(VOICE_LANGUAGE_RE);

export interface DedicatedVoicePresetMeta {
  readonly id: DedicatedVoicePresetId;
  readonly label: string;
  readonly wire: VoiceWireKind;
  readonly defaultBaseURL: string;
  readonly defaultModel: string;
  readonly defaultEnvVar?: string;
  readonly requiresAuth: boolean;
}

export const DEDICATED_VOICE_PRESETS: readonly DedicatedVoicePresetMeta[] = [
  {
    id: 'groq',
    label: 'Groq Whisper Turbo',
    wire: 'openai-audio',
    defaultBaseURL: 'https://api.groq.com/openai/v1',
    defaultModel: 'whisper-large-v3-turbo',
    defaultEnvVar: 'GROQ_API_KEY',
    requiresAuth: true,
  },
  {
    id: 'openai',
    label: 'OpenAI Audio',
    wire: 'openai-audio',
    defaultBaseURL: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini-transcribe',
    defaultEnvVar: 'OPENAI_API_KEY',
    requiresAuth: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini Audio',
    wire: 'gemini-audio',
    defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    defaultEnvVar: 'GEMINI_API_KEY',
    requiresAuth: true,
  },
  {
    id: 'custom-http',
    label: 'Custom OpenAI-Compatible STT',
    wire: 'openai-audio',
    defaultBaseURL: 'http://127.0.0.1:8080/v1',
    defaultModel: 'whisper-large-v3-turbo',
    requiresAuth: false,
  },
  {
    id: 'local-cli',
    label: 'Local Offline Whisper CLI',
    wire: 'local-cli',
    defaultBaseURL: 'local://whisper',
    defaultModel: 'whisper-large-v3-turbo',
    requiresAuth: false,
  },
] as const;

export const voicePreferencesSchema = z.strictObject({
  enabled: z.boolean(),
  mode: voiceModeSchema,
  autoSubmit: z.boolean(),
  language: voiceLanguageSchema,
  deviceName: z.string().min(1).max(200).nullable(),
});
export type VoicePreferences = z.infer<typeof voicePreferencesSchema>;

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  enabled: false,
  mode: 'hold',
  autoSubmit: false,
  language: 'auto',
  deviceName: null,
};

/** Cấu hình endpoint Voice riêng biệt lưu ở cấp người dùng (tuyệt đối không lưu API key dạng chữ). */
export const dedicatedVoiceConfigSchema = z.strictObject({
  enabled: z.boolean(),
  preset: dedicatedVoicePresetIdSchema,
  wire: voiceWireKindSchema,
  baseURL: z.string().min(1).max(2048),
  modelId: modelIdSchema,
  requiresAuth: z.boolean(),
  envKey: z.string().min(1).max(128).optional(),
  command: z.string().min(1).max(512).optional(),
  modelPath: z.string().min(1).max(2048).optional(),
});
export type DedicatedVoiceConfig = z.infer<typeof dedicatedVoiceConfigSchema>;

export interface DedicatedVoiceStatus {
  readonly enabled: boolean;
  readonly preset: DedicatedVoicePresetId;
  readonly label: string;
  readonly wire: VoiceWireKind;
  readonly baseURL: string;
  readonly modelId: string;
  readonly requiresAuth: boolean;
  readonly envKey?: string;
  readonly keySource: VoiceKeySource;
  readonly hasVaultKey: boolean;
  readonly hasEnvKey: boolean;
  readonly fromConfigToml: boolean;
}

export const voiceModelCandidateSchema = z.strictObject({
  id: z.string().min(1).max(320),
  kind: z.enum(VOICE_CANDIDATE_KINDS),
  accountId: z.string().uuid().optional(),
  accountAlias: z.string().min(1).max(100),
  accountStatus: z.enum(['unvalidated', 'valid', 'invalid', 'logged-out']).optional(),
  providerId: idSchema,
  providerName: z.string().min(1).max(100),
  modelId: modelIdSchema,
  modelName: z.string().min(1).max(300),
  wire: voiceWireKindSchema,
  keySource: z.enum(VOICE_KEY_SOURCES),
  tier: z.number().int().min(1).max(5),
  score: z.number().int().min(0).max(250),
  activeAccount: z.boolean(),
  pinned: z.boolean(),
  configuredDefault: z.boolean(),
  catalogVerified: z.boolean(),
});
export type VoiceModelCandidate = z.infer<typeof voiceModelCandidateSchema>;

export type VoicePinnedTarget = {kind: 'account'; selection: Selection} | {kind: 'dedicated'} | {kind: 'local'};

/** Bản chụp trạng thái Voice an toàn cho TUI, Remote IPC và Web Companion (0 bí mật thô). */
export interface VoiceStatus {
  readonly preferences: VoicePreferences;
  readonly dedicated: DedicatedVoiceStatus | null;
  readonly pinned: VoicePinnedTarget | null;
  readonly configuredModel: string | null;
  readonly fallbackEnabled: boolean;
  readonly resolved: {
    readonly candidate: VoiceModelCandidate;
    readonly source: VoiceSelectionSource;
  } | null;
  readonly candidates: readonly VoiceModelCandidate[];
  readonly localAvailable?: boolean;
  readonly notice?: string;
}

export function emptyVoiceStatus(): VoiceStatus {
  return {
    preferences: {...DEFAULT_VOICE_PREFERENCES},
    dedicated: null,
    pinned: null,
    configuredModel: null,
    fallbackEnabled: false,
    resolved: null,
    candidates: [],
  };
}

export interface DedicatedVoicePatch {
  readonly enabled?: boolean;
  readonly preset: DedicatedVoicePresetId;
  readonly wire?: VoiceWireKind;
  readonly baseURL?: string;
  readonly modelId?: string;
  readonly requiresAuth?: boolean;
  readonly envKey?: string | null;
  readonly apiKey?: string;
  readonly clearApiKey?: boolean;
  readonly command?: string | null;
  readonly modelPath?: string | null;
}

export interface VoiceConfigPatch {
  readonly preferences?: Partial<VoicePreferences>;
  readonly pinned?: VoicePinnedTarget | null;
  readonly dedicated?: DedicatedVoicePatch | null;
}

export interface VoiceTranscriptionRequest {
  readonly audio: Uint8Array;
  readonly mimeType?: 'audio/wav';
  readonly language?: string;
  readonly vocabularyHint?: string;
  /** Ghi đè tường minh tùy chọn (`candidate.id`, `modelId`, hoặc `aliasOrProvider:modelId`). */
  readonly model?: string;
  readonly account?: string;
}

export interface VoiceTranscriptionResult {
  readonly text: string;
  readonly language?: string;
  readonly durationMs?: number;
  readonly latencyMs: number;
  readonly candidate: VoiceModelCandidate;
  readonly source: VoiceSelectionSource;
}

export interface VoiceTestResult {
  readonly ok: boolean;
  readonly candidateLabel: string;
  readonly wire: VoiceWireKind;
  readonly endpoint: string;
  readonly keySource: VoiceKeySource;
  readonly latencyMs: number;
  readonly message: string;
}

export interface VoiceTranscriptionPort {
  status(): VoiceStatus;
  update(patch: VoiceConfigPatch): Promise<VoiceStatus>;
  test(target?: string, signal?: AbortSignal): Promise<VoiceTestResult>;
  transcribe(request: VoiceTranscriptionRequest, signal?: AbortSignal): Promise<VoiceTranscriptionResult>;
}

/** Kiểm tra magic byte RIFF/WAVE hợp lệ và không rỗng trước khi gửi audio lên wire. */
export function isValidWavBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44 || bytes.byteLength > MAX_VOICE_AUDIO_BYTES) return false;
  return (
    bytes[0] === 0x52 && // 'R'
    bytes[1] === 0x49 && // 'I'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x46 && // 'F'
    bytes[8] === 0x57 && // 'W'
    bytes[9] === 0x41 && // 'A'
    bytes[10] === 0x56 && // 'V'
    bytes[11] === 0x45 // 'E'
  );
}

export function isVoiceLanguage(value: unknown): value is string {
  return typeof value === 'string' && VOICE_LANGUAGE_RE.test(value.trim());
}

export function isVoiceMode(value: unknown): value is VoiceMode {
  return typeof value === 'string' && (VOICE_MODES as readonly string[]).includes(value);
}

export function isDedicatedVoicePresetId(value: unknown): value is DedicatedVoicePresetId {
  return typeof value === 'string' && (DEDICATED_VOICE_PRESET_IDS as readonly string[]).includes(value);
}
