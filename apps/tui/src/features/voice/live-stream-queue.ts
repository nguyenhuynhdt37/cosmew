import type {CosmewClient} from '../../contexts/client';
import {callClient} from '../../platform/client-call';
import {replaceRange, type PasteState} from '../paste/main';
import {dedupeBoundaryOverlap, insertTranscribedText, sanitizeLiveTranscriptChunk} from './logic';

export interface LiveVoiceQueueOptions {
  readonly maxConcurrent?: number;
  readonly transcribe: (audio: Uint8Array, contextTail: string, signal: AbortSignal) => Promise<string>;
  readonly onCommit: (chunk: string, fullCommitted: string) => void;
  readonly onStateChange?: (state: {inFlight: number; committedSegments: number}) => void;
  readonly onError?: (error: Error) => void;
}

interface PendingSegment {
  readonly seq: number;
  readonly audio: Uint8Array;
}

const DEFAULT_MAX_CONCURRENT = 2;
const CONTEXT_TAIL_MAX_CHARS = 180;

/**
 * Hàng đợi phiên âm giọng nói thời gian thực cho phép chạy song song (tối đa 2 đoạn)
 * nhưng luôn xả kết quả đúng thứ tự `seq` (`0, 1, 2...`), kèm gọt lặp từ ở biên nối và hủy tức thì.
 */
export function createLiveVoiceQueue(options: LiveVoiceQueueOptions) {
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
  const pending: PendingSegment[] = [];
  const completed = new Map<number, string>();
  const inFlightControllers = new Set<AbortController>();
  const drainWaiters: Array<() => void> = [];

  let nextSeq = 0;
  let nextCommitSeq = 0;
  let committedText = '';
  let committedSegments = 0;
  let cancelled = false;

  const notifyState = () => {
    options.onStateChange?.({inFlight: inFlightControllers.size + pending.length, committedSegments});
  };

  const resolveDrainIfIdle = () => {
    if (pending.length === 0 && inFlightControllers.size === 0) {
      while (drainWaiters.length > 0) drainWaiters.shift()?.();
    }
  };

  const flushOrdered = () => {
    while (!cancelled && completed.has(nextCommitSeq)) {
      const raw = completed.get(nextCommitSeq) ?? '';
      completed.delete(nextCommitSeq);
      nextCommitSeq++;
      const clean = sanitizeLiveTranscriptChunk(raw);
      if (!clean) continue;
      const deduped = dedupeBoundaryOverlap(committedText.slice(-CONTEXT_TAIL_MAX_CHARS), clean);
      if (!deduped) continue;
      committedText = committedText ? `${committedText} ${deduped}` : deduped;
      committedSegments++;
      options.onCommit(deduped, committedText);
    }
  };

  const pump = () => {
    while (!cancelled && inFlightControllers.size < maxConcurrent && pending.length > 0) {
      const item = pending.shift()!;
      const controller = new AbortController();
      inFlightControllers.add(controller);
      notifyState();
      const contextTail = committedText.slice(-CONTEXT_TAIL_MAX_CHARS).trim();

      void options
        .transcribe(item.audio, contextTail, controller.signal)
        .then(text => {
          if (cancelled || controller.signal.aborted) return;
          completed.set(item.seq, text);
          flushOrdered();
        })
        .catch(err => {
          if (cancelled || controller.signal.aborted) return;
          completed.set(item.seq, '');
          flushOrdered();
          options.onError?.(err instanceof Error ? err : new Error(String(err)));
        })
        .finally(() => {
          inFlightControllers.delete(controller);
          notifyState();
          pump();
          resolveDrainIfIdle();
        });
    }
    resolveDrainIfIdle();
  };

  return {
    enqueue(audio: Uint8Array): void {
      if (cancelled || audio.byteLength <= 44) return;
      pending.push({seq: nextSeq++, audio});
      notifyState();
      pump();
    },

    drain(): Promise<{committedText: string; committedSegments: number}> {
      if (cancelled || (pending.length === 0 && inFlightControllers.size === 0)) {
        return Promise.resolve({committedText, committedSegments});
      }
      return new Promise(resolve => {
        drainWaiters.push(() => resolve({committedText, committedSegments}));
      });
    },

    cancelAll(): void {
      cancelled = true;
      pending.length = 0;
      completed.clear();
      for (const ctrl of inFlightControllers) {
        try {
          ctrl.abort();
        } catch {
          /* đã hủy */
        }
      }
      inFlightControllers.clear();
      notifyState();
      resolveDrainIfIdle();
    },

    committedText(): string {
      return committedText;
    },

    committedSegments(): number {
      return committedSegments;
    },

    inFlightCount(): number {
      return inFlightControllers.size + pending.length;
    },
  };
}

/** Kết nối `createLiveVoiceQueue` trực tiếp vào SDK `transcribeVoice` và con trỏ Composer. */
export function createComposerLiveVoiceQueue(deps: {
  client: CosmewClient;
  language: string;
  getDraft: () => PasteState;
  changeDraft: (next: PasteState, showMenu?: boolean) => void;
  onStateChange: (state: {inFlight: number; committedSegments: number}) => void;
  onError: (error: Error) => void;
}) {
  return createLiveVoiceQueue({
    maxConcurrent: 2,
    transcribe: async (audio, _contextTail, signal) => {
      const res = await callClient(
        deps.client,
        'transcribeVoice',
        {
          audio,
          mimeType: 'audio/wav',
          language: deps.language,
        },
        signal,
      );
      return res.text;
    },
    onCommit: chunk => {
      const currentDraft = deps.getDraft();
      const inserted = insertTranscribedText(currentDraft.value, currentDraft.cursor, chunk);
      const nextDraft = replaceRange(currentDraft, 0, currentDraft.value.length, inserted.value);
      deps.changeDraft({...nextDraft, cursor: inserted.cursor}, false);
    },
    onStateChange: deps.onStateChange,
    onError: deps.onError,
  });
}
