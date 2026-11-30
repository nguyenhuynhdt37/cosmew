import {FutrynError, ProviderBillingError} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';

/** Validate the current SDK selection with the same small provider request for exec and ACP. */
export async function verifyHeadlessSelection(
  client: FutrynClient,
  signal?: AbortSignal,
): Promise<{error: FutrynError; exitCode: number} | undefined> {
  const status = client.status();
  if (!status.activeAccount || status.activeAccount.status === 'logged-out' || !status.selection)
    return {error: new FutrynError('AUTH'), exitCode: 2};

  const verification = await client.verifyAccount(signal);
  if (signal?.aborted) return {error: new FutrynError('CANCELLED'), exitCode: 1};
  if (!verification.ok) {
    if (verification.reason === 'billing')
      return {error: new ProviderBillingError(verification.providerHint), exitCode: 3};
    const codes = {auth: 'AUTH', 'no-account': 'AUTH', network: 'TRANSPORT', model: 'NOT_FOUND'} as const;
    return {
      error: new FutrynError(codes[verification.reason]),
      exitCode: verification.reason === 'no-account' || verification.reason === 'model' ? 2 : 1,
    };
  }
  const metadata = client.refreshModelMetadata({effortOnly: true});
  if (metadata) {
    let cancel: () => void = () => {};
    try {
      await Promise.race([
        metadata,
        new Promise<void>(resolve => {
          cancel = resolve;
          signal?.addEventListener('abort', cancel, {once: true});
          if (signal?.aborted) resolve();
        }),
      ]);
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
}

/**
 * Normalize JSON-serializable values (invoking `toJSON()` and stripping non-JSON fields)
 * before redacting every key and leaf string so escaped quotes or backslashes cannot corrupt JSON.
 */
export function redactJsonValue(value: unknown, redact: (text: string) => string): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) return undefined;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return redact(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, entry]) => [redact(key), walk(entry)]));
    }
    return node;
  };
  return walk(JSON.parse(serialized));
}
