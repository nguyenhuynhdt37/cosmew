import type {FutrynClient} from '@cosmew/sdk';
export interface WelcomeProps {
  status: ReturnType<FutrynClient['status']>;
  width?: number;
  version?: string;
  animationTime?: number;
  animate?: boolean;
  onCommand?: (command: string) => void;
}
