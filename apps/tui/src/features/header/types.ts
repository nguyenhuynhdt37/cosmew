import type {CosmewClient} from '@cosmew/sdk';
export interface HeaderProps {
  status: ReturnType<CosmewClient['status']>;
  version: string;
  width?: number;
  preview?: boolean;
  stateLabel?: string;
  reactiveEffectsEnabled?: boolean;
}
