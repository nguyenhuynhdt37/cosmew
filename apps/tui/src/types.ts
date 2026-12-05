import type {CosmewClient} from '@cosmew/sdk';
import type {ThemeEngine} from './theme/theme';

export interface TuiUpdateCheck {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  installMethod: string;
}

export interface TuiUpdateResult {
  status: 'updated' | 'up-to-date' | 'manual' | 'failed';
  currentVersion: string;
  targetVersion?: string;
  installMethod: string;
  message: string;
  restartRequired?: boolean;
}

/** Options accepted by the interactive terminal host (`runInteractiveTui`). */
export interface FutrynTuiOptions {
  client: CosmewClient;
  detachOnExit?: boolean;
  themeEngine?: ThemeEngine;
  cols?: number;
  rows?: number;
  env?: Record<string, string | undefined>;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
}
