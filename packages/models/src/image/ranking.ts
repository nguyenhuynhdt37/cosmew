import type {Account, ImageModelCandidate, ImageWireKind, Provider} from '@cosmew/contracts';

const GEMINI_RE = /gemini.*image/i;
const IMAGEN_RE = /(?:^|\/)imagen[-_]/i;
const OPENAI_RE = /(?:^|\/)(?:gpt-image|dall-e)/i;
const XAI_RE = /(?:^|\/)grok-(?:2-image|imagine)/i;
const GATEWAY_RE = /(?:^|\/)(?:flux|ideogram|seedream|recraft|stable-diffusion|sdxl|sd3)/i;
const UNSUPPORTED_IMAGE_PROTOCOLS = new Set<Provider['protocol']>(['anthropic', 'bedrock', 'vertex-anthropic']);

const isGoogle = (p: Provider): boolean => p.protocol === 'gemini' || p.protocol === 'vertex';

/** Return true when `provider` uses a protocol capable of image generation (excludes Anthropic/Bedrock/Vertex-Anthropic). */
export function isImageSupportedProvider(provider: Provider): boolean {
  return !UNSUPPORTED_IMAGE_PROTOCOLS.has(provider.protocol);
}

/** Return true when `provider` targets OpenRouter (by provider ID or openrouter.ai host). */
export function isOpenRouter(provider: Provider): boolean {
  if (provider.id === 'openrouter') return true;
  try {
    const host = new URL(provider.baseURL).hostname.toLowerCase();
    return host === 'openrouter.ai' || host.endsWith('.openrouter.ai');
  } catch {
    return false;
  }
}

export const statusRank = (s: Account['status']): number => (s === 'valid' ? 2 : s === 'unvalidated' ? 1 : 0);
export const cmpText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const matchesScope = (a: {id: string; alias: string; providerId: string}, scope: string): boolean =>
  a.id === scope || a.alias === scope || a.providerId === scope;

/** Classify a known image model ID to the wire adapter supported by `provider`. */
export function inferImageWire(provider: Provider, modelId: string): ImageWireKind | null {
  if (!isImageSupportedProvider(provider)) return null;
  const google = isGoogle(provider);
  if (GEMINI_RE.test(modelId)) {
    if (google) return 'gemini-native';
    if (isOpenRouter(provider)) return 'chat-modalities';
    return provider.id !== 'openai' && provider.id !== 'chatgpt-api' && provider.protocol !== 'azure'
      ? 'openai-images'
      : null;
  }
  if (IMAGEN_RE.test(modelId)) return google ? 'gemini-imagen' : 'openai-images';
  if (google) return null;
  if (OPENAI_RE.test(modelId) || XAI_RE.test(modelId)) return 'openai-images';
  if (GATEWAY_RE.test(modelId)) {
    return isOpenRouter(provider) && /gemini/i.test(modelId) ? 'chat-modalities' : 'openai-images';
  }
  return null;
}

/** Classify an explicitly requested model ID for `provider`, falling back to its default image wire. */
export function inferExplicitImageWire(provider: Provider, modelId: string): ImageWireKind | null {
  const detected = inferImageWire(provider, modelId);
  if (detected || !isImageSupportedProvider(provider)) return detected;
  if (isGoogle(provider)) return /imagen/i.test(modelId) ? 'gemini-imagen' : 'gemini-native';
  if (isOpenRouter(provider)) return 'chat-modalities';
  return 'openai-images';
}

/** Compute deterministic 4-tier priority ranking `(tier, score)` for an image model on `provider`. */
export function scoreAndTier(provider: Provider, id: string): {tier: number; score: number} {
  if (isGoogle(provider)) {
    if (/gemini-[3-9][^/]*pro[^/]*image/i.test(id)) return {tier: 1, score: 100};
    if (/gemini-[3-9][^/]*image/i.test(id)) return {tier: 1, score: 98};
    if (/gemini-2\.5[^/]*image/i.test(id)) return {tier: 1, score: 96};
    if (GEMINI_RE.test(id)) return {tier: 1, score: 94};
    return {tier: 1, score: /(?:^|\/)imagen-[4-9]/i.test(id) ? 93 : 90};
  }
  if (provider.id === 'openai' || provider.id === 'chatgpt-api' || provider.protocol === 'azure') {
    if (/(?:^|\/)gpt-image-(?:1\.5|[2-9])/i.test(id)) return {tier: 2, score: 88};
    if (/(?:^|\/)gpt-image-1-mini/i.test(id)) return {tier: 2, score: 82};
    if (/(?:^|\/)gpt-image/i.test(id)) return {tier: 2, score: 84};
    return {tier: 2, score: /(?:^|\/)dall-e-3/i.test(id) ? 80 : 78};
  }
  if (provider.id === 'xai' || provider.family === 'xai') {
    if (/(?:^|\/)grok-imagine/i.test(id)) return {tier: 4, score: 62};
    return {tier: 4, score: /(?:^|\/)grok-2-image/i.test(id) ? 58 : 55};
  }
  if (GEMINI_RE.test(id)) return {tier: 3, score: 75};
  if (/(?:^|\/)gpt-image/i.test(id)) return {tier: 3, score: 72};
  if (IMAGEN_RE.test(id)) return {tier: 3, score: 70};
  return {tier: 3, score: GATEWAY_RE.test(id) ? 68 : 65};
}

/** Return official fallback image model presets for well-known providers when catalogs have no entries. */
export function officialPresetsFor(provider: Provider): readonly (readonly [string, string])[] {
  if (isGoogle(provider)) {
    return [
      ['gemini-2.5-flash-image', 'Gemini 2.5 Flash Image (Nano Banana)'],
      ['imagen-3.0-generate-002', 'Imagen 3.0'],
    ];
  }
  if (provider.id === 'openai') {
    return [
      ['gpt-image-1', 'GPT Image 1'],
      ['dall-e-3', 'DALL-E 3'],
    ];
  }
  if (provider.id === 'xai') return [['grok-2-image', 'Grok 2 Image']];
  if (provider.id === 'openrouter') return [['google/gemini-2.5-flash-image', 'Gemini 2.5 Flash Image (OpenRouter)']];
  return [];
}

/** Deterministic total-order comparator for ranked image generation candidates. */
export function compareCandidates(a: ImageModelCandidate, b: ImageModelCandidate): number {
  return (
    b.score - a.score ||
    a.tier - b.tier ||
    Number(b.catalogVerified) - Number(a.catalogVerified) ||
    statusRank(b.accountStatus) - statusRank(a.accountStatus) ||
    Number(b.activeAccount) - Number(a.activeAccount) ||
    cmpText(a.accountAlias, b.accountAlias) ||
    cmpText(a.modelId, b.modelId) ||
    cmpText(a.accountId, b.accountId)
  );
}
