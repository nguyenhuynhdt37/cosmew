import {
  FutrynError,
  MAX_ATTACHMENT_BYTES,
  type ImageAspectRatio,
  type ImageGenerationRequest,
  type ImageMimeType,
  type ImageModelCandidate,
  type ImageWireKind,
  type Provider,
} from '@cosmew/contracts';
import {normalizeError, statusError} from '../transport/errors';
import {applyRefreshedAuthHeaders} from '../wire/auth-fetch';
import type {ImageWireCallInput, ImageWireOutput} from './types';

export const MAX_IMAGE_GENERATION_BYTES = MAX_ATTACHMENT_BYTES;

const DATA_URL_IMAGE_RE = /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*;base64,([\s\S]+)$/i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIG = [0xff, 0xd8, 0xff] as const;
const RIFF_SIG = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIG = [0x57, 0x45, 0x42, 0x50] as const;
const GIF87_SIG = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89_SIG = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const nonEmpty = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const hasSig = (bytes: Uint8Array, offset: number, sig: readonly number[]): boolean =>
  bytes.length >= offset + sig.length && sig.every((byte, i) => bytes[offset + i] === byte);

/** Verify real image magic bytes (PNG, JPEG, WebP, GIF); returns null for non-image payloads. */
export function sniffImageBytes(bytes: Uint8Array): ImageMimeType | null {
  if (hasSig(bytes, 0, PNG_SIG)) return 'image/png';
  if (hasSig(bytes, 0, JPEG_SIG)) return 'image/jpeg';
  if (bytes.length >= 12 && hasSig(bytes, 0, RIFF_SIG) && hasSig(bytes, 8, WEBP_SIG)) return 'image/webp';
  if (hasSig(bytes, 0, GIF87_SIG) || hasSig(bytes, 0, GIF89_SIG)) return 'image/gif';
  return null;
}

function decodeBase64Image(raw: string, maxBytes: number): {bytes: Uint8Array; mimeType: ImageMimeType} {
  const cleaned = raw.replace(/\s+/g, '').replaceAll('-', '+').replaceAll('_', '/');
  if (!cleaned || !BASE64_RE.test(cleaned)) throw new FutrynError('PROTOCOL');
  if (Math.ceil((cleaned.length * 3) / 4) > maxBytes + 4) throw new FutrynError('PROTOCOL');
  const bytes = Uint8Array.from(Buffer.from(cleaned, 'base64'));
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) throw new FutrynError('PROTOCOL');
  const mimeType = sniffImageBytes(bytes);
  if (!mimeType) throw new FutrynError('PROTOCOL');
  return {bytes, mimeType};
}

function decodeDataUrlImage(raw: string, maxBytes: number): {bytes: Uint8Array; mimeType: ImageMimeType} | null {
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
    if (aspectRatio === '16:9' || aspectRatio === '3:2' || aspectRatio === '4:3' || aspectRatio === '21:9') {
      return '1536x1024';
    }
    return '1024x1536';
  }
  if (aspectRatio === '16:9' || aspectRatio === '21:9') return '1792x1024';
  if (aspectRatio === '9:16') return '1024x1792';
  if (aspectRatio === '3:2' || aspectRatio === '4:3') return isDallE3 ? '1792x1024' : '1536x1024';
  return isDallE3 ? '1024x1792' : '1024x1536';
}

function openAIImagesUrl(provider: Provider, modelId: string): string {
  const baseURL = provider.baseURL.replace(/\/$/, '');
  if (provider.protocol === 'azure' && provider.azure?.useDeploymentBasedUrls) {
    const path = new URL(baseURL).pathname.replace(/\/$/, '').toLowerCase();
    if (path.endsWith('/openai')) return `${baseURL}/deployments/${encodeURIComponent(modelId)}/images/generations`;
    if (!path.endsWith('/openai/v1')) {
      return `${baseURL}/openai/deployments/${encodeURIComponent(modelId)}/images/generations`;
    }
  }
  return `${baseURL}/images/generations`;
}

function buildWireRequest(
  provider: Provider,
  candidate: ImageModelCandidate,
  request: ImageGenerationRequest,
): {url: string; body: Record<string, unknown>} {
  const baseURL = provider.baseURL.replace(/\/$/, '');
  const bareModel = candidate.modelId.replace(/^models\//, '');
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
      (request.aspectRatio ? mapAspectRatioToOpenAISize(request.aspectRatio, candidate.modelId) : undefined);
    const isGptImage = /(?:^|\/)gpt-image/i.test(candidate.modelId);
    return {
      url: openAIImagesUrl(provider, candidate.modelId),
      body: {
        model: candidate.modelId,
        prompt: request.prompt,
        n: 1,
        ...(size ? {size} : {}),
        ...(request.quality ? {quality: request.quality} : {}),
        ...(!isGptImage ? {response_format: 'b64_json'} : {}),
      },
    };
  }
  return {
    url: `${baseURL}/chat/completions`,
    body: {
      model: candidate.modelId,
      messages: [{role: 'user', content: request.prompt}],
      modalities: ['image', 'text'],
      ...(request.aspectRatio ? {image_config: {aspect_ratio: request.aspectRatio}} : {}),
    },
  };
}

function parseGeminiNative(payload: unknown, maxBytes: number): ImageWireOutput {
  const candidates = Array.isArray(asRecord(payload)?.candidates) ? (asRecord(payload)!.candidates as unknown[]) : [];
  let image: {bytes: Uint8Array; mimeType: ImageMimeType} | null = null;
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
  if (!image) throw new FutrynError('PROTOCOL');
  return {...image, ...(texts.length ? {revisedPrompt: texts.join('\n')} : {})};
}

function parseGeminiImagen(payload: unknown, maxBytes: number): ImageWireOutput {
  const predictions = asRecord(payload)?.predictions;
  if (Array.isArray(predictions)) {
    for (const item of predictions) {
      const rec = asRecord(item);
      const raw = nonEmpty(rec?.bytesBase64Encoded);
      if (!raw) continue;
      const revisedPrompt = nonEmpty(rec?.prompt);
      return {...decodeBase64Image(raw, maxBytes), ...(revisedPrompt ? {revisedPrompt} : {})};
    }
  }
  throw new FutrynError('PROTOCOL');
}

function parseOpenAIImages(payload: unknown, maxBytes: number): ImageWireOutput {
  const items = asRecord(payload)?.data;
  const first = Array.isArray(items) ? asRecord(items[0]) : null;
  const b64 = nonEmpty(first?.b64_json);
  // Refuse URL-only responses to prevent SSRF fetches to arbitrary external hosts.
  if (!b64) throw new FutrynError('PROTOCOL');
  const revisedPrompt = nonEmpty(first?.revised_prompt);
  return {...decodeBase64Image(b64, maxBytes), ...(revisedPrompt ? {revisedPrompt} : {})};
}

function extractChatImageItem(item: unknown, maxBytes: number): {bytes: Uint8Array; mimeType: ImageMimeType} | null {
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

function parseChatModalities(payload: unknown, maxBytes: number): ImageWireOutput {
  const choices = asRecord(payload)?.choices;
  const message = Array.isArray(choices) ? asRecord(asRecord(choices[0])?.message) : null;
  if (!message) throw new FutrynError('PROTOCOL');

  let image: {bytes: Uint8Array; mimeType: ImageMimeType} | null = null;
  const texts: string[] = [];

  if (Array.isArray(message.images)) {
    for (const entry of message.images) {
      image = extractChatImageItem(entry, maxBytes);
      if (image) break;
    }
  }
  if (typeof message.content === 'string') {
    const trimmed = message.content.trim();
    if (!image && trimmed.toLowerCase().startsWith('data:image/')) image = decodeDataUrlImage(trimmed, maxBytes);
    else if (trimmed) texts.push(trimmed);
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      const rec = asRecord(part);
      if (!rec) continue;
      if (!image) image = extractChatImageItem(rec, maxBytes);
      const text = nonEmpty(rec.text);
      if (text) texts.push(text);
    }
  }
  if (!image) throw new FutrynError('PROTOCOL');
  return {...image, ...(texts.length ? {revisedPrompt: texts.join('\n')} : {})};
}

function parseWireResponse(wire: ImageWireKind, payload: unknown, maxBytes: number): ImageWireOutput {
  if (wire === 'gemini-native') return parseGeminiNative(payload, maxBytes);
  if (wire === 'gemini-imagen') return parseGeminiImagen(payload, maxBytes);
  if (wire === 'openai-images') return parseOpenAIImages(payload, maxBytes);
  return parseChatModalities(payload, maxBytes);
}

/** Execute one image generation request over `ProviderTransport` with bounded response size and magic-byte verification. */
export async function invokeImageWire(input: ImageWireCallInput): Promise<ImageWireOutput> {
  const {transport, candidate, request, signal} = input;
  const maxBytes = input.maxBytes ?? MAX_IMAGE_GENERATION_BYTES;
  const {url, body} = buildWireRequest(transport.provider, candidate, request);
  const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(transport.provider.timeoutMs)]);

  let authRefreshed = false;
  for (;;) {
    try {
      const key = await transport.credential(combined);
      const headers = new Headers({'content-type': 'application/json', accept: 'application/json'});
      applyRefreshedAuthHeaders(headers, transport.provider, key);
      const response = await transport.request(
        url,
        {method: 'POST', headers, body: JSON.stringify(body), signal: combined},
        maxBytes,
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw statusError(response.status, response.headers.get('retry-after'));
      }
      return parseWireResponse(candidate.wire, await response.json(), maxBytes);
    } catch (error) {
      const safe = normalizeError(error, combined, transport.sanitizeErrorText);
      if (safe.code === 'AUTH' && !authRefreshed && transport.canInvalidateCredential() && !combined.aborted) {
        authRefreshed = true;
        transport.invalidateCredential();
        continue;
      }
      throw safe;
    }
  }
}
