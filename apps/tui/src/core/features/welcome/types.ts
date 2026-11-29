import type {FutrynClient} from '@cosmew/sdk';
export interface WelcomeProps {
  status: ReturnType<FutrynClient['status']>;
  width?: number;
  animationTime?: number;
  animate?: boolean;
}
