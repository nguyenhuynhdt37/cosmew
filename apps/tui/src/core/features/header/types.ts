import type {FutrynClient} from '@cosmew/sdk';
export interface HeaderProps {
  status: ReturnType<FutrynClient['status']>;
  version: string;
  width?: number;
  preview?: boolean;
  stateLabel?: string;
  reactiveEffectsEnabled?: boolean;
}
