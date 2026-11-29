import {reduceTranscript, type TranscriptAction, type TranscriptState} from './logic';
import {safeText, wrapText} from '../../ui/text-layout';

type DeltaAction = Extract<TranscriptAction, {type: 'event'}>;
const INLINE_INTERVAL_MS = 100;

/** Buffer in-line growth. Line breaks and semantic transitions bypass the timer. */
export function createTranscriptBatcher(
  initial: TranscriptState,
  commit: (state: TranscriptState) => void,
  columns: () => number = () => 80,
) {
  let state = initial;
  let pending: DeltaAction[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let kind: 'textDelta' | 'reasoningDelta' | undefined;
  let line = '';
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
      if (action.type !== 'event' || (action.event.type !== 'textDelta' && action.event.type !== 'reasoningDelta')) {
        // Usage and other observer events can arrive in the middle of a row.
        // Only boundaries that change the active transcript part reset it.
        if (
          action.type !== 'event' ||
          ['started', 'steered', 'responseDiscarded', 'toolCallComplete', 'hook.ran', 'completed'].includes(
            action.event.type,
          )
        ) {
          kind = undefined;
          line = '';
        }
        publish(action);
        return;
      }
      const boundary = kind !== undefined && kind !== action.event.type;
      if (boundary) line = '';
      kind = action.event.type;
      const fragment = safeText(action.event.text);
      const newline = fragment.lastIndexOf('\n');
      const rows = wrapText(newline < 0 ? line + fragment : fragment.slice(newline + 1), columns());
      line = rows.at(-1) ?? '';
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
      if (boundary || newline >= 0 || rows.length > 1) publish();
      else timer ??= setTimeout(publish, INLINE_INTERVAL_MS);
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
