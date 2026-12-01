import type {CosmewClient} from '@cosmew/sdk';
import type {ThemeEngine} from './theme/theme';

/** Options accepted by the interactive terminal host (`runInteractiveTui`). */
export interface FutrynTuiOptions {
  client: CosmewClient;
  detachOnExit?: boolean;
  themeEngine?: ThemeEngine;
  cols?: number;
  rows?: number;
  env?: Record<string, string | undefined>;
}
