import type {FutrynClient} from '@cosmew/sdk';
export interface WelcomeUpdateHint {
  currentVersion: string;
  latestVersion: string;
}

export interface WelcomeProps {
  status: ReturnType<FutrynClient['status']>;
  width?: number;
  version?: string;
  updateAvailable?: WelcomeUpdateHint | null;
  animationTime?: number;
  animate?: boolean;
  onCommand?: (command: string) => void;
}
