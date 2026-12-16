import {createSignal, onCleanup, onMount, type Accessor} from 'solid-js';
import {FutrynError, ProviderBillingError, type ModelEvent} from '@cosmew/contracts';
import {useClient} from '../../contexts/client';
import {callClient, isRemoteClient} from '../../platform/client-call';
import type {RemoteCosmewClient} from '@cosmew/sdk';
import {safeText} from '../../ui/primitives/text-layout';
import type {useTranscript} from '../transcript/use-transcript';

/** Vòng đời turn do shell sở hữu. Khi được chấp nhận sẽ giải phóng trình soạn thảo; khi hoàn tất sẽ xả hộp thư bền vững. */
export function useSubmission(options: {
  detachOnExit?: boolean;
  ready: Accessor<boolean>;
  transcript: ReturnType<typeof useTranscript>;
  notice(text: string): void;
  open(route: string): void;
  event?(event: ModelEvent): void;
  settled?(): void;
}) {
  const client = useClient();
  const remote = options.detachOnExit && isRemoteClient(client) ? (client as RemoteCosmewClient) : undefined;
  const detachReads = new AbortController();
  const [busy, setBusy] = createSignal(false);
  let active: AbortController | undefined;
  let mounted = true;
  let closing = false;
  let sendNow = false;
  let scheduled = false;
  let pending: Promise<{error: unknown} | void> = Promise.resolve();
  const cancel = () => {
    active?.abort();
    options.transcript.flush();
    if (scheduled) void callClient(client, 'stopScheduledJob', 'all', undefined, 'Cancelled with Esc').catch(() => {});
  };
  const detach = () => {
    closing = true;
    detachReads.abort();
    options.transcript.flush();
  };
  onCleanup(() => {
    mounted = false;
    if (remote) detach();
    else {
      cancel();
      client.setScheduledTurnExecutor(undefined);
    }
  });
  const submit = async (text: string, label?: string, fromQueue = false): Promise<boolean> => {
    const release = async () => {
      if (fromQueue && !closing) await callClient(client, 'releaseQueuedMessage');
    };
    if (!options.ready() || !mounted || closing || active || !client.toolsEnabled()) {
      await release();
      return false;
    }
    const {activeAccount, selection} = client.status();
    const signedIn = activeAccount && activeAccount.status !== 'logged-out';
    if (!signedIn || !selection) {
      options.notice(
        signedIn ? 'Select a model to send. Your draft is still here.' : 'Sign in to send. Your draft is still here.',
      );
      options.open(signedIn ? 'models' : 'connect');
      await release();
      return false;
    }
    const controller = new AbortController();
    active = controller;
    setBusy(true);
    controller.signal.addEventListener('abort', options.transcript.flush, {once: true});
    pending = (async () => {
      let prompt: string | undefined = text;
      while (
        prompt !== undefined &&
        (prompt.trim() || client.imageAttachments().length) &&
        !closing &&
        !controller.signal.aborted
      ) {
        const scheduledPrompt = label !== undefined;
        const display = [label ?? prompt, ...client.imageAttachments().map(image => image.label)]
          .filter(Boolean)
          .join('\n');
        label = undefined;
        options.transcript.begin(display, undefined, client.status().selection?.modelId);
        try {
          const stream = remote
            ? remote.sendMessage(prompt, {
                signal: controller.signal,
                detachSignal: detachReads.signal,
                cancelOnReturn: false,
              })
            : client.sendMessage(prompt, {signal: controller.signal});
          for await (const event of stream) {
            if (!mounted || (remote && closing)) break;
            options.transcript.applyEvent(event);
            options.event?.(event);
          }
          if (mounted && !detachReads.signal.aborted)
            options.transcript.finish({cancelled: controller.signal.aborted || sendNow});
        } catch (error) {
          if (mounted && !detachReads.signal.aborted)
            options.transcript.finish(
              controller.signal.aborted || sendNow || (error instanceof FutrynError && error.code === 'CANCELLED')
                ? {cancelled: true}
                : {error: requestFailure(error)},
            );
          if (scheduledPrompt) return {error};
          break; // Turn bị từ chối trước khi tiếp nhận có thể để lại mục hộp thư ở trạng thái chờ.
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
  };
  const attach = (streamId: string) => {
    if (!remote || !mounted || closing || active) return;
    const controller = new AbortController();
    active = controller;
    setBusy(true);
    const display = remote.activeStreamPrompt() || 'Running turn';
    pending = (async () => {
      let received = false;
      try {
        for await (const event of remote.attachActiveStream(streamId, {
          signal: controller.signal,
          detachSignal: detachReads.signal,
          cancelOnReturn: false,
        })) {
          if (!mounted || closing) return;
          if (!received) {
            received = true;
            options.transcript.begin(display, undefined, client.status().selection?.modelId);
          }
          options.transcript.applyEvent(event);
          options.event?.(event);
        }
        if (!mounted || closing) return;
        if (received) options.transcript.finish({cancelled: controller.signal.aborted});
        else options.transcript.reset();
      } catch (error) {
        if (!mounted || closing) return;
        if (received) {
          options.transcript.finish(controller.signal.aborted ? {cancelled: true} : {error: requestFailure(error)});
        } else if (!controller.signal.aborted) options.notice(requestFailure(error));
      } finally {
        active = undefined;
        if (mounted && !closing) {
          options.settled?.();
          setBusy(false);
        }
      }
      if (!controller.signal.aborted) await drain().catch(error => options.notice(requestFailure(error)));
    })();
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
    if (remote) return;
    client.setScheduledTurnExecutor(async (job, iteration, signal) => {
      signal.throwIfAborted();
      const before = client.status().usage?.costUSD ?? 0;
      const abort = () => cancel();
      signal.addEventListener('abort', abort, {once: true});
      scheduled = true;
      try {
        const label = `[${job.kind} ${job.id} #${iteration}/${job.maxIterations}] ${job.prompt.replace(/\s+/g, ' ').slice(0, 64)}`;
        if (!(await submit(job.prompt, label))) throw new FutrynError(signal.aborted ? 'CANCELLED' : 'POLICY');
        const failure = await pending;
        signal.throwIfAborted();
        if (failure) throw failure.error;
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
  return {submit, attach, detach, cancel, busy, drain, sendQueuedNow, shutdown, completion: () => pending};
}

const recovery: Partial<Record<FutrynError['code'], {cause: string; action: string}>> = {
  RATE_LIMIT: {cause: 'Provider rate limit reached.', action: 'Wait, then Up and Enter to retry.'},
  AUTH: {cause: 'Provider sign-in failed.', action: 'Use /login or /model.'},
  TRANSPORT: {cause: 'Provider connection failed.', action: 'Check the connection and retry.'},
  POLICY: {cause: 'Policy blocked this request.', action: 'Use /model to choose an allowed model.'},
  PROVIDER_BILLING: {cause: 'Provider credits or quota ran out.', action: 'Check billing or use /model.'},
  NOT_FOUND: {cause: 'Provider or model was not found.', action: 'Use /model to pick another model.'},
  FORBIDDEN: {cause: 'Provider denied access.', action: 'Check access or use /model.'},
  UNSUPPORTED: {cause: 'Model or setting is unsupported.', action: 'Check /model and /effort.'},
  INVALID_INPUT: {cause: 'The request was rejected as invalid.', action: 'Check /effort, /model or /doctor.'},
  CONTEXT_LIMIT: {cause: 'The model context window is full.', action: 'Use /compact before retrying.'},
  OUTPUT_LIMIT: {
    cause: 'The response reached the model output limit.',
    action: 'The partial response was kept. Ask to continue from the last completed section.',
  },
  BUDGET: {cause: 'The local cost limit blocked the turn.', action: 'Use /model to review model pricing.'},
  TIMEOUT: {cause: 'The provider request timed out.', action: 'Check the connection and retry.'},
};

const MAX_ERROR_DETAIL_CHARS = 180;

function redactErrorText(text: string): string {
  return safeText(text)
    .replace(/\b((?:Bearer|Basic|Digest|Token|ApiKey)\s+)([^\s"',;]+)/gi, '$1[REDACTED]')
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+):([^/\s@]+)@/gi, '$1:[REDACTED]@')
    .replace(
      /\b(?:sk-|rk-|pk-|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|npm_|pypi-|AIza[0-9A-Za-z_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|ak_|pat_)[^\s"',;)\]}]+/g,
      '[REDACTED]',
    )
    .replace(
      /(\b(?:api[_-]?key|secret|token|password|passwd|pwd|authorization)\b\s*[:=]\s*)([^\s,;'"}\]]+)/gi,
      '$1[REDACTED]',
    );
}

function errorDetail(error: unknown, cause: string, hint?: string): string | undefined {
  if (!(error instanceof Error) || !error.message) return undefined;
  let cleaned = redactErrorText(error.message).replace(/\s+/g, ' ').trim();
  if (hint) {
    const cleanHint = redactErrorText(hint).replace(/\s+/g, ' ').trim();
    if (cleanHint) {
      cleaned = cleaned.replace(`Provider says: ${cleanHint}`, '').replace(/\s+/g, ' ').trim();
    }
  }
  if (!cleaned) return undefined;
  const normalize = (value: string) =>
    value
      .replace(/[.!?]+$/, '')
      .trim()
      .toLowerCase();
  if (normalize(cleaned) === normalize(cause)) return undefined;
  return cleaned.length > MAX_ERROR_DETAIL_CHARS ? `${cleaned.slice(0, MAX_ERROR_DETAIL_CHARS - 1)}…` : cleaned;
}

export function requestFailure(error: unknown): string {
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
  const hint =
    error instanceof ProviderBillingError ? redactErrorText(error.providerHint ?? '') || undefined : undefined;
  const detail = errorDetail(error, cause, hint);
  const statusLine = detail ? `Request failed [${code}] ${detail}` : `Request failed [${code}].`;
  return [cause, hint && `Provider says: ${hint}`, wait > 0 ? undefined : action, retry, toolAccess, statusLine]
    .filter(Boolean)
    .join('\n');
}
