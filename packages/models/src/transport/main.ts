import {
  FutrynError,
  ProviderBillingError,
  type Account,
  type CredentialVault,
  type NetworkPolicy,
  type Provider,
} from '@cosmew/contracts';
import {resolveAwsCredentials} from '../auth/aws-auth';
import type {GoogleAdcTokenProvider} from '../auth/google-auth';
import {
  inspectProbeStream,
  isAllowedBedrockCatalogTarget,
  prepareSignedRequest,
  resolveDefaultGoogleAdc,
  type CloudTransportOptions,
  type TokenSource,
} from './cloud-signing';
import {
  billingHint,
  billingMarker,
  cacheControlRejectionMarker,
  encryptedHistoryMarker,
  fastModeRejectionMarker,
  isContextLimitError,
  normalizeError,
  promptCacheRetentionRejectionMarker,
  readErrorFields,
  retryDelay,
  statusError,
  wait,
  type InputRejectionFlag,
} from './errors';

export class ProviderTransport {
  private readonly defaultGoogleAdc: GoogleAdcTokenProvider;
  constructor(
    readonly provider: Provider,
    readonly account: Account,
    private readonly vault: CredentialVault,
    private readonly policy: NetworkPolicy,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly tokenSource?: TokenSource,
    readonly sanitizeErrorText?: (text: string) => string,
    private readonly cloudOptions?: CloudTransportOptions,
  ) {
    this.defaultGoogleAdc = resolveDefaultGoogleAdc(provider, account, fetchImpl, cloudOptions);
  }
  /** True khi transport này dùng nguồn thông tin xác thực ngắn hạn hỗ trợ vô hiệu hóa và lấy lại khi gặp HTTP 401. */
  canInvalidateCredential(): boolean {
    if (this.provider.auth === 'google-adc') return true;
    if (this.provider.auth === 'command' || this.provider.auth === 'oauth') {
      return Boolean(this.cloudOptions?.invalidateCredential || this.tokenSource?.invalidate);
    }
    return false;
  }
  /** Vô hiệu hóa thông tin xác thực ngắn hạn trong cache để lần gọi `credential()` tiếp theo lấy token mới. */
  invalidateCredential(): void {
    if (this.provider.auth === 'google-adc') {
      this.defaultGoogleAdc.invalidate();
      this.cloudOptions?.invalidateCredential?.(this.provider, this.account);
      return;
    }
    if (this.provider.auth === 'command' || this.provider.auth === 'oauth') {
      if (this.cloudOptions?.invalidateCredential) {
        this.cloudOptions.invalidateCredential(this.provider, this.account);
      } else {
        this.tokenSource?.invalidate?.(this.provider, this.account);
      }
    }
  }
  async credential(signal?: AbortSignal): Promise<string | undefined> {
    this.policy.authorize(this.provider, this.account);
    if (this.provider.auth === 'command' || this.provider.auth === 'oauth') {
      const token = await this.tokenSource?.(this.provider, this.account, signal);
      if (!token) throw new FutrynError('AUTH');
      this.cloudOptions?.onSecret?.(token);
      return token;
    }
    if (this.provider.auth === 'google-adc') {
      return this.defaultGoogleAdc.getAccessToken({
        credentialFile: this.provider.vertex?.credentialFile,
        env: this.cloudOptions?.env,
        homeDir: this.cloudOptions?.homeDir,
        fetchImpl: this.fetchImpl,
        tokenEndpointOverride: this.cloudOptions?.googleTokenEndpointOverride,
        now: this.cloudOptions?.now ? () => this.cloudOptions!.now!().getTime() : undefined,
        onSecret: this.cloudOptions?.onSecret,
        signal,
      });
    }
    if (this.provider.auth === 'aws-sigv4') {
      // Kiểm tra sớm thông tin xác thực AWS để lỗi thiếu thông tin hiện ra dưới dạng AUTH trước khi gọi SDK.
      resolveAwsCredentials({
        profile: this.provider.aws?.profile,
        env: this.cloudOptions?.env,
        homeDir: this.cloudOptions?.homeDir,
        onSecret: this.cloudOptions?.onSecret,
      });
      return undefined;
    }
    const key = await this.vault.get(this.account.credential);
    if (this.provider.auth === 'api-key' && !key) throw new FutrynError('AUTH');
    if (key) this.cloudOptions?.onSecret?.(key);
    return key;
  }
  /** `onActivity` chạy khi header tới và trên mỗi chunk body (theo dõi idle-timeout). */
  async request(
    url: string | URL | Request,
    init: RequestInit = {},
    limit = 4 * 1024 * 1024,
    onActivity?: () => void,
  ): Promise<Response> {
    this.policy.authorize(this.provider, this.account);
    const target = new URL(url instanceof Request ? url.url : url.toString());
    const base = new URL(this.provider.baseURL);
    const allowedBedrockControl = isAllowedBedrockCatalogTarget(this.provider, target);
    const allowedPath =
      allowedBedrockControl ||
      target.pathname.startsWith(base.pathname.replace(/\/$/, '') + '/') ||
      (this.provider.catalog === 'ollama' && target.pathname === '/api/tags');
    if (
      (!allowedBedrockControl && target.origin !== base.origin) ||
      !allowedPath ||
      target.username ||
      target.password ||
      target.hash ||
      target.searchParams.has('key')
    )
      throw new FutrynError('POLICY');
    const {headers, payload} = await prepareSignedRequest({
      provider: this.provider,
      target,
      base,
      init,
      cloudOptions: this.cloudOptions,
    });
    let response: Response;
    const firstBodyChunk = this.cloudOptions?.observeRequest?.();
    try {
      response = await this.fetchImpl(target, {...init, body: payload, headers, redirect: 'error'});
    } catch {
      throw init.signal?.aborted ? normalizeError(null, init.signal) : new FutrynError('TRANSPORT', true);
    }
    onActivity?.();
    if (!response.ok) {
      const contextStatus = response.status === 400 || response.status === 413 || response.status === 422;
      let providerDetail: string | undefined;
      if (contextStatus || [402, 403, 429].includes(response.status)) {
        const {message, markers, rawBody} = await readErrorFields(response, onActivity);
        if (init.signal?.aborted) throw normalizeError(null, init.signal);
        if (contextStatus) {
          if (isContextLimitError(markers, message, rawBody)) throw new FutrynError('CONTEXT_LIMIT');
          const matchesError = (pattern: RegExp) =>
            pattern.test(message) || markers.some(m => pattern.test(m)) || pattern.test(rawBody);
          const safeHint = this.sanitizeErrorText ? billingHint(message, this.sanitizeErrorText) : undefined;
          const inputRejections: ReadonlyArray<readonly [RegExp, InputRejectionFlag, string]> = [
            [
              encryptedHistoryMarker,
              'encryptedHistory',
              'This conversation contains encrypted history for the original account.',
            ],
            [
              cacheControlRejectionMarker,
              'cacheControlRejected',
              'Provider rejected cache_control prompt caching fields.',
            ],
            [
              promptCacheRetentionRejectionMarker,
              'promptCacheRetentionRejected',
              'Provider rejected prompt_cache_retention field.',
            ],
            [fastModeRejectionMarker, 'fastModeRejected', 'Provider rejected Fast Mode speed field.'],
          ];
          const matchedRejections = inputRejections.filter(([pattern]) => matchesError(pattern));
          if (matchedRejections.length > 0) {
            const err = new FutrynError('INVALID_INPUT');
            const notes: string[] = [];
            for (const [, flag, fallback] of matchedRejections) {
              (err as unknown as Partial<Record<InputRejectionFlag, boolean>>)[flag] = true;
              notes.push(fallback);
            }
            const joinedNotes = notes.join(' ');
            err.message =
              safeHint && matchedRejections.every(([pattern]) => pattern.test(safeHint))
                ? safeHint
                : safeHint
                  ? `${joinedNotes} Provider says: ${safeHint}`
                  : joinedNotes;
            throw err;
          }
          providerDetail = safeHint;
        } else if (
          response.status === 402 ||
          [...markers, message].some(text => billingMarker.test(text.replaceAll('_', ' ')))
        ) {
          this.policy.authorize(this.provider, this.account);
          throw new ProviderBillingError(this.sanitizeErrorText && billingHint(message, this.sanitizeErrorText));
        }
      } else {
        await response.body?.cancel();
      }
      const retryMsHeader = response.headers.get('retry-after-ms');
      const retryMs = retryMsHeader && /^\d+(?:\.\d+)?$/.test(retryMsHeader) ? Number(retryMsHeader) : NaN;
      const retry = Number.isFinite(retryMs)
        ? String(Math.min(30000, retryMs) / 1000)
        : response.headers.get('retry-after');
      const err = statusError(response.status, retry);
      if (err.code === 'INVALID_INPUT' && providerDetail) {
        err.message = `${err.message} Provider says: ${providerDetail}`;
      }
      throw err;
    }
    if (!response.body) throw new FutrynError('PROTOCOL');
    const reader = response.body.getReader();
    const acceptProbe = this.cloudOptions?.acceptProbeStream;
    let inspectProbe =
      acceptProbe &&
      response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream'
        ? inspectProbeStream()
        : undefined;
    let size = 0;
    let controller: ReadableStreamDefaultController<Uint8Array>;
    let cancelled = false;
    const fail = async (error: unknown) => {
      await reader.cancel().catch(() => {});
      if (cancelled) return;
      controller.error(
        error instanceof FutrynError
          ? error
          : init.signal?.aborted
            ? normalizeError(null, init.signal)
            : new FutrynError('TRANSPORT', true),
      );
    };
    // Tái sử dụng cả hai handler cho mỗi lần đọc. Giữ nguyên byte view gốc,
    // để bộ giải mã streaming duy nhất của provider tự quản lý UTF-8 và khung SSE.
    const forward = (chunk: Awaited<ReturnType<typeof reader.read>>) => {
      if (cancelled) return;
      try {
        this.policy.authorize(this.provider, this.account);
        onActivity?.();
        if (chunk.done) {
          controller.close();
          return;
        }
        if (size === 0 && chunk.value.byteLength > 0) firstBodyChunk?.();
        size += chunk.value.byteLength;
        if (size > limit) return fail(new FutrynError('PROTOCOL'));
        if (inspectProbe) {
          const result = inspectProbe(chunk.value);
          if (result !== 'pending') inspectProbe = undefined;
          if (result === 'failed') return fail(new FutrynError('PROTOCOL'));
          if (result === 'accept' && !init.signal?.aborted) {
            acceptProbe?.();
            return fail(new FutrynError('CANCELLED'));
          }
        }
        controller.enqueue(chunk.value);
      } catch (error) {
        return fail(error);
      }
    };
    const body = new ReadableStream<Uint8Array>(
      {
        start(value) {
          controller = value;
        },
        pull() {
          return reader.read().then(forward, fail);
        },
        cancel(reason) {
          cancelled = true;
          return reader.cancel(reason);
        },
      },
      {highWaterMark: 0},
    );
    return new Response(body, {status: response.status, headers: response.headers});
  }
  async json(path: string, signal?: AbortSignal): Promise<unknown> {
    const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(this.provider.timeoutMs)]);
    const buildHeaders = (key: string | undefined): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (key) {
        if (this.provider.protocol === 'anthropic') {
          headers['x-api-key'] = key;
          headers['anthropic-version'] = '2023-06-01';
        } else if (
          this.provider.protocol === 'gemini' ||
          ((this.provider.protocol === 'vertex' || this.provider.protocol === 'vertex-anthropic') &&
            this.provider.auth === 'api-key')
        ) {
          headers['x-goog-api-key'] = key;
        } else if (this.provider.protocol === 'azure' && this.provider.auth === 'api-key') {
          headers['api-key'] = key;
        } else {
          headers.authorization = `Bearer ${key}`;
        }
      }
      return headers;
    };
    const url = /^https?:\/\//.test(path)
      ? path
      : path.startsWith('/api/')
        ? new URL(path, this.provider.baseURL).href
        : this.provider.baseURL.replace(/\/$/, '') + '/' + path;
    let authRefreshed = false;
    let retryAttempt = 0;
    for (;;) {
      const key = await this.credential(combined);
      const headers = buildHeaders(key);
      try {
        return await (await this.request(url, {headers, signal: combined})).json();
      } catch (error) {
        const safe = normalizeError(error, combined);
        if (safe.code === 'AUTH' && !authRefreshed && this.canInvalidateCredential() && !combined.aborted) {
          authRefreshed = true;
          this.invalidateCredential();
          continue;
        }
        if (!safe.retryable || retryAttempt >= 2 || combined.aborted) throw safe;
        await wait(retryDelay(retryAttempt, safe.retryAfterMs), combined);
        retryAttempt++;
      }
    }
  }
}
