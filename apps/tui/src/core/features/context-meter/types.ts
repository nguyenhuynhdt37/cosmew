import type {FutrynClient} from '@cosmew/sdk';
export interface ContextMeterProps {
  context: ReturnType<FutrynClient['context']>;
  width?: number;
}
