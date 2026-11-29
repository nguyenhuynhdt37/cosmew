import type {FutrynClient} from '@cosmew/sdk';
export interface StatusLineProps {
  status: ReturnType<FutrynClient['status']>;
  context: ReturnType<FutrynClient['context']>;
  usage: ReturnType<FutrynClient['usage']>;
  runningAgents?: number;
  branch?: string | null;
  width?: number;
}
