import {FutrynError, ProviderBillingError} from '@cosmew/contracts';
import type {AccountVerificationFailure, FutrynClient} from '@cosmew/sdk';

type HeadlessSelectionFailure = {ok: false; error: FutrynError; exitCode: number};

export function headlessSelectionFailure(failure: AccountVerificationFailure): HeadlessSelectionFailure {
  if (failure.reason === 'billing')
    return {ok: false, error: new ProviderBillingError(failure.providerHint), exitCode: 3};
  const codes = {auth: 'AUTH', 'no-account': 'AUTH', network: 'TRANSPORT', model: 'NOT_FOUND'} as const;
  return {
    ok: false,
    error: new FutrynError(codes[failure.reason]),
    exitCode: failure.reason === 'no-account' || failure.reason === 'model' ? 2 : 1,
  };
}

/** Validate the current SDK selection with the same small provider request for exec and ACP. */
export async function verifyHeadlessSelection(
  client: FutrynClient,
  signal?: AbortSignal,
  reuseRecent = false,
): Promise<{ok: true; cached?: true} | HeadlessSelectionFailure> {
  const status = client.status();
  if (!status.activeAccount || status.activeAccount.status === 'logged-out' || !status.selection)
    return headlessSelectionFailure({ok: false, reason: 'no-account'});

  const verification = await client.verifyAccount(signal, {reuseRecent});
  if (signal?.aborted) return {ok: false, error: new FutrynError('CANCELLED'), exitCode: 1};
  return verification.ok ? verification : headlessSelectionFailure(verification);
}

/** Stop waiting on cancellation without interrupting a refresh shared by other consumers. */
export async function waitForHeadlessMetadata(
  metadata: Promise<void> | undefined,
  signal?: AbortSignal,
): Promise<void> {
  if (!metadata || !signal) return metadata;
  let cancel: () => void = () => {};
  try {
    await Promise.race([
      metadata,
      new Promise<void>(resolve => {
        cancel = resolve;
        signal.addEventListener('abort', cancel, {once: true});
        if (signal.aborted) resolve();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', cancel);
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
