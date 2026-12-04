import type {ModelInfo} from '@cosmew/contracts';

/** Fresh advisory metadata without levels is a completed lookup, not a reason to retry. */
export function needsEffortMetadata(model: ModelInfo, now = Date.now()): boolean {
  return (
    model.capabilities.reasoning !== 'unsupported' &&
    !model.reasoningEfforts?.length &&
    (model.metadataSource !== 'https://models.dev/api.json' ||
      !model.metadataFetchedAt ||
      !Number.isFinite(Date.parse(model.metadataFetchedAt)) ||
      now - Date.parse(model.metadataFetchedAt) > 24 * 60 * 60 * 1000)
  );
}

/** One bounded request per application. A cancelled caller releases its share of the request. */
export function sharedModelMetadata(fetchMetadata: (signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) {
  function start() {
    const controller = new AbortController();
    const bounded = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(5000)]);
    const flight = {
      controller,
      promise: fetchUntilAbort(fetchMetadata, bounded).finally(() => {
        flight.settled = true;
      }),
      settled: false,
      consumers: 0,
      hasUncancellableConsumer: false,
    };
    return flight;
  }

  let flight: ReturnType<typeof start> | undefined;
  return (caller?: AbortSignal) => {
    if (caller?.aborted) return Promise.reject(caller.reason);
    const current = (flight ??= start());
    if (!caller) {
      current.hasUncancellableConsumer = true;
      return current.promise;
    }
    current.consumers++;
    return fetchUntilAbort(() => current.promise, caller).finally(() => {
      current.consumers--;
      if (!current.settled && current.consumers === 0 && !current.hasUncancellableConsumer) {
        flight = undefined;
        current.controller.abort();
      }
    });
  };
}

/** Settle on abort even if an injected fetch does not observe its signal. */
async function fetchUntilAbort<T>(fetch: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort = () => {};
  try {
    return await Promise.race([
      fetch(signal),
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, {once: true});
        if (signal.aborted) abort();
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
