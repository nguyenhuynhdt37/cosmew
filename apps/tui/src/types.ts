import type {CosmewClient, DisplayMode} from '@cosmew/sdk';
import type {ThemeEngine} from './theme/engine';

export interface TuiUpdateCheck {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  installMethod: string;
  releaseUrl?: string;
}

export interface TuiUpdateResult {
  status: 'updated' | 'scheduled' | 'up-to-date' | 'manual' | 'failed';
  currentVersion: string;
  targetVersion?: string;
  installMethod: string;
  message: string;
  restartRequired?: boolean;
  logPath?: string;
}

/** Options accepted by the interactive terminal host (`runInteractiveTui`). */
export interface FutrynTuiOptions {
  client: CosmewClient;
  displayMode?: DisplayMode;
  detachOnExit?: boolean;
  themeEngine?: ThemeEngine;
  cols?: number;
  rows?: number;
  env?: Record<string, string | undefined>;
  initialUpdateCheck?: TuiUpdateCheck | null;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
}
