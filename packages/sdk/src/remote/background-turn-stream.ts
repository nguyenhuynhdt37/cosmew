import type {ModelEvent} from '@cosmew/contracts';

export type BackgroundTurnStream = (prompt: string, signal: AbortSignal) => AsyncIterable<ModelEvent>;

/** Package-private projection for scheduled and goal turns that already execute on the backend. */
export const backgroundTurnStreams = new WeakMap<object, BackgroundTurnStream>();
