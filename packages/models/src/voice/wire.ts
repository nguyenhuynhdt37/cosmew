import {CosmewError, ProviderBillingError} from '@cosmew/contracts';
import {validateBaseURL} from '../config/cloud-parser';
import {billingHint, billingMarker, normalizeError, readErrorFields, statusError} from '../transport/errors';
import {applyRefreshedAuthHeaders} from '../wire/auth-fetch';
import type {VoiceAccountWireCallInput, VoiceDedicatedWireCallInput, VoiceWireOutput} from './types';
import {
  MAX_VOICE_RESPONSE_BYTES,
  createSilentProbeWavBytes,
  encodeMultipartFormData,
  parseVoiceHttpResponse,
  prepareVoiceHttpWire,
  validateAudioPayload,
} from './wire-codecs';

export {createSilentProbeWavBytes, encodeMultipartFormData};

const DEFAULT_VOICE_TIMEOUT_MS = 60_000;
const MAX_VOICE_TIMEOUT_MS = 180_000;

async function throwHttpVoiceError(
  response: Response,
  combined: AbortSignal,
  sanitizeErrorText?: (text: string) => string,
): Promise<never> {
  const {message, markers} = await readErrorFields(response);
  if (combined.aborted) throw normalizeError(null, combined, sanitizeErrorText);
  if (response.status === 402 || [...markers, message].some(t => billingMarker.test(t.replaceAll('_', ' ')))) {
    throw new ProviderBillingError(sanitizeErrorText && billingHint(message, sanitizeErrorText));
  }
  const err = statusError(response.status, response.headers.get('retry-after'));
  const detail = sanitizeErrorText && message ? billingHint(message, sanitizeErrorText) : undefined;
  if (detail && err.code === 'INVALID_INPUT') err.message = `${err.message} Provider says: ${detail}`;
  throw err;
}

/** Gọi phiên âm giọng nói thông qua `ProviderTransport` của một tài khoản đã đăng nhập. */
export async function invokeVoiceAccountWire(input: VoiceAccountWireCallInput): Promise<VoiceWireOutput> {
  const {transport, candidate, request, signal} = input;
  validateAudioPayload(request.audio);
  const timeoutMs = Math.min(Math.max(transport.provider.timeoutMs, DEFAULT_VOICE_TIMEOUT_MS), MAX_VOICE_TIMEOUT_MS);
  const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);
  const prepared = prepareVoiceHttpWire(candidate.wire, transport.provider, candidate.modelId, request);

  let authRefreshed = false;
  for (;;) {
    try {
      const key = await transport.credential(combined);
      const headers = new Headers({'content-type': prepared.contentType, accept: 'application/json'});
      applyRefreshedAuthHeaders(headers, transport.provider, key);
      const response = await transport.request(
        prepared.url,
        {method: 'POST', headers, body: prepared.body, signal: combined},
        MAX_VOICE_RESPONSE_BYTES,
      );
      if (!response.ok) {
        await throwHttpVoiceError(response, combined, transport.sanitizeErrorText);
      }
      const textBody = await response.text();
      return parseVoiceHttpResponse(candidate.wire, textBody);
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

/** Gọi trực tiếp endpoint Dedicated Voice API (tách biệt hoàn toàn khỏi danh sách tài khoản chat `/model`). */
export async function invokeDedicatedVoiceWire(input: VoiceDedicatedWireCallInput): Promise<VoiceWireOutput> {
  const {dedicated, candidate, request, sanitizeErrorText, signal} = input;
  const fetchImpl = input.fetchImpl ?? fetch;
  validateAudioPayload(request.audio);

  const safeBaseURL = validateBaseURL(dedicated.status.baseURL, 'voice.base_url');
  if (dedicated.status.requiresAuth && !dedicated.apiKey) {
    const err = new CosmewError('AUTH');
    err.message = `Dedicated voice provider "${dedicated.status.label}" requires an API key.`;
    throw err;
  }

  const isGemini = candidate.wire === 'gemini-audio';
  const prepared = prepareVoiceHttpWire(
    candidate.wire,
    {baseURL: safeBaseURL, protocol: isGemini ? 'gemini' : 'chat'},
    candidate.modelId,
    request,
  );
  const target = new URL(prepared.url);
  for (const [k, v] of Object.entries(dedicated.queryParams ?? {})) {
    if (!/^(?:key|api_key|token|access_token)$/i.test(k)) target.searchParams.set(k, v);
  }

  const headers = new Headers({'content-type': prepared.contentType, accept: 'application/json'});
  for (const [k, v] of Object.entries(dedicated.httpHeaders ?? {})) headers.set(k, v);
  const env = dedicated.env ?? process.env;
  for (const [headerName, envVar] of Object.entries(dedicated.envHttpHeaders ?? {})) {
    const secret = env[envVar]?.trim();
    if (secret) headers.set(headerName, secret);
  }
  if (dedicated.apiKey) {
    if (isGemini) headers.set('x-goog-api-key', dedicated.apiKey);
    else headers.set('authorization', `Bearer ${dedicated.apiKey}`);
  }

  const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(DEFAULT_VOICE_TIMEOUT_MS)]);
  let response: Response;
  try {
    response = await fetchImpl(target, {
      method: 'POST',
      headers,
      body: prepared.body,
      redirect: 'error',
      signal: combined,
    });
  } catch (error) {
    throw normalizeError(error, combined, sanitizeErrorText);
  }

  if (!response.ok) {
    await throwHttpVoiceError(response, combined, sanitizeErrorText);
  }

  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_VOICE_RESPONSE_BYTES) throw new CosmewError('PROTOCOL');
  const textBody = new TextDecoder().decode(buffer);
  return parseVoiceHttpResponse(candidate.wire, textBody);
}
