import {FutrynError} from '@cosmew/contracts';

interface JwksPayload {
  keys?: (JsonWebKey & {kid?: string})[];
}

async function fetchIssuerJwks(issuer: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<JwksPayload> {
  // Tra cứu khóa là thao tác mạng chứ không phải kiểm tra thông tin xác thực. Giữ nguyên phân loại lỗi
  // để sự cố mạng không bắt người dùng đăng nhập lại liên tục, đồng thời tuân thủ tín hiệu hủy xuyên suốt.
  const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15_000)]);
  try {
    const response = await fetchImpl(`${issuer}/.well-known/jwks.json`, {
      redirect: 'error',
      credentials: 'omit',
      signal: combined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new FutrynError(response.status === 429 ? 'RATE_LIMIT' : 'TRANSPORT', true);
    }
    const text = await response.text();
    if (text.length > 65536) throw new FutrynError('PROTOCOL');
    try {
      const parsed = JSON.parse(text) as JwksPayload;
      if (!parsed || !Array.isArray(parsed.keys)) throw new Error('shape');
      return parsed;
    } catch {
      throw new FutrynError('PROTOCOL');
    }
  } catch (error) {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (error instanceof FutrynError) throw error;
    throw new FutrynError(combined.aborted ? 'TIMEOUT' : 'TRANSPORT', true);
  }
}

/** Xác thực RS256 id_token: chữ ký theo JWKS của issuer, issuer, audience, thời hạn, subject và nonce. */
export async function verifyChatGPTIdToken(params: {
  token: string;
  clientID: string;
  nonce: string;
  issuer: string;
  fetchImpl: typeof fetch;
  now: () => number;
  signal?: AbortSignal;
}): Promise<void> {
  const {token, clientID, nonce, issuer, fetchImpl, now, signal} = params;
  const jwks = await fetchIssuerJwks(issuer, fetchImpl, signal);
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  try {
    const [head, body, signature] = token.split('.');
    if (!head || !body || !signature) throw new Error('shape');
    const header = JSON.parse(Buffer.from(head, 'base64url').toString());
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (header.alg !== 'RS256') throw new Error('alg');
    const jwk = jwks.keys?.find(key => key.kid === header.kid && key.kty === 'RSA');
    if (!jwk) throw new Error('kid');
    const key = await crypto.subtle.importKey('jwk', jwk, {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, [
      'verify',
    ]);
    const valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      Buffer.from(signature, 'base64url'),
      new TextEncoder().encode(`${head}.${body}`),
    );
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      !valid ||
      claims.iss !== issuer ||
      !audience.includes(clientID) ||
      typeof claims.exp !== 'number' ||
      claims.exp * 1000 <= now() ||
      typeof claims.sub !== 'string' ||
      !claims.sub.trim() ||
      claims.nonce !== nonce
    )
      throw new Error('claims');
    if (signal?.aborted) throw new FutrynError('CANCELLED');
  } catch {
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    throw new FutrynError('AUTH');
  }
}
