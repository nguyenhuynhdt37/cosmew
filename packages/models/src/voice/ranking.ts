import type {Account, Provider, VoiceModelCandidate, VoiceWireKind} from '@cosmew/contracts';

const STT_OPENAI_MODEL_RE = /(?:^|\/)(?:gpt-4o(?:-mini)?-transcribe|whisper(?:-[a-z0-9._-]+)?|distil-whisper)/i;
const STT_GEMINI_MODEL_RE = /(?:^|\/)gemini-(?:2\.0|2\.5|[3-9])[^/]*(?:flash|pro)/i;
const STT_CHAT_AUDIO_MODEL_RE =
  /(?:^|\/)(?:gpt-4o(?:-mini)?-audio(?:-preview)?|voxtral(?:-[a-z0-9._-]+)?|qwen(?:2(?:\.5)?-audio|-omni)(?:-[a-z0-9._-]+)?|gemini-(?:2\.0|2\.5|3(?:\.1)?|4)[a-z0-9.-]*(?:flash|pro|neon|argon|carbon|hydrogen)[a-z0-9.-]*)$/i;
const EXCLUDED_AUDIO_MODEL_RE = /(?:image|embedding|tts|thinking|gemini-3\.[5-9])/i;
const UNSUPPORTED_VOICE_PROTOCOLS = new Set<Provider['protocol']>(['anthropic', 'bedrock', 'vertex-anthropic']);
const NON_STT_BUILTIN_PROVIDERS = new Set(['anthropic', 'deepseek', 'xai', 'openrouter', 'chatgpt-api']);

export const isEligibleAccount = (a: Account): boolean => a.status !== 'logged-out' && a.status !== 'invalid';
export const isGoogleProvider = (p: Provider): boolean => p.protocol === 'gemini' || p.protocol === 'vertex';
const statusRank = (s?: Account['status']): number => (s === 'valid' ? 2 : s === 'unvalidated' ? 1 : 0);
const cmpText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function isGroqProvider(provider: Provider): boolean {
  if (provider.id === 'groq') return true;
  try {
    const host = new URL(provider.baseURL).hostname.toLowerCase();
    return host === 'api.groq.com' || host.endsWith('.groq.com');
  } catch {
    return false;
  }
}

export function isVoiceSupportedProvider(provider: Provider): boolean {
  if (UNSUPPORTED_VOICE_PROTOCOLS.has(provider.protocol)) return false;
  if (provider.id === 'chatgpt-api' && provider.auth === 'oauth') return false;
  return true;
}

export function inferVoiceWire(provider: Provider, modelId: string): VoiceWireKind | null {
  if (!isVoiceSupportedProvider(provider)) return null;
  if (isGoogleProvider(provider)) {
    return STT_GEMINI_MODEL_RE.test(modelId) && !EXCLUDED_AUDIO_MODEL_RE.test(modelId) ? 'gemini-audio' : null;
  }
  if (STT_OPENAI_MODEL_RE.test(modelId)) return 'openai-audio';
  if (
    (provider.protocol === 'chat' || provider.protocol === 'azure') &&
    !EXCLUDED_AUDIO_MODEL_RE.test(modelId) &&
    STT_CHAT_AUDIO_MODEL_RE.test(modelId)
  ) {
    return 'chat-audio';
  }
  return null;
}

export function inferExplicitVoiceWire(provider: Provider, modelId: string): VoiceWireKind | null {
  const detected = inferVoiceWire(provider, modelId);
  if (detected || !isVoiceSupportedProvider(provider)) return detected;
  if (isGoogleProvider(provider)) return 'gemini-audio';
  if (provider.protocol === 'chat' && /(?:gemini|audio|voxtral|omni)/i.test(modelId)) return 'chat-audio';
  return 'openai-audio';
}

function scoreChatAudioModel(modelId: string): {tier: number; score: number} {
  const heavyEffort = /-(?:xhigh|high|medium)\b/i.test(modelId);
  const lowEffort = /-low\b/i.test(modelId);
  const aliasScoped = /^ag\//i.test(modelId);
  if (/(?:gpt-4o-mini-audio|voxtral)/i.test(modelId)) return {tier: 3, score: 179};
  if (/gpt-4o-audio/i.test(modelId)) return {tier: 3, score: 175};
  if (/gemini-(?:2\.5|3(?:\.1)?)-flash-lite/i.test(modelId) && !heavyEffort) {
    return {tier: 3, score: aliasScoped ? 174 : 180};
  }
  if (/gemini-(?:2\.5|3)-flash(?!-lite)/i.test(modelId) && !heavyEffort) {
    return {tier: 3, score: aliasScoped ? 172 : 178};
  }
  if (/flash/i.test(modelId) && !heavyEffort) {
    return {tier: 3, score: aliasScoped ? 170 : 176};
  }
  if (lowEffort) return {tier: 3, score: 165};
  if (heavyEffort) return {tier: 3, score: 158};
  return {tier: 3, score: 162};
}

export function scoreAccountVoiceModel(
  provider: Provider,
  modelId: string,
  wire: VoiceWireKind,
): {tier: number; score: number} {
  if (wire === 'chat-audio') return scoreChatAudioModel(modelId);
  if (isGroqProvider(provider)) {
    if (/whisper-large-v3-turbo/i.test(modelId)) return {tier: 2, score: 188};
    return {tier: 2, score: 180};
  }
  if (provider.id === 'openai' || provider.protocol === 'azure') {
    if (/gpt-4o-mini-transcribe/i.test(modelId)) return {tier: 2, score: 186};
    if (/gpt-4o-transcribe/i.test(modelId)) return {tier: 2, score: 184};
    return {tier: 2, score: 168};
  }
  if (isGoogleProvider(provider)) {
    if (/gemini-2\.5-flash(?!-lite|-image)/i.test(modelId)) return {tier: 3, score: 176};
    if (/flash/i.test(modelId)) return {tier: 3, score: 172};
    return {tier: 3, score: 166};
  }
  return {tier: 3, score: /turbo|transcribe/i.test(modelId) ? 174 : 164};
}

export function officialVoicePresetsFor(provider: Provider): readonly (readonly [string, string])[] {
  if (NON_STT_BUILTIN_PROVIDERS.has(provider.id)) return [];
  if (isGroqProvider(provider)) {
    return [
      ['whisper-large-v3-turbo', 'Whisper Large v3 Turbo (Groq)'],
      ['whisper-large-v3', 'Whisper Large v3 (Groq)'],
    ];
  }
  if (provider.id === 'openai') {
    return [
      ['gpt-4o-mini-transcribe', 'GPT-4o Mini Transcribe'],
      ['gpt-4o-transcribe', 'GPT-4o Transcribe'],
      ['whisper-1', 'Whisper v2'],
    ];
  }
  if (isGoogleProvider(provider)) {
    return [['gemini-2.5-flash', 'Gemini 2.5 Flash (Audio Transcription)']];
  }
  return [];
}

export function compareVoiceCandidates(a: VoiceModelCandidate, b: VoiceModelCandidate): number {
  return (
    b.score - a.score ||
    a.tier - b.tier ||
    Number(b.activeAccount) - Number(a.activeAccount) ||
    Number(b.catalogVerified) - Number(a.catalogVerified) ||
    statusRank(b.accountStatus) - statusRank(a.accountStatus) ||
    cmpText(a.accountAlias, b.accountAlias) ||
    cmpText(a.modelId, b.modelId) ||
    cmpText(a.id, b.id)
  );
}
