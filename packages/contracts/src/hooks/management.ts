import type {PermissionSettingsScope} from '../permissions/types';
import type {HookEventName} from './events';
import type {ConfiguredHook, HookFailurePolicy, HookHandlerDefinition, HookHandlerType, HookInput} from './types';

/** Các thao tác quản lý hook vòng đời do host sở hữu (ADR 0184). Không bao giờ cấp thành quyền tool cho model. */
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

/** Góc nhìn đầy đủ về một hook trên mọi nguồn user, project, local và plugin cho Hooks Studio và CLI. */
export interface ManagedHookView {
  /** Định danh ổn định dùng cho các thao tác sửa/bật/tắt/gỡ/kiểm thử. */
  id: string;
  scope: ConfiguredHook['scope'];
  status: ManagedHookStatus;
  enabled: boolean;
  /** Bằng true với các mục cài đặt user/project/local có thể chỉnh sửa trực tiếp qua Hooks Manager. */
  editable: boolean;
  pluginId?: string;
  filePath?: string;
  locator?: ManagedHookLocator;
  event: HookEventName;
  matcher?: string;
  handlerType: HookHandlerType;
  /** Bản tóm tắt một dòng ngắn gọn về lệnh, URL, tool MCP hoặc prompt. */
  command: string;
  /** Định nghĩa handler đầy đủ có thể chỉnh sửa cho các hook thuộc settings (đã redact khi cần). */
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
