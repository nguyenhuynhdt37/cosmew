import {createSignal, onCleanup, type Accessor} from 'solid-js';
import {FutrynError} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {verificationMessage} from '../../../ink/features/startup-gate/logic';
import type {useTranscript} from '../transcript';

/** Verify before consuming the draft; the backend caches verification by credential and model. */
export function useSubmission(options: {
  ready: Accessor<boolean>;
  transcript: ReturnType<typeof useTranscript>;
  notice(text: string): void;
  open(route: string): void;
  accepted(): void;
}) {
  const client = useClient();
  const [busy, setBusy] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  let active: AbortController | undefined;
  let mounted = true;
  const cancel = () => {
    active?.abort();
  };
  onCleanup(() => {
    mounted = false;
    cancel();
  });
  const submit = async (text: string): Promise<boolean> => {
    if (!options.ready() || !mounted || active || !client.toolsEnabled()) return false;
    const controller = new AbortController();
    active = controller;
    setChecking(true);
    try {
      let result: Awaited<ReturnType<typeof client.verifyAccount>>;
      try {
        result = await client.verifyAccount(controller.signal);
      } catch {
        if (!mounted || controller.signal.aborted) return false;
        options.notice(verificationMessage('network'));
        options.open('accounts');
        return false;
      }
      if (!mounted || controller.signal.aborted) return false;
      if (!result.ok) {
        options.notice(
          result.reason === 'billing'
            ? verificationMessage(result.reason, client.status().activeAccount?.alias, result.providerHint)
            : verificationMessage(result.reason),
        );
        options.open(result.reason === 'no-account' ? 'connect' : 'accounts');
        return false;
      }
      setChecking(false);
      setBusy(true);
      options.accepted();
      options.transcript.begin(text, undefined, client.status().selection?.modelId);
      try {
        for await (const event of client.sendMessage(text, {signal: controller.signal})) {
          if (mounted) options.transcript.applyEvent(event);
        }
        if (mounted) options.transcript.finish({cancelled: controller.signal.aborted});
      } catch (error) {
        if (mounted)
          options.transcript.finish(
            controller.signal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')
              ? {cancelled: true}
              : {
                  error: `Request failed [${error instanceof FutrynError ? error.code : 'ERROR'}]. Run /doctor for safe connection diagnostics.`,
                },
          );
      }
      return true;
    } finally {
      if (active === controller) active = undefined;
      if (mounted) {
        setChecking(false);
        setBusy(false);
      }
    }
  };
  return {submit, cancel, busy, checking};
}
