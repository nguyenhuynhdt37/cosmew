import type {PermissionMode} from '@cosmew/contracts';
import type {DisplayMode} from '@cosmew/sdk';

export type ComposerFooterAction =
  | 'mode'
  | 'cycleMode'
  | 'model'
  | 'effort'
  | 'effortCommand'
  | 'fast'
  | 'usage'
  | 'compact'
  | 'tasks'
  | 'goal'
  | 'transcript'
  | 'help'
  | 'displayMode'
  | 'interrupt';

export interface ComposerFooterProps {
  mode: PermissionMode;
  bash?: boolean;
  busy?: boolean;
  interruptKey?: string;
  model?: string;
  effort?: string;
  fastMode?: boolean;
  costUSD?: number | null;
  showHelp?: boolean;
  agents?: number;
  shells?: number;
  message?: string;
  exitKey?: string;
  remaining?: number | null;
  context?: {usedTokens: number; modelLimitTokens: number | null; remainingUntilAutoCompact?: number | null};
  transcriptHint?: string;
  goalChip?: {label: string; active: boolean};
  displayMode?: DisplayMode;
  shortcuts?: readonly (readonly string[])[];
  width: number;
  isActive?: boolean;
  onAction?: (action: ComposerFooterAction) => void;
}

export const statusOrder = [
  'mode',
  'model',
  'effort',
  'fast',
  'goal',
  'usage',
  'compact',
  'interrupt',
  'shell',
  'effortCommand',
  'help',
  'tasks',
  'transcript',
  'cycleMode',
  'displayMode',
] as const;

export type StatusField = (typeof statusOrder)[number];

export interface StatusPart {
  field: StatusField;
  label: string;
  color?: string;
  key?: string;
  start: number;
  end: number;
}

export type UpdateBannerState =
  | {
      kind: 'available';
      currentVersion: string;
      latestVersion: string;
    }
  | {
      kind: 'updated';
      version: string;
    };

export interface UpdateBannerProps {
  banner?: UpdateBannerState | null;
  width: number;
  inset?: number;
  isActive?: boolean;
  onUpdate?: () => void;
  onDismiss?: () => void;
}

export interface UpdateBannerLayout {
  pad: number;
  kind: UpdateBannerState['kind'];
  prefix: string;
  command: string;
  tail: string;
  dismiss: string;
  totalWidth: number;
  dismissStart?: number;
  dismissEnd?: number;
}
