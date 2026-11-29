import {createSignal, onCleanup, onMount, type Accessor} from 'solid-js';
import {FutrynError, type ModelEvent} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {callClient} from '../../hooks/client-call';
import {verificationMessage} from '../../../core/features/startup-gate/logic';
import type {useTranscript} from '../transcript';

/** Shell-owned turn lifecycle. Acceptance releases the editor; completion drains the durable inbox. */
export function useSubmission(options: {
  ready: Accessor<boolean>;
  transcript: ReturnType<typeof useTranscript>;
  notice(text: string): void;
  open(route: string): void;
  accepted(): void;
  event?(event: ModelEvent): void;
  settled?(): void;
}) {
  const client = useClient();
  const [busy, setBusy] = createSignal(false);
  const [checking, setChecking] = createSignal(false);
  let active: AbortController | undefined;
  let mounted = true;
  let closing = false;
  let sendNow = false;
  let scheduled = false;
  let pending: Promise<void> = Promise.resolve();
  const cancel = () => {
    active?.abort();
    options.transcript.flush();
    if (scheduled) void callClient(client, 'stopScheduledJob', 'all', undefined, 'Cancelled with Esc').catch(() => {});
  };
  onCleanup(() => {
    mounted = false;
    cancel();
    client.setScheduledTurnExecutor(undefined);
  });
  const submit = async (text: string, label?: string, fromQueue = false): Promise<boolean> => {
    const release = async () => {
      if (fromQueue && !closing) await callClient(client, 'releaseQueuedMessage');
    };
    if (!options.ready() || !mounted || closing || active || !client.toolsEnabled()) {
      await release();
      return false;
    }
    const controller = new AbortController();
    active = controller;
    setChecking(true);
    const verify = client.verifyAccount(controller.signal);
    pending = verify.then(
      () => {},
      () => {},
    );
    let accepted = false;
    try {
      let result: Awaited<typeof verify>;
      try {
        result = await verify;
      } catch {
        if (!mounted || controller.signal.aborted) return false;
        options.notice(verificationMessage('network'));
        options.open('accounts');
        return false;
      }
      if (!mounted || closing || controller.signal.aborted) return false;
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
      accepted = true;
      controller.signal.addEventListener('abort', options.transcript.flush, {once: true});
      pending = (async () => {
        let prompt: string | undefined = text;
        while (
          prompt !== undefined &&
          (prompt.trim() || client.imageAttachments().length) &&
          !closing &&
          !controller.signal.aborted
        ) {
          const display = [label ?? prompt, ...client.imageAttachments().map(image => image.label)]
            .filter(Boolean)
            .join('\n');
          label = undefined;
          options.transcript.begin(display, undefined, client.status().selection?.modelId);
          try {
            for await (const event of client.sendMessage(prompt, {signal: controller.signal})) {
              if (!mounted) break;
              options.transcript.applyEvent(event);
              options.event?.(event);
            }
            if (mounted) options.transcript.finish({cancelled: controller.signal.aborted || sendNow});
          } catch (error) {
            if (mounted)
              options.transcript.finish(
                controller.signal.aborted || sendNow || (error instanceof FutrynError && error.code === 'CANCELLED')
                  ? {cancelled: true}
                  : {error: requestFailure(error)},
              );
          }
          prompt = closing || controller.signal.aborted ? undefined : await callClient(client, 'takeQueuedMessage');
          if (
            prompt !== undefined &&
            (closing || controller.signal.aborted || (!prompt.trim() && !client.imageAttachments().length))
          ) {
            if (!closing) await callClient(client, 'releaseQueuedMessage');
            prompt = undefined;
          }
        }
      })()
        .catch(error => {
          if (mounted && !closing) options.notice(requestFailure(error));
        })
        .finally(() => {
          active = undefined;
          if (mounted) {
            options.settled?.();
            setBusy(false);
          }
          if (sendNow) {
            sendNow = false;
            if (mounted && !closing) void drain();
          }
        });
      return true;
    } finally {
      if (!accepted) {
        if (active === controller) active = undefined;
        await release();
      }
      if (mounted) setChecking(false);
    }
  };
  const drain = async () => {
    if (closing || active || !mounted || !options.ready()) return;
    const next = await callClient(client, 'takeQueuedMessage');
    if (next !== undefined) await submit(next, undefined, true);
  };
  const sendQueuedNow = async () => {
    if (!client.queuedInput().length) {
      options.notice('Nothing queued to send.');
      return;
    }
    const disposition = await callClient(client, 'sendQueuedNow');
    if (disposition === 'interrupted') sendNow = true;
    else if (disposition === 'idle') await drain();
  };
  onMount(() => {
    client.setScheduledTurnExecutor(async (job, iteration, signal) => {
      signal.throwIfAborted();
      const before = client.status().usage?.costUSD ?? 0;
      const abort = () => cancel();
      signal.addEventListener('abort', abort, {once: true});
      scheduled = true;
      try {
        const label = `[${job.kind} ${job.id} #${iteration}/${job.maxIterations}] ${job.prompt.replace(/\s+/g, ' ').slice(0, 64)}`;
        if (!(await submit(job.prompt, label))) throw new FutrynError(signal.aborted ? 'CANCELLED' : 'POLICY');
        await pending;
        signal.throwIfAborted();
        return {
          text:
            client.activeSession()?.messages.findLast(message => message.role === 'assistant' && message.content)
              ?.content ?? '',
          costUSD: Math.max(0, (client.status().usage?.costUSD ?? before) - before),
        };
      } finally {
        scheduled = false;
        signal.removeEventListener('abort', abort);
      }
    });
  });
  const shutdown = async () => {
    closing = true;
    cancel();
    try {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 250);
        timer.unref?.();
        void Promise.allSettled([
          callClient(client, 'stopScheduledJob', 'all', undefined, 'TUI shutdown'),
          pending,
        ]).finally(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    } finally {
      client.setScheduledTurnExecutor(undefined);
    }
  };
  return {submit, cancel, busy, checking, drain, sendQueuedNow, shutdown, completion: () => pending};
}

const recovery: Partial<Record<FutrynError['code'], {cause: string; action: string}>> = {
  RATE_LIMIT: {cause: 'Provider rate limit reached.', action: 'Wait, then Up and Enter to retry.'},
  AUTH: {cause: 'Provider sign-in failed.', action: 'Use /login or /switch.'},
  TRANSPORT: {cause: 'Provider connection failed.', action: 'Check the connection and retry.'},
  POLICY: {cause: 'Policy blocked this request.', action: 'Use /model to choose an allowed model.'},
  PROVIDER_BILLING: {cause: 'Provider credits or quota ran out.', action: 'Check billing or use /switch.'},
  NOT_FOUND: {cause: 'Provider or model was not found.', action: 'Use /model to pick another model.'},
  FORBIDDEN: {cause: 'Provider denied access.', action: 'Check access or use /switch.'},
  UNSUPPORTED: {cause: 'Model or setting is unsupported.', action: 'Check /model and /effort.'},
  INVALID_INPUT: {cause: 'The request was rejected as invalid.', action: 'Check /effort, /model or /doctor.'},
  CONTEXT_LIMIT: {cause: 'The model context window is full.', action: 'Use /compact before retrying.'},
  BUDGET: {cause: 'The local cost limit blocked the turn.', action: 'Use /model to review model pricing.'},
  TIMEOUT: {cause: 'The provider request timed out.', action: 'Check the connection and retry.'},
};

function requestFailure(error: unknown): string {
  const code = error instanceof FutrynError ? error.code : 'ERROR';
  const fallback = {cause: 'The request failed.', action: 'Run /doctor for safe diagnostics.'};
  const {cause, action} = code === 'ERROR' ? fallback : (recovery[code] ?? fallback);
  const wait = error instanceof FutrynError && error.retryAfterMs != null ? Math.ceil(error.retryAfterMs / 1000) : 0;
  const retry =
    wait > 0
      ? `Wait ${wait} s, then Up and Enter to retry.`
      : code === 'TRANSPORT' || code === 'TIMEOUT'
        ? 'Up then Enter retries the request.'
        : undefined;
  const toolAccess = code === 'INVALID_INPUT' ? 'Tool access was not changed.' : undefined;
  return [cause, wait > 0 ? undefined : action, retry, toolAccess, `Request failed [${code}].`]
    .filter(Boolean)
    .join('\n');
}
