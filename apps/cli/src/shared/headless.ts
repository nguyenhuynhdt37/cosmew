import {FutrynError, ProviderBillingError} from '@cosmew/contracts';
import type {AccountVerificationFailure, CosmewClient} from '@cosmew/sdk';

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

/** Xác thực lựa chọn SDK hiện tại bằng cùng một yêu cầu gọn tới provider cho cả exec và ACP. */
export async function verifyHeadlessSelection(
  client: CosmewClient,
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

/** Ngừng chờ khi bị hủy mà không làm gián đoạn tác vụ làm mới đang dùng chung với consumer khác. */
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
