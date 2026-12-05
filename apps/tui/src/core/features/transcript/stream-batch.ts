import {
  reduceTranscript,
  type TranscriptAction,
  transcriptParts,
  type TranscriptItem,
  type TranscriptState,
} from './logic';
import {safeText, stringCells, wrapText} from '../../ui/text-layout';

type DeltaAction = Extract<TranscriptAction, {type: 'event'}>;
const STREAM_PAINT_INTERVAL_MS = 100;
const LINE_PUBLISH_DEADLINE_MS = STREAM_PAINT_INTERVAL_MS - 17; // Leave a 60 Hz frame for presentation.

/** Pace delta paints while semantic transitions and user input can flush immediately. */
export function createTranscriptBatcher(
  initial: TranscriptState,
  commit: (state: TranscriptState) => void,
  columns: () => number = () => 80,
  paintTail?: (item: TranscriptItem, part: number) => boolean,
  onPublish?: () => void,
) {
  let state = initial;
  let pending: DeltaAction[] = [];
  const pendingToolOutput = new Map<string, DeltaAction>();
  let pendingUsage: DeltaAction | undefined;
  let publishRequested = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scheduledAt = 0;
  let firstPendingAt = 0;
  let firstToolOutputAt: number | undefined;
  let lastDeltaPaintAt = -Infinity;
  let firstLineBreakAt: number | undefined;
  let disposed = false;
  let kind: 'textDelta' | 'reasoningDelta' | undefined;
  let line = '';
  let committed = initial;
  const commitMetadata = () => {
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
    if (!pending.length && !pendingToolOutput.size && !pendingUsage && !publishRequested && !action) {
      if (forceMetadata) commitMetadata();
      return;
    }
    if (pending.length || pendingToolOutput.size || pendingUsage || publishRequested) lastDeltaPaintAt = Date.now();
    for (const delta of pending) state = reduceTranscript(state, delta);
    pending = [];
    firstLineBreakAt = undefined;
    const flushedToolOutput = pendingToolOutput.size > 0;
    if (flushedToolOutput) {
      for (const delta of pendingToolOutput.values()) state = reduceTranscript(state, delta);
      pendingToolOutput.clear();
      firstToolOutputAt = undefined;
    }
    const updateMetadata = !!pendingUsage || flushedToolOutput;
    if (pendingUsage) state = reduceTranscript(state, pendingUsage);
    pendingUsage = undefined;
    publishRequested = false;
    if (action) state = reduceTranscript(state, action);
    // Only an existing part can bypass the store. New parts mount their own
    // view and semantic transitions settle previous parts in the same batch.
    const item = state.items.findLast(candidate => candidate.id === state.activeId);
    const part = item && transcriptParts(item).length - 1;
    const painted =
      !forceMetadata &&
      !action &&
      !updateMetadata &&
      paintTail &&
      item?.streaming &&
      part !== undefined &&
      part >= 0 &&
      paintTail(item, part);
    if (!painted) commitMetadata();
    onPublish?.();
  };
  const schedule = (deadline: number) => {
    const now = Date.now();
    if (deadline <= now) publish();
    else if (timer === undefined || deadline < scheduledAt) {
      cancelTimer();
      scheduledAt = deadline;
      timer = setTimeout(publish, deadline - now);
    }
  };
  const requestPublish = () => {
    if (disposed || publishRequested) return;
    publishRequested = true;
    if (timer === undefined) {
      const start = lastDeltaPaintAt === -Infinity ? Date.now() : lastDeltaPaintAt;
      schedule(start + STREAM_PAINT_INTERVAL_MS);
    }
  };
  return {
    apply(action: TranscriptAction) {
      if (disposed) return;
      if (action.type === 'event' && action.event.type === 'usage') {
        pendingUsage = action;
        requestPublish();
        return;
      }
      if (action.type === 'event' && action.event.type === 'toolOutputDelta') {
        const existing = pendingToolOutput.get(action.event.callId);
        if (existing && existing.event.type === 'toolOutputDelta') {
          const combined = existing.event.text + action.event.text;
          existing.event = {
            ...existing.event,
            text: combined.length > 524288 ? combined.slice(-262144) : combined,
          };
          existing.now = action.now;
        } else {
          pendingToolOutput.set(action.event.callId, {
            ...action,
            event: {
              ...action.event,
              text: action.event.text.length > 524288 ? action.event.text.slice(-262144) : action.event.text,
            },
          });
        }
        const now = Date.now();
        firstToolOutputAt ??= now;
        schedule(Math.max(lastDeltaPaintAt, firstToolOutputAt) + STREAM_PAINT_INTERVAL_MS);
        return;
      }
      if (action.type !== 'event' || (action.event.type !== 'textDelta' && action.event.type !== 'reasoningDelta')) {
        // Observer events can arrive in the middle of a row.
        // Only boundaries that change the active transcript part reset it.
        if (
          action.type !== 'event' ||
          [
            'started',
            'steered',
            'responseDiscarded',
            'toolCallComplete',
            'hook.ran',
            'verification.updated',
            'verification.completed',
            'completed',
          ].includes(action.event.type)
        ) {
          kind = undefined;
          line = '';
        }
        publish(action);
        return;
      }
      if (action.event.type === 'textDelta' && action.event.source !== undefined) {
        kind = undefined;
        line = '';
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
      const now = Date.now();
      if (!pending.length) firstPendingAt = now;
      if (newline >= 0 || (rows?.length ?? 0) > 1) firstLineBreakAt ??= now;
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
      const deadline =
        firstLineBreakAt === undefined
          ? Math.max(lastDeltaPaintAt, firstPendingAt) + STREAM_PAINT_INTERVAL_MS
          : Math.min(lastDeltaPaintAt + STREAM_PAINT_INTERVAL_MS, firstLineBreakAt + LINE_PUBLISH_DEADLINE_MS);
      if (boundary) publish();
      else schedule(deadline);
    },
    requestPublish,
    flush: () => publish(),
    sync: () => publish(undefined, true),
    uncommittedTail: () => (state !== committed ? state.items.findLast(item => item.id === state.activeId) : undefined),
    snapshot() {
      publish(undefined, true);
      return state;
    },
    dispose() {
      disposed = true;
      cancelTimer();
      pending = [];
      pendingToolOutput.clear();
      firstToolOutputAt = undefined;
      pendingUsage = undefined;
    },
  };
}
