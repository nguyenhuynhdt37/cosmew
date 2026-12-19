import type {
  Account,
  DedicatedVoiceStatus,
  ModelInfo,
  Provider,
  SettingsStore,
  VoiceModelCandidate,
  VoicePinnedTarget,
  VoicePreferences,
  VoiceSelectionSource,
  VoiceTranscriptionRequest,
  VoiceWireKind,
} from '@cosmew/contracts';
import type {ProviderTransport} from '../transport/main';

export interface VoiceCatalogAccountEntry {
  accountId: string;
  providerFingerprint?: string;
  models: readonly ModelInfo[];
}

export interface LocalVoiceBackendInfo {
  available: boolean;
  binaryName?: string;
  modelId?: string;
}

export interface DedicatedVoiceEndpointInput {
  status: DedicatedVoiceStatus;
  apiKey?: string;
  httpHeaders?: Record<string, string>;
  envHttpHeaders?: Record<string, string>;
  queryParams?: Record<string, string>;
  env?: Record<string, string | undefined>;
}

export interface VoiceCatalogSnapshot {
  providers: readonly Provider[];
  accounts: readonly Account[];
  catalogs: readonly VoiceCatalogAccountEntry[];
  activeAccountId: string | null;
  pinned: VoicePinnedTarget | null;
  configuredModel?: string | null;
  dedicated?: DedicatedVoiceStatus | null;
  localBackend?: LocalVoiceBackendInfo | null;
}

export interface ResolvedVoiceCandidate {
  candidate: VoiceModelCandidate;
  source: VoiceSelectionSource;
}

export interface VoiceModelSpec {
  raw: string;
  scope?: string;
  modelId: string;
}

export interface VoiceWireOutput {
  text: string;
  language?: string;
  durationMs?: number;
}

export interface VoiceAccountWireCallInput {
  transport: ProviderTransport;
  candidate: VoiceModelCandidate;
  request: VoiceTranscriptionRequest;
  signal?: AbortSignal;
}

export interface VoiceDedicatedWireCallInput {
  dedicated: DedicatedVoiceEndpointInput;
  candidate: VoiceModelCandidate;
  request: VoiceTranscriptionRequest;
  fetchImpl?: typeof fetch;
  sanitizeErrorText?: (text: string) => string;
  signal?: AbortSignal;
}

export interface LocalVoiceWireCallInput {
  candidate: VoiceModelCandidate;
  request: VoiceTranscriptionRequest;
  command?: string;
  modelPath?: string;
  signal?: AbortSignal;
}

export interface VoiceTranscriptionRouterOptions {
  store: SettingsStore;
  transport: (account: Account) => ProviderTransport;
  readPreferences?: () => VoicePreferences;
  readDedicated?: () => DedicatedVoiceEndpointInput | null;
  readPinned?: () => VoicePinnedTarget | null;
  readLocalBackend?: () => LocalVoiceBackendInfo | null;
  routing?: () => {voiceModel?: string; voiceFallback?: boolean};
  fetchImpl?: typeof fetch;
  sanitizeErrorText?: (text: string) => string;
  invokeAccountWire?: (input: VoiceAccountWireCallInput) => Promise<VoiceWireOutput>;
  invokeDedicatedWire?: (input: VoiceDedicatedWireCallInput) => Promise<VoiceWireOutput>;
  invokeLocalWire?: (input: LocalVoiceWireCallInput) => Promise<VoiceWireOutput>;
}

export function candidateVoiceId(kind: 'dedicated' | 'local' | 'account', modelId: string, accountId?: string): string {
  if (kind === 'dedicated') return `dedicated:${modelId}`;
  if (kind === 'local') return `local:${modelId}`;
  return `account:${accountId}:${modelId}`;
}

export function inferDefaultVoiceModelForWire(wire: VoiceWireKind): string {
  if (wire === 'gemini-audio') return 'gemini-2.5-flash';
  if (wire === 'local-cli') return 'whisper-large-v3-turbo';
  return 'gpt-4o-mini-transcribe';
}
