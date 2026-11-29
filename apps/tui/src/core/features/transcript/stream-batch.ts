import {
  reduceTranscript,
  type TranscriptAction,
  transcriptParts,
  type TranscriptItem,
  type TranscriptState,
} from './logic';
import {safeText, stringCells, wrapText} from '../../ui/text-layout';

type DeltaAction = Extract<TranscriptAction, {type: 'event'}>;
const INLINE_INTERVAL_MS = 100;
const METADATA_INTERVAL_MS = 500;

/** Buffer in-line growth. Line breaks and semantic transitions bypass the timer. */
export function createTranscriptBatcher(
  initial: TranscriptState,
  commit: (state: TranscriptState) => void,
  columns: () => number = () => 80,
  paintTail?: (item: TranscriptItem, part: number) => boolean,
  onPublish?: () => void,
) {
  let state = initial;
  let pending: DeltaAction[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let kind: 'textDelta' | 'reasoningDelta' | undefined;
  let line = '';
  let metadataTimer: ReturnType<typeof setTimeout> | undefined;
  let committed = initial;
  const commitMetadata = () => {
    clearTimeout(metadataTimer);
    metadataTimer = undefined;
    if (state === committed) return;
    committed = state;
    commit(state);
  };
  const cancelTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const publish = (action?: TranscriptAction, forceMetadata = false) => {
    cancelTimer();
    if (disposed) return;
    if (!pending.length && !action) {
      if (forceMetadata) commitMetadata();
      return;
    }
    for (const delta of pending) state = reduceTranscript(state, delta);
    pending = [];
    if (action) state = reduceTranscript(state, action);
    // Only an existing part can bypass the store. New parts mount their own
    // view and semantic transitions settle previous parts in the same batch.
    const item = state.items.findLast(candidate => candidate.id === state.activeId);
    const part = item && transcriptParts(item).length - 1;
    if (
      !forceMetadata &&
      !action &&
      paintTail &&
      item?.streaming &&
      part !== undefined &&
      part >= 0 &&
      paintTail(item, part)
    ) {
      metadataTimer ??= setTimeout(commitMetadata, METADATA_INTERVAL_MS);
    } else commitMetadata();
    onPublish?.();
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
      const nextLine = newline < 0 ? line + fragment : fragment.slice(newline + 1);
      const width = Math.max(1, columns());
      // Previously wrapped rows are settled for pacing. Measure at most the
      // unfinished visual row and the newly received suffix.
      const rows = stringCells(nextLine) > width ? wrapText(nextLine, width) : undefined;
      line = rows?.at(-1) ?? nextLine;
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
      if (boundary || newline >= 0 || (rows?.length ?? 0) > 1) publish();
      else timer ??= setTimeout(publish, INLINE_INTERVAL_MS);
    },
    flush: () => publish(),
    sync: () => publish(undefined, true),
    snapshot() {
      publish(undefined, true);
      return state;
    },
    dispose() {
      disposed = true;
      cancelTimer();
      clearTimeout(metadataTimer);
      pending = [];
    },
  };
}
