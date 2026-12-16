import type {ModelEvent} from '@cosmew/contracts';

export type BackgroundTurnStream = (prompt: string, signal: AbortSignal) => AsyncIterable<ModelEvent>;

/** Bản chiếu nội bộ gói cho các turn theo lịch và turn mục tiêu đang chạy trên backend. */
export const backgroundTurnStreams = new WeakMap<object, BackgroundTurnStream>();
