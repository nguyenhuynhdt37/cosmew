import {
  CosmewError,
  MAX_IMAGE_GENERATION_BYTES,
  ProviderBillingError,
  sniffImageMimeType,
  type ImageAspectRatio,
  type ImageGenerationRequest,
  type ImageMimeType,
  type ImageModelCandidate,
  type ImageQuality,
  type ImageWireKind,
  type Provider,
} from '@cosmew/contracts';
import {billingMarker} from '../transport/errors';
import type {ImageWireOutput} from './types';

export {MAX_IMAGE_GENERATION_BYTES};

/** Verify real image magic bytes (PNG, JPEG, WebP, GIF); alias of `@cosmew/contracts` `sniffImageMimeType`. */
export const sniffImageBytes = sniffImageMimeType;

type DecodedImage = {bytes: Uint8Array; mimeType: ImageMimeType};

const DATA_URL_IMAGE_RE = /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,([\s\S]+)$/i;
const MARKDOWN_DATA_URL_IMAGE_RE = /!\[[^\]]*\]\(\s*(data:image\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,[^)]+)\)/gi;
const INLINE_DATA_URL_IMAGE_RE = /data:image\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,[A-Za-z0-9+/=_-]+/gi;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const RATE_LIMIT_RE = /\b(?:rate[- ]?limit(?:ed|s)?|too many requests|quota exceeded|resource[- ]?exhausted|429)\b/i;

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

function protocolError(message?: string): CosmewError {
  const err = new CosmewError('PROTOCOL');
  if (message) err.message = message;
  return err;
}

function tryExtract<T>(fn: () => T | null): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

function sanitizeSnippet(raw: string, sanitize?: (text: string) => string): string {
  const cleaned = (sanitize ? sanitize(raw) : raw)
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/https?:\/\/[^\s<>"'`]+/gi, url => url.replace(/[?#].*$/, '').replace(/^(https?:\/\/)[^/]*@/i, '$1'))
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 200 ? `${cleaned.slice(0, 199).trimEnd()}…` : cleaned;
}

/** Decode base64 image payload with strict padding validation, zero-copy view, size cap, and magic-byte verification. */
export function decodeBase64Image(raw: string, maxBytes: number): DecodedImage {
  const cleaned = raw.replace(/\s+/g, '').replaceAll('-', '+').replaceAll('_', '/');
  if (!cleaned || !BASE64_RE.test(cleaned)) throw new CosmewError('PROTOCOL');
  if (cleaned.length % 4 === 1 || (cleaned.includes('=') && cleaned.length % 4 !== 0))
    throw new CosmewError('PROTOCOL');
  if (Math.ceil((cleaned.length * 3) / 4) > maxBytes + 4) throw new CosmewError('PROTOCOL');
  const buf = Buffer.from(cleaned, 'base64');
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) throw new CosmewError('PROTOCOL');
  const mimeType = sniffImageMimeType(bytes);
  if (!mimeType) throw new CosmewError('PROTOCOL');
  return {bytes, mimeType};
}

function decodeDataUrlImage(raw: string, maxBytes: number): DecodedImage | null {
  // Never fetch external http(s) URLs (SSRF invariant): only inline base64 data URLs are accepted.
  const match = DATA_URL_IMAGE_RE.exec(raw.trim());
  return match?.[1] ? decodeBase64Image(match[1], maxBytes) : null;
}

/** Map a canonical aspect ratio to an OpenAI-compatible image size string for the target model. */
export function mapAspectRatioToOpenAISize(aspectRatio: ImageAspectRatio, modelId: string): string {
  const isGptImage = /(?:^|\/)gpt-image/i.test(modelId);
  const isDallE3 = /(?:^|\/)dall-e-3/i.test(modelId);
  if (aspectRatio === '1:1' || /(?:^|\/)dall-e-2/i.test(modelId)) return '1024x1024';
  if (isGptImage) {
    return aspectRatio === '16:9' || aspectRatio === '3:2' || aspectRatio === '4:3' || aspectRatio === '21:9'
      ? '1536x1024'
      : '1024x1536';
  }
  if (aspectRatio === '16:9' || aspectRatio === '21:9') return '1792x1024';
  if (aspectRatio === '9:16') return '1024x1792';
  if (aspectRatio === '3:2' || aspectRatio === '4:3') return isDallE3 ? '1792x1024' : '1536x1024';
  return isDallE3 ? '1024x1792' : '1024x1536';
}

/** Map canonical image quality (`standard` | `high`) to the provider/model-specific OpenAI Images `quality` value. */
export function mapOpenAIImageQuality(
  quality: ImageQuality | undefined,
  _provider: Provider,
  modelId: string,
): 'medium' | 'high' | 'standard' | 'hd' | undefined {
  if (!quality) return undefined;
  if (/(?:^|\/)gpt-image/i.test(modelId)) return quality === 'high' ? 'high' : 'medium';
  if (/(?:^|\/)dall-e-3/i.test(modelId)) return quality === 'high' ? 'hd' : 'standard';
  return undefined;
}

function assertSafeModelPath(modelId: string): string {
  const trimmed = modelId.trim();
  const unsafe =
    !trimmed ||
    /[\x00-\x1f\x7f\\?#%]/.test(trimmed) ||
    trimmed.split('/').some(seg => !seg || seg === '.' || seg === '..');
  if (unsafe) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = 'Image model ID contains unsafe URL characters or path segments.';
    throw err;
  }
  return trimmed;
}

function openAIImagesUrl(provider: Provider, modelId: string): string {
  const safeModel = assertSafeModelPath(modelId);
  const baseURL = provider.baseURL.replace(/\/$/, '');
  if (provider.protocol === 'azure' && provider.azure?.useDeploymentBasedUrls) {
    const path = new URL(baseURL).pathname.replace(/\/$/, '').toLowerCase();
    const dep = encodeURIComponent(safeModel);
    if (path.endsWith('/openai')) return `${baseURL}/deployments/${dep}/images/generations`;
    if (!path.endsWith('/openai/v1')) return `${baseURL}/openai/deployments/${dep}/images/generations`;
  }
  return `${baseURL}/images/generations`;
}

/** Build the pure HTTP request URL and JSON body for one image wire adapter call. */
export function buildWireRequest(
  provider: Provider,
  candidate: ImageModelCandidate,
  request: ImageGenerationRequest,
): {url: string; body: Record<string, unknown>} {
  const baseURL = provider.baseURL.replace(/\/$/, '');
  const safeModelId = assertSafeModelPath(candidate.modelId);
  const bareModel = assertSafeModelPath(safeModelId.replace(/^models\//, ''));
  if (candidate.wire === 'gemini-native') {
    return {
      url: `${baseURL}/models/${encodeURIComponent(bareModel)}:generateContent`,
      body: {
        contents: [{role: 'user', parts: [{text: request.prompt}]}],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
          ...(request.aspectRatio ? {imageConfig: {aspectRatio: request.aspectRatio}} : {}),
        },
      },
    };
  }
  if (candidate.wire === 'gemini-imagen') {
    return {
      url: `${baseURL}/models/${encodeURIComponent(bareModel)}:predict`,
      body: {
        instances: [{prompt: request.prompt}],
        parameters: {sampleCount: 1, ...(request.aspectRatio ? {aspectRatio: request.aspectRatio} : {})},
      },
    };
  }
  if (candidate.wire === 'openai-images') {
    const size =
      request.size?.trim() ||
      (request.aspectRatio ? mapAspectRatioToOpenAISize(request.aspectRatio, safeModelId) : undefined);
    const quality = mapOpenAIImageQuality(request.quality, provider, safeModelId);
    const isGptImage = /(?:^|\/)gpt-image/i.test(safeModelId);
    return {
      url: openAIImagesUrl(provider, safeModelId),
      body: {
        model: safeModelId,
        prompt: request.prompt,
        n: 1,
        ...(size ? {size} : {}),
        ...(quality ? {quality} : {}),
        ...(!isGptImage ? {response_format: 'b64_json'} : {}),
      },
    };
  }
  return {
    url: `${baseURL}/chat/completions`,
    body: {
      model: safeModelId,
      messages: [{role: 'user', content: request.prompt}],
      modalities: ['image', 'text'],
      ...(request.aspectRatio ? {image_config: {aspect_ratio: request.aspectRatio}} : {}),
    },
  };
}

function throwIfPayloadError(payload: unknown, sanitize?: (text: string) => string): void {
  const errObj = asRecord(asRecord(payload)?.error);
  if (!errObj) return;
  const message = nonEmpty(errObj.message) ?? nonEmpty(errObj.detail) ?? '';
  const code = nonEmpty(errObj.code) ?? nonEmpty(errObj.status) ?? nonEmpty(errObj.type) ?? '';
  const normalized = [code, message].filter(Boolean).join(' ').replaceAll('_', ' ');
  const safeHint = message ? sanitizeSnippet(message, sanitize) : code ? sanitizeSnippet(code, sanitize) : undefined;
  if (billingMarker.test(normalized)) throw new ProviderBillingError(safeHint);
  if (RATE_LIMIT_RE.test(normalized) || errObj.code === 429 || errObj.status === 429) {
    const err = new CosmewError('RATE_LIMIT', true);
    if (safeHint) err.message = `${err.message} Provider says: ${safeHint}`;
    throw err;
  }
  throw protocolError(
    safeHint ? `Provider returned an error payload: ${safeHint}` : 'Provider returned an error payload.',
  );
}

function parseGeminiNative(payload: unknown, maxBytes: number): ImageWireOutput {
  const root = asRecord(payload);
  const candidates = Array.isArray(root?.candidates) ? root.candidates : [];
  let image: DecodedImage | null = null;
  const texts: string[] = [];
  for (const item of candidates) {
    const parts = asRecord(asRecord(item)?.content)?.parts;
    if (!Array.isArray(parts)) continue;
    for (const rawPart of parts) {
      const part = asRecord(rawPart);
      if (!part) continue;
      const inline = asRecord(part.inlineData) ?? asRecord(part.inline_data);
      const data = nonEmpty(inline?.data);
      if (!image && data) image = decodeBase64Image(data, maxBytes);
      const text = nonEmpty(part.text);
      if (text) texts.push(text);
    }
    if (image) break;
  }
  if (!image) {
    const block = nonEmpty(asRecord(root?.promptFeedback)?.blockReason);
    if (block) throw protocolError(`Provider blocked image generation (blockReason: ${sanitizeSnippet(block)}).`);
    const finish = nonEmpty(asRecord(candidates[0])?.finishReason);
    if (finish) throw protocolError(`Provider returned no image (finishReason: ${sanitizeSnippet(finish)}).`);
    throw protocolError('Provider returned no image data in Gemini response.');
  }
  return {...image, ...(texts.length ? {revisedPrompt: texts.join('\n')} : {})};
}

function parseGeminiImagen(payload: unknown, maxBytes: number): ImageWireOutput {
  const predictions = asRecord(payload)?.predictions;
  for (const item of Array.isArray(predictions) ? predictions : []) {
    const rec = asRecord(item);
    const raw = nonEmpty(rec?.bytesBase64Encoded);
    if (!raw) continue;
    const revisedPrompt = nonEmpty(rec?.prompt);
    return {...decodeBase64Image(raw, maxBytes), ...(revisedPrompt ? {revisedPrompt} : {})};
  }
  throw protocolError('Provider returned no image predictions.');
}

function parseOpenAIImages(payload: unknown, maxBytes: number): ImageWireOutput {
  const items = asRecord(payload)?.data;
  if (!Array.isArray(items)) throw protocolError('Provider returned no image data array.');
  let sawUrlOnly = false;
  for (const entry of items) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const b64 = nonEmpty(rec.b64_json);
    if (b64) {
      const isDataUrl = b64.toLowerCase().startsWith('data:image/');
      const decoded = isDataUrl ? decodeDataUrlImage(b64, maxBytes) : decodeBase64Image(b64, maxBytes);
      if (!decoded) throw protocolError('Provider returned an invalid image data URL in b64_json.');
      const revisedPrompt = nonEmpty(rec.revised_prompt);
      return {...decoded, ...(revisedPrompt ? {revisedPrompt} : {})};
    }
    if (nonEmpty(rec.url)) sawUrlOnly = true;
  }
  if (sawUrlOnly) throw protocolError('Provider returned URL-only image output, which is blocked for SSRF safety.');
  throw protocolError('Provider returned no base64 image output.');
}

function extractChatImageItem(item: unknown, maxBytes: number): DecodedImage | null {
  const rec = asRecord(item);
  if (!rec) return null;
  const imageUrlField = rec.image_url ?? rec.imageUrl;
  const urlString =
    typeof imageUrlField === 'string' ? imageUrlField : (nonEmpty(asRecord(imageUrlField)?.url) ?? nonEmpty(rec.url));
  if (urlString) return decodeDataUrlImage(urlString, maxBytes);
  const inline = asRecord(rec.inline_data) ?? asRecord(rec.inlineData);
  const inlineData = nonEmpty(inline?.data) ?? nonEmpty(rec.b64_json);
  return inlineData ? decodeBase64Image(inlineData, maxBytes) : null;
}

function extractChatTextAndImage(
  rawText: string,
  maxBytes: number,
  needImage: boolean,
): {image: DecodedImage | null; cleanText?: string} {
  const trimmed = rawText.trim();
  if (!trimmed) return {image: null};
  if (trimmed.toLowerCase().startsWith('data:image/')) {
    return {image: needImage ? tryExtract(() => decodeDataUrlImage(trimmed, maxBytes)) : null};
  }
  let image: DecodedImage | null = null;
  if (needImage) {
    for (const match of trimmed.matchAll(MARKDOWN_DATA_URL_IMAGE_RE)) {
      if (match[1]) image = tryExtract(() => decodeDataUrlImage(match[1]!, maxBytes));
      if (image) break;
    }
  }
  const stripped = trimmed.replace(MARKDOWN_DATA_URL_IMAGE_RE, '').replace(INLINE_DATA_URL_IMAGE_RE, '').trim();
  return {image, ...(stripped ? {cleanText: stripped} : {})};
}

function parseChatModalities(payload: unknown, maxBytes: number): ImageWireOutput {
  const choices = asRecord(payload)?.choices;
  const message = Array.isArray(choices) ? asRecord(asRecord(choices[0])?.message) : null;
  if (!message) throw protocolError('Provider returned no chat message.');

  let image: DecodedImage | null = null;
  const texts: string[] = [];
  const consumeText = (raw: string) => {
    const parsed = extractChatTextAndImage(raw, maxBytes, !image);
    if (!image && parsed.image) image = parsed.image;
    if (parsed.cleanText) texts.push(parsed.cleanText);
  };

  if (Array.isArray(message.images)) {
    for (const entry of message.images) {
      image = tryExtract(() => extractChatImageItem(entry, maxBytes));
      if (image) break;
    }
  }
  if (typeof message.content === 'string') {
    consumeText(message.content);
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      const rec = asRecord(part);
      if (!rec) continue;
      if (!image) image = tryExtract(() => extractChatImageItem(rec, maxBytes));
      const text = nonEmpty(rec.text);
      if (text) consumeText(text);
    }
  }
  if (!image) throw protocolError('Provider returned no inline image in chat response.');
  return {...image, ...(texts.length ? {revisedPrompt: texts.join('\n')} : {})};
}

/** Parse and validate a decoded JSON response from one of the 4 image generation wire protocols. */
export function parseWireResponse(
  wire: ImageWireKind,
  payload: unknown,
  maxBytes: number,
  sanitizeErrorText?: (text: string) => string,
): ImageWireOutput {
  throwIfPayloadError(payload, sanitizeErrorText);
  if (wire === 'gemini-native') return parseGeminiNative(payload, maxBytes);
  if (wire === 'gemini-imagen') return parseGeminiImagen(payload, maxBytes);
  if (wire === 'openai-images') return parseOpenAIImages(payload, maxBytes);
  return parseChatModalities(payload, maxBytes);
}
