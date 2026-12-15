import type {PermissionPromptRequest, PermissionRuleEffect, PermissionSettingsScope} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export interface PermissionsDialogProps extends DialogProps {
  approvalId?: string;
  toolName?: string;
  pendingCount?: number;
  /** SDK has no denial-reason field. Host may deliver this text as user feedback after denying. */
  onDenied?: (reason: string, request: PermissionPromptRequest) => void;
  readClipboard?: () => Promise<string | undefined>;
}

export type PermissionRequestDialogProps = PermissionsDialogProps & {
  request: PermissionPromptRequest;
  dismissOnUnmount?: boolean;
};

export type PermissionRulesDialogProps = DialogProps;

export const RULE_TABS = ['Rules', 'Mode & Trust', 'Blocked', 'Workspace'] as const;
export type RuleTab = (typeof RULE_TABS)[number];
export type RuleFilter = 'all' | PermissionRuleEffect;
export type AddingRuleStep = 'effect' | 'scope' | PermissionSettingsScope | false;

export interface PendingRuleRemoval {
  effect: PermissionRuleEffect;
  scope: PermissionSettingsScope;
  rule: string;
}

export interface RuleCounts {
  allow: number;
  ask: number;
  deny: number;
}

export type TranslateFn = (en: string, vi: string) => string;
