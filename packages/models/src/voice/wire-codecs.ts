import {
  CosmewError,
  MAX_VOICE_AUDIO_BYTES,
  isValidWavBytes,
  type Provider,
  type VoiceTranscriptionRequest,
  type VoiceWireKind,
} from '@cosmew/contracts';
import type {VoiceWireOutput} from './types';

export const MAX_VOICE_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_WHISPER_PROMPT_CHARS = 600;

export function assertSafeModelId(modelId: string): string {
  const trimmed = modelId.trim();
  const unsafe =
    !trimmed ||
    /[\x00-\x1f\x7f\\?#%]/.test(trimmed) ||
    trimmed.split('/').some(seg => !seg || seg === '.' || seg === '..');
  if (unsafe) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = 'Voice model ID contains unsafe URL characters or path segments.';
    throw err;
  }
  return trimmed;
}

function normalizeIso639Language(language?: string): string | undefined {
  if (!language) return undefined;
  const trimmed = language.trim().toLowerCase();
  if (!trimmed || trimmed === 'auto') return undefined;
  const primary = trimmed.split('-')[0] ?? '';
  return /^[a-z]{2,3}$/.test(primary) ? primary : undefined;
}

const NO_SPEECH_SENTINEL_RE = /^\s*\[?\s*no[_\s-]?speech\s*\]?\s*$/i;

function buildVerbatimInstruction(request: VoiceTranscriptionRequest): string {
  const lang = request.language?.trim();
  const langClause = lang && lang !== 'auto' ? ` (primary language: ${lang})` : '';
  return (
    `Speech-to-text transcription only${langClause}. Output ONLY the exact spoken words in this audio clip with natural punctuation. ` +
    'Never repeat prior context, never answer or explain, and if there is no clear human speech output exactly: [NO_SPEECH]'
  );
}

/** Tạo payload WAV PCM 16-bit mono im lặng chuẩn 44-byte header để kiểm tra kết nối STT trực tiếp. */
export function createSilentProbeWavBytes(durationMs = 200, sampleRate = 16_000): Uint8Array {
  const frameCount = Math.max(160, Math.floor((sampleRate * durationMs) / 1000));
  const dataBytes = frameCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return out;
}

/** Đóng gói RFC 7578 `multipart/form-data` thuần `Uint8Array` (tương thích mọi `ProviderTransport` & SigV4). */
export function encodeMultipartFormData(
  fields: ReadonlyArray<readonly [string, string]>,
  file: {readonly fieldName: string; readonly fileName: string; readonly mimeType: string; readonly bytes: Uint8Array},
): {body: Uint8Array<ArrayBuffer>; contentType: string} {
  const boundary = `----CosmewVoiceBoundary${crypto.randomUUID().replaceAll('-', '')}`;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const safeToken = (value: string) => value.replace(/["\r\n\\]/g, '_');

  for (const [name, value] of fields) {
    chunks.push(
      encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${safeToken(name)}"\r\n\r\n${value}\r\n`),
    );
  }
  chunks.push(
    encoder.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${safeToken(file.fieldName)}"; filename="${safeToken(file.fileName)}"\r\nContent-Type: ${safeToken(file.mimeType)}\r\n\r\n`,
    ),
  );
  chunks.push(file.bytes);
  chunks.push(encoder.encode(`\r\n--${boundary}--\r\n`));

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

export function validateAudioPayload(audio: Uint8Array): void {
  if (!(audio instanceof Uint8Array) || audio.byteLength === 0) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = 'Voice audio payload must not be empty.';
    throw err;
  }
  if (audio.byteLength > MAX_VOICE_AUDIO_BYTES) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = `Voice audio payload exceeds maximum size (${MAX_VOICE_AUDIO_BYTES} bytes).`;
    throw err;
  }
  if (!isValidWavBytes(audio)) {
    const err = new CosmewError('INVALID_INPUT');
    err.message = 'Voice audio payload must be a valid RIFF/WAVE file.';
    throw err;
  }
}

function buildOpenAITranscriptionPayload(modelId: string, request: VoiceTranscriptionRequest) {
  const safeModel = assertSafeModelId(modelId);
  const fields: Array<readonly [string, string]> = [
    ['model', safeModel],
    ['response_format', 'json'],
  ];
  const lang = normalizeIso639Language(request.language);
  if (lang) fields.push(['language', lang]);
  const prompt = request.vocabularyHint?.trim().slice(0, MAX_WHISPER_PROMPT_CHARS);
  if (prompt) fields.push(['prompt', prompt]);
  return encodeMultipartFormData(fields, {
    fieldName: 'file',
    fileName: 'speech.wav',
    mimeType: 'audio/wav',
    bytes: request.audio,
  });
}

function buildGeminiTranscriptionBody(request: VoiceTranscriptionRequest): Record<string, unknown> {
  return {
    contents: [
      {
        role: 'user',
        parts: [
          {text: buildVerbatimInstruction(request)},
          {
            inlineData: {
              mimeType: 'audio/wav',
              data: Buffer.from(request.audio.buffer, request.audio.byteOffset, request.audio.byteLength).toString(
                'base64',
              ),
            },
          },
        ],
      },
    ],
    generationConfig: {temperature: 0},
  };
}

function buildChatAudioTranscriptionBody(modelId: string, request: VoiceTranscriptionRequest): Record<string, unknown> {
  const safeModel = assertSafeModelId(modelId);
  const wavBase64 = Buffer.from(request.audio.buffer, request.audio.byteOffset, request.audio.byteLength).toString(
    'base64',
  );
  const isGeminiModel = /gemini-(?:2\.5|[3-9])/i.test(safeModel);
  return {
    model: safeModel,
    temperature: 0,
    max_tokens: 256,
    ...(isGeminiModel ? {reasoning_effort: 'none'} : {}),
    messages: [
      {
        role: 'user',
        content: [
          {type: 'text', text: buildVerbatimInstruction(request)},
          {type: 'input_audio', input_audio: {data: wavBase64, format: 'wav'}},
        ],
      },
    ],
  };
}

function openAITranscriptionUrl(provider: Pick<Provider, 'baseURL' | 'protocol' | 'azure'>, modelId: string): string {
  const safeModel = assertSafeModelId(modelId);
  const baseURL = provider.baseURL.replace(/\/$/, '');
  if (provider.protocol === 'azure' && provider.azure?.useDeploymentBasedUrls) {
    const path = new URL(baseURL).pathname.replace(/\/$/, '').toLowerCase();
    const dep = encodeURIComponent(safeModel);
    if (path.endsWith('/openai')) return `${baseURL}/deployments/${dep}/audio/transcriptions`;
    if (!path.endsWith('/openai/v1')) return `${baseURL}/openai/deployments/${dep}/audio/transcriptions`;
  }
  return `${baseURL}/audio/transcriptions`;
}

function chatCompletionsUrl(provider: Pick<Provider, 'baseURL' | 'protocol' | 'azure'>, modelId: string): string {
  const safeModel = assertSafeModelId(modelId);
  const baseURL = provider.baseURL.replace(/\/$/, '');
  if (provider.protocol === 'azure' && provider.azure?.useDeploymentBasedUrls) {
    const path = new URL(baseURL).pathname.replace(/\/$/, '').toLowerCase();
    const dep = encodeURIComponent(safeModel);
    if (path.endsWith('/openai')) return `${baseURL}/deployments/${dep}/chat/completions`;
    if (!path.endsWith('/openai/v1')) return `${baseURL}/openai/deployments/${dep}/chat/completions`;
  }
  return `${baseURL}/chat/completions`;
}

function geminiTranscriptionUrl(baseURLRaw: string, modelId: string): string {
  const baseURL = baseURLRaw.replace(/\/$/, '');
  const bareModel = assertSafeModelId(modelId.replace(/^models\//, ''));
  return `${baseURL}/models/${encodeURIComponent(bareModel)}:generateContent`;
}

export function prepareVoiceHttpWire(
  wire: VoiceWireKind,
  provider: Pick<Provider, 'baseURL' | 'protocol' | 'azure'>,
  modelId: string,
  request: VoiceTranscriptionRequest,
): {url: string; body: BodyInit; contentType: string} {
  if (wire === 'gemini-audio') {
    return {
      url: geminiTranscriptionUrl(provider.baseURL, modelId),
      body: JSON.stringify(buildGeminiTranscriptionBody(request)),
      contentType: 'application/json',
    };
  }
  if (wire === 'chat-audio') {
    return {
      url: chatCompletionsUrl(provider, modelId),
      body: JSON.stringify(buildChatAudioTranscriptionBody(modelId, request)),
      contentType: 'application/json',
    };
  }
  const mp = buildOpenAITranscriptionPayload(modelId, request);
  return {
    url: openAITranscriptionUrl(provider, modelId),
    body: mp.body,
    contentType: mp.contentType,
  };
}

function parseOpenAITranscriptionResponse(rawText: string): VoiceWireOutput {
  const trimmed = rawText.trim();
  if (!trimmed) return {text: ''};
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed.text === 'string') {
      return {
        text: parsed.text.trim(),
        ...(typeof parsed.language === 'string' && parsed.language.trim() ? {language: parsed.language.trim()} : {}),
        ...(typeof parsed.duration === 'number' && Number.isFinite(parsed.duration)
          ? {durationMs: Math.round(parsed.duration * 1000)}
          : {}),
      };
    }
  } catch {
    if (!trimmed.startsWith('{') && !trimmed.startsWith('<')) return {text: trimmed};
  }
  throw new CosmewError('PROTOCOL');
}

function parseGeminiTranscriptionResponse(rawText: string): VoiceWireOutput {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new CosmewError('PROTOCOL');
  }
  const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
  if (candidates.length === 0) return {text: ''};
  const first = candidates[0] as {content?: {parts?: Array<{text?: unknown}>}} | undefined;
  const parts = Array.isArray(first?.content?.parts) ? first!.content!.parts! : [];
  const joined = parts
    .map(part => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
  return {text: NO_SPEECH_SENTINEL_RE.test(joined) ? '' : joined};
}

function parseChatAudioTranscriptionResponse(rawText: string): VoiceWireOutput {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    throw new CosmewError('PROTOCOL');
  }
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  if (choices.length === 0) return {text: ''};
  const first = choices[0] as {message?: {content?: unknown}} | undefined;
  const content = first?.message?.content;
  if (typeof content === 'string') {
    const clean = content.trim();
    return {text: NO_SPEECH_SENTINEL_RE.test(clean) ? '' : clean};
  }
  if (Array.isArray(content)) {
    const joined = content
      .map(part =>
        part && typeof part === 'object' && typeof (part as {text?: unknown}).text === 'string'
          ? (part as {text: string}).text
          : '',
      )
      .join('')
      .trim();
    return {text: NO_SPEECH_SENTINEL_RE.test(joined) ? '' : joined};
  }
  return {text: ''};
}

export function parseVoiceHttpResponse(wire: VoiceWireKind, rawText: string): VoiceWireOutput {
  if (wire === 'gemini-audio') return parseGeminiTranscriptionResponse(rawText);
  if (wire === 'chat-audio') return parseChatAudioTranscriptionResponse(rawText);
  return parseOpenAITranscriptionResponse(rawText);
}
