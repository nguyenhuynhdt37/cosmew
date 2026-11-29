import {reduceTranscript, type TranscriptAction, type TranscriptState} from './logic';

type DeltaAction = Extract<TranscriptAction, {type: 'event'}>;

/** Buffer only provider text/reasoning. Every semantic transition publishes the tail first. */
export function createTranscriptBatcher(
  initial: TranscriptState,
  commit: (state: TranscriptState) => void,
  frameMs = 50,
) {
  let state = initial;
  let pending: DeltaAction[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const cancelTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const publish = (action?: TranscriptAction) => {
    cancelTimer();
    if (disposed || (!pending.length && !action)) return;
    for (const delta of pending) state = reduceTranscript(state, delta);
    pending = [];
    if (action) state = reduceTranscript(state, action);
    commit(state);
  };
  return {
    apply(action: TranscriptAction) {
      if (disposed) return;
      if (action.type !== 'event' || !['textDelta', 'reasoningDelta'].includes(action.event.type)) {
        publish(action);
        return;
      }
      const last = pending.at(-1);
      // Merge adjacent fragments without crossing reasoning/text boundaries or changing arrival timestamps.
      if (
        last &&
        last.event.type === action.event.type &&
        (last.event.type === 'textDelta' || last.event.type === 'reasoningDelta') &&
        (action.event.type === 'textDelta' || action.event.type === 'reasoningDelta')
      ) {
        last.event = {...last.event, text: last.event.text + action.event.text};
      } else pending.push({...action});
      timer ??= setTimeout(() => publish(), frameMs);
    },
    flush: () => publish(),
    snapshot() {
      publish();
      return state;
    },
    dispose() {
      disposed = true;
      cancelTimer();
      pending = [];
    },
  };
}
