import {lookup} from 'node:dns/promises';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {isIP} from 'node:net';
import {domainAllowed, FutrynError, validateHookHttpUrl, type ConfiguredHook} from '@cosmew/contracts';
import {clipBytes} from '../limits';
import {filterPublicResolvedAddresses, isPublicAddress, pinnedLookup, type ResolvedAddress} from '../ssrf-guard';
import {ensurePluginDataDirectory, expandPluginDataPlaceholders} from './env-and-payload';
import {
  hookRunError,
  MAX_HOOK_ERROR_BYTES,
  MAX_HOOK_OUTPUT_BYTES,
  type HookRuntimeContext,
  type RawHookRun,
} from './types';

export function findDisallowedHeaderEnvVars(
  headers: Record<string, string> | undefined,
  allowedEnvVars: readonly string[] | undefined,
): Array<{header: string; varName: string}> {
  if (!headers) return [];
  const allowSet = new Set(allowedEnvVars ?? []);
  const findings: Array<{header: string; varName: string}> = [];
  const seen = new Set<string>();
  for (const [header, template] of Object.entries(headers)) {
    const pattern = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(template)) !== null) {
      const varName = (match[1] ?? match[2])!;
      if (allowSet.has(varName)) continue;
      const key = `${header}:${varName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({header, varName});
    }
  }
  return findings;
}

export function expandHttpHeaderEnvVars(
  template: string,
  allowedEnvVars: ReadonlySet<string>,
  sourceEnv: NodeJS.ProcessEnv,
): string {
  return template
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, braced, bare) => {
      const varName = (braced ?? bare) as string;
      if (/^(?:COSMEW|FUTRYN|HANNES)_/i.test(varName)) return '';
      if (!allowedEnvVars.has(varName)) return '';
      const rawValue = sourceEnv[varName];
      return typeof rawValue === 'string' ? rawValue : '';
    })
    .replace(/[\r\n\u0000]/g, '');
}

export function postJsonPinned(
  url: URL,
  address: ResolvedAddress,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal,
): Promise<{status: number; body: string}> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new FutrynError('CANCELLED'));
      return;
    }
    let settled = false;
    const finishResolve = (value: {status: number; body: string}) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finishReject = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const bodyBuffer = Buffer.from(body, 'utf8');
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        agent: false,
        signal,
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(bodyBuffer.byteLength),
          Accept: 'application/json, text/plain;q=0.8',
          'Accept-Encoding': 'identity',
          'User-Agent': 'cosmew-hook/0.1.0',
        },
        lookup: pinnedLookup(address),
      },
      response => {
        const status = response.statusCode ?? 0;
        response.on('error', error => finishReject(error));
        response.on('aborted', () => finishReject(new Error('HTTP hook response aborted')));
        if (status >= 300 && status < 400) {
          finishResolve({status, body: ''});
          response.destroy();
          return;
        }
        const limit = status >= 200 && status < 300 ? MAX_HOOK_OUTPUT_BYTES : MAX_HOOK_ERROR_BYTES;
        const chunks: Buffer[] = [];
        let total = 0;
        response.on('data', (chunk: Buffer) => {
          if (settled) return;
          if (total < limit) {
            const remaining = limit - total;
            chunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
            total += Math.min(chunk.length, remaining);
          }
          if (total >= limit) {
            finishResolve({status, body: Buffer.concat(chunks).toString('utf8')});
            response.destroy();
            if (!request.destroyed) request.destroy();
          }
        });
        response.on('end', () => finishResolve({status, body: Buffer.concat(chunks).toString('utf8')}));
      },
    );
    request.on('error', error => finishReject(error));
    request.write(bodyBuffer);
    request.end();
  });
}

export async function runHttpHook(
  ctx: HookRuntimeContext,
  hook: ConfiguredHook,
  getPayloadJson: () => string,
  timeoutMs: number,
  pluginDataDir: string | undefined,
  sandbox: {enabled: boolean; allowedDomains: readonly string[]},
  signal?: AbortSignal,
): Promise<RawHookRun> {
  const depthState = ctx.causalDepth.getStore();
  if (depthState && (depthState.mcpDepth > 0 || depthState.evalDepth > 0)) {
    return hookRunError('Skipped recursive HTTP hook.');
  }
  const preparedDataDir = ensurePluginDataDirectory(pluginDataDir);
  const rawUrl = expandPluginDataPlaceholders(hook.httpUrl ?? hook.command, preparedDataDir).trim();
  const urlCheck = validateHookHttpUrl(rawUrl);
  if (!urlCheck.ok) {
    return hookRunError(`Blocked HTTP hook: ${urlCheck.reason}.`);
  }
  const {url, loopback} = urlCheck;
  const cleanHost = url.hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '');
  if (sandbox.enabled && !loopback && !domainAllowed(cleanHost, sandbox.allowedDomains)) {
    return hookRunError(`Skipped HTTP hook: host "${cleanHost}" is not in sandbox.network.allowedDomains.`);
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, {once: true});

  const resolveHost = ctx.options.resolveHost ?? (host => lookup(host, {all: true, verbatim: true}));
  const resolveWithSignal = async (host: string): Promise<ResolvedAddress[]> => {
    if (controller.signal.aborted) {
      throw signal?.aborted ? new FutrynError('CANCELLED') : new Error('DNS resolution timed out.');
    }
    return await new Promise<ResolvedAddress[]>((resolveDns, rejectDns) => {
      const onCancel = () => {
        rejectDns(signal?.aborted ? new FutrynError('CANCELLED') : new Error('DNS resolution timed out.'));
      };
      controller.signal.addEventListener('abort', onCancel, {once: true});
      resolveHost(host).then(
        res => {
          controller.signal.removeEventListener('abort', onCancel);
          resolveDns(res);
        },
        err => {
          controller.signal.removeEventListener('abort', onCancel);
          rejectDns(err);
        },
      );
    });
  };

  try {
    let addresses: ResolvedAddress[];
    if (loopback) {
      if (cleanHost === '127.0.0.1') {
        addresses = [{address: '127.0.0.1', family: 4}];
      } else if (cleanHost === '::1') {
        addresses = [{address: '::1', family: 6}];
      } else {
        try {
          const resolved = await resolveWithSignal(cleanHost);
          if (resolved.some(addr => addr.address !== '127.0.0.1' && addr.address !== '::1')) {
            return hookRunError('Blocked HTTP hook SSRF policy (localhost resolved to non-loopback address).');
          }
          addresses = resolved.length
            ? resolved
            : [
                {address: '127.0.0.1', family: 4},
                {address: '::1', family: 6},
              ];
        } catch (error) {
          if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
            throw new FutrynError('CANCELLED');
          }
          if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
          addresses = [
            {address: '127.0.0.1', family: 4},
            {address: '::1', family: 6},
          ];
        }
      }
    } else if (isIP(cleanHost) !== 0) {
      if (!isPublicAddress(cleanHost)) {
        return hookRunError('Blocked HTTP hook SSRF policy (non-public IP).');
      }
      addresses = [{address: cleanHost, family: isIP(cleanHost)}];
    } else {
      let resolved: ResolvedAddress[];
      try {
        resolved = await resolveWithSignal(cleanHost);
      } catch (error) {
        if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
          throw new FutrynError('CANCELLED');
        }
        if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
        return hookRunError(`HTTP hook DNS resolution failed for "${cleanHost}".`);
      }
      const checked = filterPublicResolvedAddresses(cleanHost, resolved);
      if (!checked.ok) {
        return hookRunError(
          checked.reason === 'no-public'
            ? 'Blocked HTTP hook SSRF policy (no public IP address).'
            : 'Blocked HTTP hook SSRF policy (private or non-public address).',
        );
      }
      addresses = checked.addresses;
    }

    const allowSet = new Set(hook.allowedEnvVars ?? []);
    const sourceEnv = ctx.options.env ?? process.env;
    const headers: Record<string, string> = {};
    for (const [key, rawTemplate] of Object.entries(hook.httpHeaders ?? {})) {
      const lower = key.toLowerCase();
      if (
        lower === 'host' ||
        lower === 'content-length' ||
        lower === 'transfer-encoding' ||
        lower === 'connection' ||
        lower === 'accept-encoding'
      ) {
        continue;
      }
      const withPluginData = expandPluginDataPlaceholders(rawTemplate, preparedDataDir);
      headers[key] = expandHttpHeaderEnvVars(withPluginData, allowSet, sourceEnv);
    }

    const payloadJson = getPayloadJson();
    let lastError: unknown;
    for (const addr of addresses) {
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
      try {
        const response = await postJsonPinned(url, addr, headers, payloadJson, controller.signal);
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
        if (response.status >= 300 && response.status < 400) {
          return {
            exitCode: 1,
            stdout: '',
            stderr: `HTTP hook redirect (${response.status}) is not allowed.`,
            timedOut: false,
          };
        }
        if (response.status >= 200 && response.status < 300) {
          return {
            exitCode: 0,
            stdout: clipBytes(response.body, MAX_HOOK_OUTPUT_BYTES).text,
            stderr: '',
            timedOut: false,
          };
        }
        const detail = clipBytes(response.body.replace(/\s+/g, ' ').trim(), MAX_HOOK_ERROR_BYTES).text;
        return {
          exitCode: 1,
          stdout: '',
          stderr: `HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
          timedOut: false,
        };
      } catch (error) {
        lastError = error;
        if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
          throw new FutrynError('CANCELLED');
        }
        if (timedOut) return {exitCode: null, stdout: '', stderr: '', timedOut: true};
      }
    }
    const msg = lastError instanceof Error && lastError.message ? lastError.message : 'HTTP hook request failed.';
    return hookRunError(msg);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
