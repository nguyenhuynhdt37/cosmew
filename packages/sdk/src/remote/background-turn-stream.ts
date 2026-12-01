import type {ModelEvent} from '@cosmew/contracts';
import type {FutrynClient} from '../client';

/** Package-private projection for scheduled and goal turns that already execute on the backend. */
export const backgroundTurnStreams = new WeakMap<
  FutrynClient,
  (prompt: string, signal: AbortSignal) => AsyncIterable<ModelEvent>
>();
