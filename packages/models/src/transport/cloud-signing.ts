import {FutrynError, type Account, type Provider} from '@cosmew/contracts';
import {resolveAwsCredentials} from '../auth/aws-auth';
import {signAwsSigV4} from '../auth/aws-sigv4';
import {GoogleAdcTokenProvider} from '../auth/google-auth';

/** Supplies the bearer token of a `command` or `oauth` provider; may optionally expose `invalidate` for HTTP 401 refresh. */
export type TokenSource = ((
  provider: Provider,
  account: Account,
  signal?: AbortSignal,
) => Promise<string | undefined>) & {
  invalidate?: (provider: Provider, account: Account) => void;
};

/**
 * Host-config request decoration (ADR 0046): query parameters, static headers and headers whose value
 * comes from an environment variable. Credential headers already set by the adapter are never replaced
 * by static headers; env headers are applied only when the variable is set and non-empty (Codex).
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

/** Inspect the first complete SSE data without consuming frames from the SDK's stream. */
export function inspectProbeStream() {
  const decoder = new TextDecoder();
  let pending = '';
  let bytes = 0;
  return (chunk: Uint8Array): 'pending' | 'accept' | 'pass' | 'failed' => {
    bytes += chunk.byteLength;
    if (bytes > 64 * 1024) return 'pass';
    pending += decoder.decode(chunk, {stream: true});
    // Hold a trailing CR across chunk boundaries so `\r\n\r` followed by `\n` in the next chunk
    // is never split prematurely as an event terminator.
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
        // Leave malformed frames and stream terminators to the SDK.
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      if (!frame || typeof frame !== 'object' || Array.isArray(frame)) {
        pending = trailingCr ? inspectable + '\r' : inspectable;
        return 'pass';
      }
      // The SDK classifies an error payload. A failure without details is a
      // protocol error even if the endpoint keeps its stream open.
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
    // Inspect all frames in this read before accepting, including any failure
    // that arrived with the initial success frame.
    return accepted ? 'accept' : 'pending';
  };
}

export interface CloudTransportOptions {
  /** Optional host diagnostic. Called at HTTP dispatch, returning a hook for the first body chunk. */
  observeRequest?: () => () => void;
  /** First-party verification only. Stop after the first successful SSE data frame. */
  acceptProbeStream?: () => void;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  onSecret?: (secret: string) => void;
  googleAdc?: GoogleAdcTokenProvider;
  googleTokenEndpointOverride?: string;
  now?: () => Date;
  /** Optional callback to invalidate short-lived cached credentials (e.g. token command or OAuth) on HTTP 401. */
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
  // Isolate tests or callers that inject custom fetch/clock overrides from the shared cache.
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

/** Controlled AWS Bedrock control-plane catalog host matching the configured Bedrock runtime endpoint. */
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
  // Large request bodies are zstd-compressed where the provider requires it (ADR 0047).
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
