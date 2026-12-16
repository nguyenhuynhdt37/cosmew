import type {JSX} from '@opentui/solid';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookImportCandidate,
  HookImportSource,
  HookSettingsScope,
  HookTemplate,
  HookValidationIssue,
  ManagedHookView,
} from '@cosmew/contracts';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const HOOKS_STUDIO_TABS = ['Configured', 'Templates', 'Add', 'Import', 'Events'] as const;
export type HooksStudioTab = (typeof HOOKS_STUDIO_TABS)[number];

export type HooksMainTab = 'Configured' | 'Templates' | 'Import' | 'Events';

export interface HooksManagerDialogProps extends DialogProps {
  fallback?: JSX.Element;
  initialTab?: HooksStudioTab;
  embedded?: boolean;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
  onOpenPermissions?: () => void;
  onOpenPlugins?: () => void;
}

export interface HookFormDraftPreset {
  scope?: HookSettingsScope;
  event?: HookEventName;
  matcher?: string;
  definition?: HookHandlerDefinition;
  sourceLabel?: string;
}

export interface HookFormSavePayload {
  mode: 'add' | 'edit';
  id?: string;
  scope: HookSettingsScope;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}

export type AddHookChoice = 'builder' | 'paste-json';

export interface ImportCandidateRow {
  source: HookImportSource;
  candidate: HookImportCandidate;
}

export type HookTestTarget =
  | {kind: 'saved'; hook: ManagedHookView}
  | {kind: 'draft'; id?: string; event: HookEventName; matcher?: string; definition: HookHandlerDefinition};

export type HookActionId =
  'dry-run' | 'live-test' | 'validate' | 'edit' | 'toggle' | 'remove' | 'open-permissions' | 'open-plugins';

export type HooksStackFrame =
  | {kind: 'hook-actions'; hookId: string}
  | {kind: 'confirm-remove'; hook: ManagedHookView}
  | {kind: 'test'; target: HookTestTarget; initialMode: 'dry-run' | 'live'}
  | {
      kind: 'validate';
      title: string;
      subtitle?: string;
      ok: boolean;
      message?: string;
      issues: readonly HookValidationIssue[];
    }
  | {kind: 'template-install'; template: HookTemplate}
  | {kind: 'import-pick'; row: ImportCandidateRow}
  | {kind: 'add-choice'}
  | {kind: 'paste-json'; initialText?: string; autoParse?: boolean}
  | {kind: 'builder'; mode: 'add'; preset?: HookFormDraftPreset}
  | {kind: 'builder'; mode: 'edit'; hook: ManagedHookView};
