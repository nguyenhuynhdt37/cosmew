import {CosmewError, MAX_VOICE_AUDIO_BYTES, isValidWavBytes, isVoiceLanguage} from '@cosmew/contracts';
import type {WebCompanionContext} from '../types';
import {readGuardedJsonBody} from './helpers';

const MAX_VOICE_JSON_BODY_BYTES = 28 * 1024 * 1024;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function handleGetVoiceStatus(ctx: WebCompanionContext): Response {
  return ctx.jsonResponse(200, ctx.client.voiceStatus());
}

export async function handlePostVoiceTranscribe(ctx: WebCompanionContext, req: Request): Promise<Response> {
  const parsed = await readGuardedJsonBody(ctx, req, {
    maxBytes: MAX_VOICE_JSON_BODY_BYTES,
  });
  if (!parsed.ok) return parsed.response;

  const rawData = parsed.body.audioBase64;
  if (typeof rawData !== 'string' || !rawData.trim()) {
    return ctx.jsonError(400, 'Expected non-empty base64 string field "audioBase64"');
  }
  const cleanB64 = rawData.trim().replace(/\s+/g, '');
  if (!STRICT_BASE64_RE.test(cleanB64) || cleanB64.length % 4 === 1) {
    return ctx.jsonError(400, 'Invalid base64 encoding in "audioBase64"');
  }
  const padding = cleanB64.endsWith('==') ? 2 : cleanB64.endsWith('=') ? 1 : 0;
  const approxBytes = Math.floor((cleanB64.length * 3) / 4) - padding;
  if (approxBytes <= 44 || approxBytes > MAX_VOICE_AUDIO_BYTES) {
    return ctx.jsonError(approxBytes > MAX_VOICE_AUDIO_BYTES ? 413 : 400, 'Voice WAV payload size is out of bounds');
  }

  const buf = Buffer.from(cleanB64, 'base64');
  const audio = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!isValidWavBytes(audio)) {
    return ctx.jsonError(400, 'Audio payload must be a valid RIFF/WAVE file');
  }

  const rawLang = parsed.body.language;
  if (rawLang !== undefined && !isVoiceLanguage(rawLang)) {
    return ctx.jsonError(400, 'Invalid language tag');
  }

  const rawHint = parsed.body.vocabularyHint;
  if (rawHint !== undefined && typeof rawHint !== 'string') {
    return ctx.jsonError(400, 'Invalid vocabularyHint');
  }
  const cleanHint =
    typeof rawHint === 'string'
      ? rawHint
          .replace(/[\x00-\x1f\x7f]+/g, ' ')
          .trim()
          .slice(0, 400)
      : '';

  try {
    const result = await ctx.client.transcribeVoice(
      {
        audio,
        mimeType: 'audio/wav',
        ...(typeof rawLang === 'string' ? {language: rawLang.trim()} : {}),
        ...(cleanHint ? {vocabularyHint: cleanHint} : {}),
      },
      ctx.lifecycle.signal,
    );
    return ctx.jsonResponse(200, {
      text: result.text,
      language: result.language ?? null,
      latencyMs: result.latencyMs,
      model: result.candidate.modelId,
      provider: result.candidate.providerId,
      source: result.source,
    });
  } catch (error) {
    if (error instanceof CosmewError) {
      if (error.code === 'NOT_FOUND') return ctx.jsonError(404, error.message);
      if (error.code === 'AUTH' || error.code === 'POLICY') return ctx.jsonError(403, error.message);
      if (error.code === 'RATE_LIMIT') return ctx.jsonError(429, error.message);
      if (error.code === 'INVALID_INPUT' || error.code === 'UNSUPPORTED') return ctx.jsonError(400, error.message);
    }
    return ctx.jsonError(502, 'Voice transcription failed');
  }
}
