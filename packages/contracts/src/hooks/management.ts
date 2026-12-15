import type {PermissionSettingsScope} from '../permissions/types';
import type {HookEventName} from './events';
import type {ConfiguredHook, HookFailurePolicy, HookHandlerDefinition, HookHandlerType, HookInput} from './types';

/** Host-owned lifecycle hook management operations (ADR 0184). Never exposed as model tool grants. */
export type HookSettingsScope = PermissionSettingsScope;

export type ManagedHookStatus =
  'active' | 'disabled' | 'untrusted' | 'plugin-active' | 'plugin-disabled' | 'plugin-untrusted';

export interface ManagedHookLocator {
  scope: HookSettingsScope;
  filePath: string;
  event: HookEventName;
  matcherIndex: number;
  handlerIndex: number;
}

/** Complete view of a hook across user, project, local, and plugin sources for Hooks Studio and CLI. */
export interface ManagedHookView {
  /** Stable identifier used for edit/enable/disable/remove/test actions. */
  id: string;
  scope: ConfiguredHook['scope'];
  status: ManagedHookStatus;
  enabled: boolean;
  /** True for user/project/local settings entries that can be edited directly via Hooks Manager. */
  editable: boolean;
  pluginId?: string;
  filePath?: string;
  locator?: ManagedHookLocator;
  event: HookEventName;
  matcher?: string;
  handlerType: HookHandlerType;
  /** Concise single-line command, URL, MCP tool, or prompt summary. */
  command: string;
  /** Full editable handler definition for settings-owned hooks (redacted where applicable). */
  definition?: HookHandlerDefinition;
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  timeoutMs: number;
  flags: string[];
  diagnostic?: string;
}

export interface HooksManagerSnapshot {
  supported: boolean;
  enabled: boolean;
  disabledReason?: string;
  userConfigPath: string;
  localConfigPath?: string;
  projectConfigPath?: string;
  hooks: ManagedHookView[];
  installedCounts: Partial<Record<HookEventName, number>>;
  activeCount: number;
  disabledCount: number;
  untrustedRepoCount: number;
  untrustedPluginCount: number;
  diagnostics: string[];
}

export type HookTemplateCategory =
  'formatting' | 'security' | 'quality' | 'notifications' | 'context' | 'verification' | 'audit';

export const HOOK_TEMPLATE_CATEGORIES: readonly HookTemplateCategory[] = [
  'formatting',
  'security',
  'quality',
  'notifications',
  'context',
  'verification',
  'audit',
];

export interface HookTemplate {
  id: string;
  name: string;
  description: string;
  category: HookTemplateCategory;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
  tags: string[];
  requirements?: string[];
  notes?: string;
  installed?: boolean;
}

export type HookImportSourceId = 'claude-code' | 'codex' | 'claude-project';

export interface HookImportCandidate {
  id: string;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
  summary: string;
  flags: string[];
  alreadyConfigured: boolean;
  untrustedWorkspace?: boolean;
  origin: string;
}

export interface HookImportSource {
  id: HookImportSourceId;
  label: string;
  path: string;
  untrustedWorkspace?: boolean;
  candidates: HookImportCandidate[];
  problems: string[];
}

export interface HookValidationIssue {
  severity: 'error' | 'warning';
  message: string;
  hookId?: string;
}

export interface HookTestResult {
  mode: 'dry-run' | 'live';
  matched: boolean;
  matchReason: string;
  valid: boolean;
  issues: HookValidationIssue[];
  executed: boolean;
  sandboxed?: boolean;
  blocked?: boolean;
  reason?: string;
  exitCode?: number | null;
  durationMs?: number;
  stdout?: string;
  stderr?: string;
  additionalContext?: string;
  updatedInput?: unknown;
  statusMessage?: string;
  sampleInput: HookInput;
}

export interface HookMutationInput {
  scope: HookSettingsScope;
  event: HookEventName;
  matcher?: string;
  definition: HookHandlerDefinition;
}

export type HookManagementAction =
  | {type: 'snapshot'}
  | {type: 'templates'; query?: string; category?: HookTemplateCategory; event?: HookEventName}
  | {type: 'parse-snippet'; text: string}
  | {
      type: 'add';
      scope: HookSettingsScope;
      event: HookEventName;
      matcher?: string;
      definition: HookHandlerDefinition;
    }
  | {
      type: 'edit';
      id: string;
      event: HookEventName;
      matcher?: string;
      definition: HookHandlerDefinition;
      scope?: HookSettingsScope;
    }
  | {type: 'remove'; id: string}
  | {type: 'enable' | 'disable'; id: string}
  | {
      type: 'test';
      id?: string;
      event?: HookEventName;
      matcher?: string;
      definition?: HookHandlerDefinition;
      live?: boolean;
      sampleInput?: Partial<HookInput>;
    }
  | {type: 'validate'; id?: string}
  | {type: 'import-scan'; includeWorkspace?: boolean}
  | {
      type: 'import';
      scope: HookSettingsScope;
      items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>;
    };

export interface HookManagementResult {
  ok: boolean;
  message?: string;
  snapshot: HooksManagerSnapshot;
  hook?: ManagedHookView;
  templates?: HookTemplate[];
  candidates?: HookImportCandidate[];
  importSources?: HookImportSource[];
  testResult?: HookTestResult;
  issues?: HookValidationIssue[];
  problems?: string[];
}
