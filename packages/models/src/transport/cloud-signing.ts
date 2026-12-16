import {FutrynError, type Account, type Provider} from '@cosmew/contracts';
import {resolveAwsCredentials} from '../auth/aws-auth';
import {signAwsSigV4} from '../auth/aws-sigv4';
import {GoogleAdcTokenProvider} from '../auth/google-auth';

/** Cung cấp bearer token cho provider `command` hoặc `oauth`; có thể tùy chọn cung cấp `invalidate` để làm mới khi gặp HTTP 401. */
export type TokenSource = ((
  provider: Provider,
  account: Account,
  signal?: AbortSignal,
) => Promise<string | undefined>) & {
  invalidate?: (provider: Provider, account: Account) => void;
};

/**
 * Trang trí yêu cầu theo cấu hình host (ADR 0046): tham số query, header tĩnh và header lấy giá trị
 * từ biến môi trường. Header xác thực đã do adapter đặt sẽ không bị header tĩnh ghi đè;
 * header biến môi trường chỉ áp dụng khi biến tồn tại và không rỗng (Codex).
 */
export function decorate(
  provider: Provider,
  target: URL,
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): void {
  for (const [name, value] of Object.entries(provider.queryParams ?? {}))
    if (!target.searchParams.has(name)) target.searchParams.set(name, value);
  for (const [name, value] of Object.entries(provider.httpHeaders ?? {}))
    if (!headers.has(name)) headers.set(name, value);
  for (const [name, variable] of Object.entries(provider.envHttpHeaders ?? {})) {
    const value = env[variable];
    if (value) headers.set(name, value);
  }
}

/** Kiểm tra dữ liệu SSE hoàn chỉnh đầu tiên mà không tiêu thụ frame khỏi stream của SDK. */
export function inspectProbeStream() {
  const decoder = new TextDecoder();
  let pending = '';
  let bytes = 0;
  return (chunk: Uint8Array): 'pending' | 'accept' | 'pass' | 'failed' => {
    bytes += chunk.byteLength;
    if (bytes > 64 * 1024) return 'pass';
    pending += decoder.decode(chunk, {stream: true});
    // Giữ lại ký tự CR ở cuối qua ranh giới chunk để `\r\n\r` nối tiếp bởi `\n` ở chunk sau
    // không bao giờ bị tách sớm thành dấu kết thúc sự kiện.
    const trailingCr = pending.endsWith('\r');
    let inspectable = trailingCr ? pending.slice(0, -1) : pending;
    const boundary = /(?:\r\n|\r(?!\n)|\n){2}/;
    let accepted = false;
    for (let end = boundary.exec(inspectable); end; end = boundary.exec(inspectable)) {
      const lines = inspectable.slice(0, end.index).split(/\r\n|\r|\n/);
      inspectable = inspectable.slice(end.index + end[0].length);
      const data = lines
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      if (data === '[DONE]') {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return accepted ? 'accept' : 'pass';
      }
      const event = lines
        .find(line => line.startsWith('event:'))
        ?.slice(6)
        .trim();
      let frame: {type?: unknown; error?: unknown; response?: {error?: unknown}} | null;
      try {
        frame = JSON.parse(data);
      } catch {
        // Để SDK tự xử lý các frame sai định dạng và dấu kết thúc stream.
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      // SDK phân loại payload lỗi. Thất bại không kèm chi tiết là lỗi
      // giao thức kể cả khi endpoint vẫn giữ stream mở.
      if (frame.type === 'response.failed' && frame.response?.error == null) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'failed';
      }
      if (
        event === 'error' ||
        event === 'response.failed' ||
        frame.type === 'error' ||
        frame.type === 'response.failed' ||
        frame.error != null
      ) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      accepted = true;
    }
    pending = trailingCr ? inspectable + '\r' : inspectable;
    // Kiểm tra mọi frame trong lượt đọc này trước khi chấp nhận, kể cả lỗi
    // đến cùng với frame thành công đầu tiên.
    return accepted ? 'accept' : 'pending';
  };
}

export interface CloudTransportOptions {
  /** Chẩn đoán phía host (tùy chọn). Được gọi lúc phát HTTP, trả về hook cho chunk body đầu tiên. */
  observeRequest?: () => () => void;
  /** Chỉ dùng cho xác minh chính chủ. Dừng ngay sau frame dữ liệu SSE thành công đầu tiên. */
  acceptProbeStream?: () => void;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  onSecret?: (secret: string) => void;
  googleAdc?: GoogleAdcTokenProvider;
  googleTokenEndpointOverride?: string;
  now?: () => Date;
  /** Callback tùy chọn để vô hiệu hóa thông tin xác thực ngắn hạn trong cache (vd lệnh lấy token hoặc OAuth) khi gặp HTTP 401. */
  invalidateCredential?: (provider: Provider, account: Account) => void;
}

const MAX_SHARED_GOOGLE_ADC_PROVIDERS = 64;
const sharedGoogleAdcProviders = new Map<string, GoogleAdcTokenProvider>();

export function resolveDefaultGoogleAdc(
  provider: Provider,
  account: Account,
  fetchImpl: typeof fetch,
  cloudOptions?: CloudTransportOptions,
): GoogleAdcTokenProvider {
  if (cloudOptions?.googleAdc) return cloudOptions.googleAdc;
  // Cô lập các bài test hoặc caller truyền fetch/clock tùy chỉnh khỏi cache dùng chung.
  if (fetchImpl !== fetch || cloudOptions?.now) return new GoogleAdcTokenProvider();
  const key = JSON.stringify([
    provider.id,
    account.id,
    provider.vertex?.credentialFile ?? '',
    cloudOptions?.homeDir ?? '',
    cloudOptions?.googleTokenEndpointOverride ?? '',
  ]);
  const existing = sharedGoogleAdcProviders.get(key);
  if (existing) {
    sharedGoogleAdcProviders.delete(key);
    sharedGoogleAdcProviders.set(key, existing);
    return existing;
  }
  const created = new GoogleAdcTokenProvider();
  sharedGoogleAdcProviders.set(key, created);
  if (sharedGoogleAdcProviders.size > MAX_SHARED_GOOGLE_ADC_PROVIDERS) {
    const oldest = sharedGoogleAdcProviders.keys().next().value;
    if (oldest !== undefined) sharedGoogleAdcProviders.delete(oldest);
  }
  return created;
}

function inferAwsRegion(provider: Provider, baseHost: string, env: Record<string, string | undefined>): string {
  if (provider.aws?.region) return provider.aws.region;
  const hostMatch = /^bedrock(?:-runtime)?\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com(?:\.cn)?$/i.exec(baseHost);
  if (hostMatch?.[1]) return hostMatch[1].toLowerCase();
  const envRegion = (env.AWS_REGION ?? env.AWS_DEFAULT_REGION)?.trim();
  if (envRegion && /^[a-z]{2}(?:-[a-z]+)+-\d$/.test(envRegion)) return envRegion;
  return 'us-east-1';
}

/** Host danh mục control-plane AWS Bedrock được kiểm soát khớp với endpoint Bedrock runtime đã cấu hình. */
export function bedrockControlPlaneOrigin(provider: Provider): string | undefined {
  if (provider.protocol !== 'bedrock') return undefined;
  const base = new URL(provider.baseURL);
  if (base.protocol === 'https:' && base.hostname.startsWith('bedrock-runtime.')) {
    return `https://bedrock.${base.hostname.slice('bedrock-runtime.'.length)}`;
  }
  return undefined;
}

export function isAllowedBedrockCatalogTarget(provider: Provider, target: URL): boolean {
  if (provider.protocol !== 'bedrock' || provider.catalog !== 'bedrock') return false;
  const controlOrigin = bedrockControlPlaneOrigin(provider);
  if (!controlOrigin || target.origin !== controlOrigin) return false;
  return target.pathname === '/foundation-models' || target.pathname === '/inference-profiles';
}

function toSignableBody(payload: BodyInit | null | undefined): Uint8Array | string | null {
  if (payload == null) return null;
  if (typeof payload === 'string') return payload;
  if (payload instanceof Uint8Array) return payload;
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  throw new FutrynError('PROTOCOL');
}

export async function prepareSignedRequest(params: {
  provider: Provider;
  target: URL;
  base: URL;
  init: RequestInit;
  cloudOptions?: CloudTransportOptions;
}): Promise<{headers: Headers; payload: BodyInit | null | undefined}> {
  const {provider, target, base, init, cloudOptions} = params;
  const headers = new Headers(init.headers);
  const env = cloudOptions?.env ?? process.env;
  decorate(provider, target, headers, env);
  if (provider.protocol === 'azure' && provider.azure?.apiVersion && !target.searchParams.has('api-version')) {
    target.searchParams.set('api-version', provider.azure.apiVersion);
  }
  if (provider.protocol === 'azure' && provider.auth === 'api-key') {
    const bearer = headers.get('authorization');
    if (bearer && /^Bearer\s+/i.test(bearer) && !headers.has('api-key')) {
      headers.set('api-key', bearer.replace(/^Bearer\s+/i, ''));
      headers.delete('authorization');
    }
  }
  let payload: BodyInit | null | undefined = init.body;
  // Body yêu cầu kích thước lớn được nén zstd ở những provider yêu cầu (ADR 0047).
  if (provider.requestEncoding === 'zstd' && typeof payload === 'string' && Buffer.byteLength(payload) > 256 * 1024) {
    payload = new Uint8Array(await Bun.zstdCompress(new TextEncoder().encode(payload))) as unknown as BodyInit;
    headers.set('content-encoding', 'zstd');
  }
  if (provider.protocol === 'bedrock' && provider.auth === 'aws-sigv4') {
    const credentials = resolveAwsCredentials({
      profile: provider.aws?.profile,
      env,
      homeDir: cloudOptions?.homeDir,
      onSecret: cloudOptions?.onSecret,
    });
    const region = inferAwsRegion(provider, base.hostname, env);
    signAwsSigV4({
      method: init.method ?? 'GET',
      url: target,
      headers,
      body: toSignableBody(payload),
      service: 'bedrock',
      region,
      credentials,
      now: cloudOptions?.now?.(),
    });
  }
  return {headers, payload};
}
