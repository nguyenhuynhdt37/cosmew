import {normalizeError, statusError} from '../transport/errors';
import {applyRefreshedAuthHeaders} from '../wire/auth-fetch';
import type {ImageWireCallInput, ImageWireOutput} from './types';
import {
  MAX_IMAGE_GENERATION_BYTES,
  buildWireRequest,
  mapAspectRatioToOpenAISize,
  mapOpenAIImageQuality,
  parseWireResponse,
  sniffImageBytes,
} from './wire-codecs';

export {MAX_IMAGE_GENERATION_BYTES, mapAspectRatioToOpenAISize, mapOpenAIImageQuality, sniffImageBytes};

const MIN_IMAGE_WIRE_TIMEOUT_MS = 120_000;
const MAX_IMAGE_WIRE_TIMEOUT_MS = 300_000;
const WIRE_ENVELOPE_OVERHEAD_BYTES = 256 * 1024;

/** Thực thi một yêu cầu tạo ảnh qua `ProviderTransport` với giới hạn kích thước phản hồi và kiểm tra magic byte. */
export async function invokeImageWire(input: ImageWireCallInput): Promise<ImageWireOutput> {
  const {transport, candidate, request, signal} = input;
  const maxBytes = input.maxBytes ?? MAX_IMAGE_GENERATION_BYTES;
  const maxWireBytes = Math.ceil((maxBytes * 4) / 3) + WIRE_ENVELOPE_OVERHEAD_BYTES;
  const timeoutMs = Math.min(
    Math.max(transport.provider.timeoutMs, MIN_IMAGE_WIRE_TIMEOUT_MS),
    MAX_IMAGE_WIRE_TIMEOUT_MS,
  );
  const prepared = buildWireRequest(transport.provider, candidate, request);
  const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);

  let authRefreshed = false;
  for (;;) {
    try {
      const key = await transport.credential(combined);
      const headers = new Headers({'content-type': prepared.contentType, accept: 'application/json'});
      applyRefreshedAuthHeaders(headers, transport.provider, key);
      const response = await transport.request(
        prepared.url,
        {method: 'POST', headers, body: prepared.body, signal: combined},
        maxWireBytes,
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw statusError(response.status, response.headers.get('retry-after'));
      }
      return parseWireResponse(prepared.effectiveWire, await response.json(), maxBytes, transport.sanitizeErrorText);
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
