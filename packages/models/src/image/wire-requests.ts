import {
  CosmewError,
  MAX_IMAGE_GENERATION_BYTES,
  MAX_IMAGE_REFERENCE_COUNT,
  sniffImageMimeType,
  type ImageAspectRatio,
  type ImageGenerationRequest,
  type ImageMimeType,
  type ImageModelCandidate,
  type ImageQuality,
  type ImageReferenceInput,
  type ImageWireKind,
  type Provider,
} from '@cosmew/contracts';

export interface PreparedImageWireRequest {
  readonly url: string;
  readonly body: BodyInit;
  readonly contentType: string;
  readonly effectiveWire: ImageWireKind;
}

const MIME_EXT: Record<ImageMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Ánh xạ tỷ lệ khung hình chuẩn tắc sang chuỗi kích thước ảnh tương thích OpenAI cho model đích. */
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

/** Ánh xạ chất lượng ảnh chuẩn (`standard` | `high`) sang `quality` OpenAI Images theo provider/model. */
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

function openAIImagesUrl(provider: Provider, modelId: string, endpoint: 'generations' | 'edits'): string {
  const safeModel = assertSafeModelPath(modelId);
  const baseURL = provider.baseURL.replace(/\/$/, '');
  if (provider.protocol === 'azure' && provider.azure?.useDeploymentBasedUrls) {
    const path = new URL(baseURL).pathname.replace(/\/$/, '').toLowerCase();
    const dep = encodeURIComponent(safeModel);
    if (path.endsWith('/openai')) return `${baseURL}/deployments/${dep}/images/${endpoint}`;
    if (!path.endsWith('/openai/v1')) return `${baseURL}/openai/deployments/${dep}/images/${endpoint}`;
  }
  return `${baseURL}/images/${endpoint}`;
}

function validateReferences(refs?: readonly ImageReferenceInput[]): readonly ImageReferenceInput[] {
  if (!refs || refs.length === 0) return [];
  if (refs.length > MAX_IMAGE_REFERENCE_COUNT) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = `At most ${MAX_IMAGE_REFERENCE_COUNT} reference images are supported per request.`;
    throw err;
  }
  let totalBytes = 0;
  for (const ref of refs) {
    if (!(ref.bytes instanceof Uint8Array) || ref.bytes.byteLength === 0) {
      const err = new CosmewError('INVALID_INPUT');
      err.message = 'Reference image bytes must not be empty.';
      throw err;
    }
    totalBytes += ref.bytes.byteLength;
    if (totalBytes > MAX_IMAGE_GENERATION_BYTES) {
      const err = new CosmewError('INVALID_INPUT');
      err.message = `Total reference image bytes exceed ${MAX_IMAGE_GENERATION_BYTES} bytes.`;
      throw err;
    }
    const detected = sniffImageMimeType(ref.bytes);
    if (!detected || detected !== ref.mimeType) {
      const err = new CosmewError('INVALID_INPUT');
      err.message = 'Reference image bytes do not match a valid PNG, JPEG, WebP, or GIF image.';
      throw err;
    }
  }
  return refs;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

function encodeMultipartImageEdits(
  fields: ReadonlyArray<readonly [string, string]>,
  files: readonly {fieldName: string; fileName: string; mimeType: ImageMimeType; bytes: Uint8Array}[],
): {body: Uint8Array<ArrayBuffer>; contentType: string} {
  const boundary = `----CosmewImageEdit${crypto.randomUUID().replaceAll('-', '')}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const safeToken = (value: string) => value.replace(/["\r\n\\]/g, '_');

  for (const [name, value] of fields) {
    chunks.push(
      encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${safeToken(name)}"\r\n\r\n${value}\r\n`),
    );
  }
  for (const file of files) {
    chunks.push(
      encoder.encode(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeToken(file.fieldName)}"; filename="${safeToken(file.fileName)}"\r\nContent-Type: ${safeToken(file.mimeType)}\r\n\r\n`,
      ),
    );
    chunks.push(file.bytes);
    chunks.push(encoder.encode('\r\n'));
  }
  chunks.push(encoder.encode(`--${boundary}--\r\n`));

  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const body = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {body, contentType: `multipart/form-data; boundary=${boundary}`};
}

function buildChatModalitiesRequest(
  baseURL: string,
  safeModelId: string,
  request: ImageGenerationRequest,
  refs: readonly ImageReferenceInput[],
): PreparedImageWireRequest {
  const content =
    refs.length > 0
      ? [
          {type: 'text', text: request.prompt},
          ...refs.map(ref => ({
            type: 'image_url',
            image_url: {url: `data:${ref.mimeType};base64,${toBase64(ref.bytes)}`},
          })),
        ]
      : request.prompt;
  return {
    url: `${baseURL}/chat/completions`,
    contentType: 'application/json',
    effectiveWire: 'chat-modalities',
    body: JSON.stringify({
      model: safeModelId,
      messages: [{role: 'user', content}],
      modalities: ['image', 'text'],
      ...(request.aspectRatio ? {image_config: {aspect_ratio: request.aspectRatio}} : {}),
    }),
  };
}

/** Tạo URL yêu cầu HTTP và body (JSON hoặc multipart `Uint8Array`) cho wire tạo/chỉnh sửa ảnh. */
export function buildWireRequest(
  provider: Provider,
  candidate: ImageModelCandidate,
  request: ImageGenerationRequest,
): PreparedImageWireRequest {
  const baseURL = provider.baseURL.replace(/\/$/, '');
  const safeModelId = assertSafeModelPath(candidate.modelId);
  const bareModel = assertSafeModelPath(safeModelId.replace(/^models\//, ''));
  const refs = validateReferences(request.referenceImages);

  if (candidate.wire === 'gemini-native') {
    return {
      url: `${baseURL}/models/${encodeURIComponent(bareModel)}:generateContent`,
      contentType: 'application/json',
      effectiveWire: 'gemini-native',
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {text: request.prompt},
              ...refs.map(ref => ({inlineData: {mimeType: ref.mimeType, data: toBase64(ref.bytes)}})),
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
          ...(request.aspectRatio ? {imageConfig: {aspectRatio: request.aspectRatio}} : {}),
        },
      }),
    };
  }

  if (candidate.wire === 'gemini-imagen') {
    if (refs.length > 0) {
      const err = new CosmewError('UNSUPPORTED');
      err.message = `Model "${safeModelId}" (gemini-imagen) does not support reference images; choose a Gemini native image model or gpt-image.`;
      throw err;
    }
    return {
      url: `${baseURL}/models/${encodeURIComponent(bareModel)}:predict`,
      contentType: 'application/json',
      effectiveWire: 'gemini-imagen',
      body: JSON.stringify({
        instances: [{prompt: request.prompt}],
        parameters: {sampleCount: 1, ...(request.aspectRatio ? {aspectRatio: request.aspectRatio} : {})},
      }),
    };
  }

  if (candidate.wire === 'openai-images') {
    // Các gateway OpenAI-compatible bọc model Gemini nhận ảnh tham chiếu qua `/chat/completions` (`image_url` + `modalities`).
    if (refs.length > 0 && /gemini/i.test(safeModelId)) {
      return buildChatModalitiesRequest(baseURL, safeModelId, request, refs);
    }
    const size =
      request.size?.trim() ||
      (request.aspectRatio ? mapAspectRatioToOpenAISize(request.aspectRatio, safeModelId) : undefined);
    const quality = mapOpenAIImageQuality(request.quality, provider, safeModelId);
    const isGptImage = /(?:^|\/)gpt-image/i.test(safeModelId);

    if (refs.length > 0) {
      if (/(?:^|\/)dall-e-3/i.test(safeModelId)) {
        const err = new CosmewError('UNSUPPORTED');
        err.message = `Model "${safeModelId}" does not support reference images; choose gpt-image-1 or a Gemini image model.`;
        throw err;
      }
      const fields: Array<readonly [string, string]> = [
        ['model', safeModelId],
        ['prompt', request.prompt],
        ['n', '1'],
      ];
      if (size) fields.push(['size', size]);
      if (quality) fields.push(['quality', quality]);
      if (!isGptImage) fields.push(['response_format', 'b64_json']);
      const fieldName = isGptImage && refs.length > 1 ? 'image[]' : 'image';
      const files = refs.map((ref, idx) => ({
        fieldName,
        fileName: ref.name?.replace(/[^a-zA-Z0-9._-]/g, '_') || `reference-${idx + 1}.${MIME_EXT[ref.mimeType]}`,
        mimeType: ref.mimeType,
        bytes: ref.bytes,
      }));
      const mp = encodeMultipartImageEdits(fields, files);
      return {
        url: openAIImagesUrl(provider, safeModelId, 'edits'),
        contentType: mp.contentType,
        effectiveWire: 'openai-images',
        body: mp.body,
      };
    }

    return {
      url: openAIImagesUrl(provider, safeModelId, 'generations'),
      contentType: 'application/json',
      effectiveWire: 'openai-images',
      body: JSON.stringify({
        model: safeModelId,
        prompt: request.prompt,
        n: 1,
        ...(size ? {size} : {}),
        ...(quality ? {quality} : {}),
        ...(!isGptImage ? {response_format: 'b64_json'} : {}),
      }),
    };
  }

  return buildChatModalitiesRequest(baseURL, safeModelId, request, refs);
}
