import type {PermissionModeId, TuiSceneId, TuiThemePresetId} from './cosmew-theme';
import type {Locale} from './site-config';

export const TUI_MODELS = ['claude-sonnet-4.5', 'gpt-5.2', 'gemini-2.5-pro', 'deepseek-r1'] as const;
export type TuiModelId = (typeof TUI_MODELS)[number];

export const TUI_EFFORTS = ['low', 'medium', 'high'] as const;
export type TuiEffortLevel = (typeof TUI_EFFORTS)[number];

export type WebSearchProviderId = 'exa' | 'tavily' | 'firecrawl' | 'parallel';
export type WebSearchPreference = 'auto' | WebSearchProviderId;
export type HistoryScopeId = 'session' | 'project' | 'all';

export interface WebSearchDemoProvider {
  readonly id: WebSearchProviderId;
  readonly label: string;
  readonly endpoint: string;
  readonly envVar: string;
  readonly keylessFreeTier: boolean;
  readonly hasVaultKey: boolean;
  readonly hasEnvKey: boolean;
  readonly lastTest?: {readonly ok: boolean; readonly latencyMs: number; readonly message: Record<Locale, string>};
}

export interface WebSearchDemoState {
  readonly preference: WebSearchPreference;
  readonly providers: readonly WebSearchDemoProvider[];
}

export interface HistoryDemoItem {
  readonly id: string;
  readonly text: string;
  readonly scope: HistoryScopeId;
  readonly kind: 'prompt' | 'command' | 'shell';
  readonly age: Record<Locale, string>;
}

export interface CompletionItem {
  readonly value: string;
  readonly label: string;
  readonly hint: string;
  readonly kind: 'command' | 'arg' | 'file' | 'skill';
}

export type SessionGrant = 'patch+bash' | 'bash';
export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';
export type OutputTone = 'neutral' | 'success' | 'warn' | 'error';

export type TranscriptEntry =
  | {readonly id: string; readonly kind: 'user'; readonly text: string}
  | {readonly id: string; readonly kind: 'thinking'; readonly summary: string; readonly detail: string}
  | {
      readonly id: string;
      readonly kind: 'tool';
      readonly badge: string;
      readonly summary: string;
      readonly latency: string;
      readonly dispatcherTrace: string;
    }
  | {
      readonly id: string;
      readonly kind: 'diff';
      readonly file: string;
      readonly removed: readonly string[];
      readonly added: readonly string[];
    }
  | {readonly id: string; readonly kind: 'output'; readonly tone: OutputTone; readonly lines: readonly string[]};

export interface PendingApproval {
  readonly id: string;
  readonly capability: SessionGrant;
  readonly baseCapability?: SessionGrant;
  readonly file?: string;
  readonly command: string;
  readonly alwaysRule?: string;
  readonly allowAlways?: boolean;
  readonly summary: Record<Locale, string>;
  readonly passOutput: Record<Locale, string>;
}

export interface McpServerItem {
  readonly id: string;
  readonly name: string;
  readonly transport: string;
  readonly toolsCount: number;
  readonly lazySearch?: boolean;
  readonly enabled: boolean;
  readonly authKind: 'public' | 'oauth' | 'env';
  readonly sampleTools: readonly string[];
  readonly installedFromRegistry?: boolean;
}

export interface TaskItem {
  readonly id: string;
  readonly kind: 'shell' | 'subagent';
  readonly label: string;
  readonly target: string;
  readonly status: 'running' | 'inspecting' | 'completed' | 'stopped' | 'cancelled';
  readonly elapsedSec: number;
  readonly logs: readonly string[];
  readonly rawPayload: string;
}

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskItem['status']> = new Set(['completed', 'stopped', 'cancelled']);

export interface SubagentFollowUpResult {
  readonly accepted: boolean;
  readonly tasks: readonly TaskItem[];
  readonly notice: string;
}

export interface McpDoctorReport {
  readonly server: string;
  readonly ok: boolean;
  readonly line: string;
}

export interface TuiRuntimeState {
  readonly modelId: TuiModelId;
  readonly effort: TuiEffortLevel;
  readonly sandboxEnabled: boolean;
  readonly detailsOpen: boolean;
  readonly diffOpen: boolean;
  readonly promptKb: number;
  readonly turnCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly sessionGrants: readonly SessionGrant[];
  readonly allowRules: readonly string[];
  readonly entries: readonly TranscriptEntry[];
  readonly pendingApproval: PendingApproval | null;
  readonly mcpServers: readonly McpServerItem[];
  readonly mcpDoctorReport: McpDoctorReport;
  readonly tasks: readonly TaskItem[];
  readonly webSearch: WebSearchDemoState;
  readonly historyItems: readonly HistoryDemoItem[];
}

export interface CommandExecutionContext {
  readonly state: TuiRuntimeState;
  readonly modeId: PermissionModeId;
  readonly themeId: TuiThemePresetId;
  readonly scene: TuiSceneId;
}

export interface CommandExecutionResult {
  readonly nextEntries: readonly TranscriptEntry[];
  readonly clearEntries?: boolean;
  readonly nextModeId?: PermissionModeId;
  readonly nextThemeId?: TuiThemePresetId;
  readonly nextScene?: TuiSceneId;
  readonly nextModelId?: TuiModelId;
  readonly nextEffort?: TuiEffortLevel;
  readonly nextSandboxEnabled?: boolean;
  readonly nextDiffOpen?: boolean;
  readonly nextPromptKb?: number;
  readonly nextWebSearch?: WebSearchDemoState;
  readonly clearSessionGrants?: boolean;
  readonly pendingApproval?: PendingApproval | null;
  readonly addTasks?: readonly TaskItem[];
  readonly mcpDoctorReport?: McpDoctorReport;
  readonly toastMessage?: string;
}

export interface PromptTurnPlan {
  readonly userEntry: TranscriptEntry;
  readonly thinkingEntry: TranscriptEntry;
  readonly toolEntry: TranscriptEntry;
  readonly diffEntry?: TranscriptEntry;
  readonly outcomeEntry?: TranscriptEntry;
  readonly nextPendingApproval: PendingApproval | null;
  readonly nextPromptKb: number;
  readonly tokenDelta: {readonly input: number; readonly output: number};
}

export interface SlashCommandSpec {
  readonly cmd: string;
  readonly argsHint?: string;
  readonly requiresArg?: boolean;
  readonly summary: Record<Locale, string>;
}

export interface QuickTryChip {
  readonly label: string;
  readonly value: string;
  readonly runNow: boolean;
}

export interface TargetScenario {
  readonly file: string;
  readonly command: string;
  readonly removed: readonly string[];
  readonly added: readonly string[];
  readonly explanation: Record<Locale, string>;
}
