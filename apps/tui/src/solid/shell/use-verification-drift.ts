import {createEffect, createMemo, createSignal, untrack, type Accessor} from 'solid-js';
import type {VerificationFreshness} from '@cosmew/contracts';
import type {CosmewClient} from '../contexts/client';
import type {useNotices} from '../features/notices';
import {verificationChipLabel} from '../../core/features/status/verification';
import {verificationDriftNotice} from '../../core/features/verification/logic';

export interface VerificationDriftOptions {
  client: CosmewClient;
  revision: Accessor<unknown>;
  notices: ReturnType<typeof useNotices>;
  isMounted: () => boolean;
}

export function useVerificationDrift(options: VerificationDriftOptions) {
  const {client, notices} = options;
  const verification = createMemo(() => {
    options.revision();
    return client.verification();
  });
  const verificationChip = createMemo(() => verificationChipLabel(verification()));

  // Report once per active session/turn/state when a resumed verdict's freshness settles as drifted.
  const driftReported = new Set<string>();
  const [driftResetTick, setDriftResetTick] = createSignal(0);
  let observedSessionId: string | undefined = untrack(() => client.status().activeSessionId) ?? undefined;
  let observedFreshness: {key: string; freshness?: VerificationFreshness} | undefined;

  const markResumeDriftNotice = (text: string) => {
    const freshness: VerificationFreshness | undefined = text.includes(
      'The workspace changed since the last verification.',
    )
      ? 'changed'
      : text.includes('Could not confirm that the workspace still matches.')
        ? 'unavailable'
        : undefined;
    if (!freshness) return;
    const sessionId = untrack(() => client.status().activeSessionId) ?? undefined;
    const turnId = untrack(verification).verdict?.turnId;
    if (!sessionId || !turnId) return;
    observedSessionId = sessionId;
    driftReported.add(`${sessionId}:${turnId}:${freshness}`);
  };

  const resetDrift = () => {
    driftReported.clear();
    observedSessionId = client.status().activeSessionId ?? undefined;
    observedFreshness = undefined;
    // Re-evaluate drift after any synchronous resume notice emitted right after reset().
    queueMicrotask(() => {
      if (options.isMounted()) setDriftResetTick(tick => tick + 1);
    });
  };

  createEffect(() => {
    driftResetTick();
    const snapshot = verification();
    const sessionId = untrack(() => client.status().activeSessionId) ?? undefined;
    if (sessionId !== observedSessionId) {
      driftReported.clear();
      observedSessionId = sessionId;
      observedFreshness = undefined;
    }
    const turnId = snapshot.verdict?.turnId;
    if (!sessionId || !turnId) {
      observedFreshness = undefined;
      return;
    }
    const key = `${sessionId}:${turnId}`;
    const previous = observedFreshness?.key === key ? observedFreshness.freshness : undefined;
    observedFreshness = {key, freshness: snapshot.freshness};
    // Sending a new turn also invalidates freshness; that is not workspace drift.
    if (previous === snapshot.freshness || untrack(() => client.isSending())) return;
    const text = verificationDriftNotice(snapshot.freshness);
    const reported = `${key}:${snapshot.freshness}`;
    if (!text || driftReported.has(reported)) return;
    driftReported.add(reported);
    notices.addNotice({text, severity: 'warning'});
  });

  return {
    verification,
    verificationChip,
    markResumeDriftNotice,
    resetDrift,
  };
}
