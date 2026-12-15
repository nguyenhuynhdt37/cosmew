import type {HookEventName, HookSummaryView} from '@cosmew/contracts';
import type {DialogProps} from '../../../ui/dialog/picker-dialog';
import type {HooksStudioTab} from '../types';

export interface HooksDialogProps extends DialogProps {
  initialTab?: HooksStudioTab;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

export type LegacyHooksTab = 'handlers' | 'events';

export type LegacyDetailTarget = {kind: 'hook'; hook: HookSummaryView} | {kind: 'event'; event: HookEventName};
