import type {
  Attachment,
  ToolResult,
  ToolOutputArchive,
  OutputArchiveScope,
  MemoriesPort,
  CommandRuntime,
  CommandOutcome,
  PermissionMode,
  PlanState,
  PlanApprovalOutcome,
  UserInputOutcome,
  UserQuestion,
  PermissionRuleRequest,
  PermissionRuleSet,
  PermissionPromptRequest,
  ReadVisibilitySnapshot,
  SubagentExecutionPort,
  HookPort,
  CheckpointFile,
  ImageGenerationPort,
} from '@cosmew/contracts';
import type {SessionGrants} from '@cosmew/security';
import type {LspManager} from '@cosmew/code-intel';
import type {SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';

export interface FormatterOverride {
  id: string;
  extensions?: string[];
  command?: string[];
  disabled?: boolean;
}

export interface FormatterConfig {
  enabled: boolean;
  autoFormat(): boolean;
  overrides: readonly FormatterOverride[];
  commandPolicy?(command: string, segments: string[]): 'allow' | 'ask' | 'deny' | undefined;
}

export type ReadVisibilityPort = (callId: string, sessionId: string) => ReadVisibilitySnapshot | undefined;

export interface ReadCursorReceipt {
  line: number;
  next?: string;
  publish(): boolean;
}

/**
 * The answer to an approval prompt (ADR 0055, 0061): `session` lasts for the session; `always` is a
 * saved Allow rule, which the approval adapter has already stored - for the dispatcher it authorizes
 * exactly this call, like `once`.
 */
export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';
export const SETTINGS_VIEW_SECTIONS = ['mcp', 'model', 'appearance', 'permissions'] as const;
export type SettingsViewSection = (typeof SETTINGS_VIEW_SECTIONS)[number];

export interface ApprovalRequest {
  tool: string;
  capability:
    | 'agent.state.write'
    | 'agent.spawn'
    | 'fs.read'
    | 'fs.write'
    | 'process.execute'
    | 'network.connect'
    | 'network.search'
    | 'mcp.call'
    | 'settings.read';
  /** Workspace-relative target, or the exact command for `process.execute`. */
  target: string;
  reason: string;
  /** For commands: the canonical working directory (workspace-relative) and the sandbox. */
  workdir?: string;
  sandbox?: string;
  /** Why a shell launch has its effective sandbox. Absent for terminal input. */
  commandSandbox?: PermissionPromptRequest['commandSandbox'];
  /** Display-only details, separate from permission targets, rules and grants. */
  review?: PermissionPromptRequest['review'];
  scopeKey?: string;
  diffPreview?: string;
  /** The command asks to run once WITHOUT the sandbox (`dangerouslyDisableSandbox`, ADR 0061). */
  unsandboxed?: boolean;
  /** The command runs outside the sandbox because it matches a configured exclusion. */
  excluded?: boolean;
  /** True when the command matched the dangerous-command heuristic (`forced-rm`), for display. */
  dangerous?: boolean;
  /** Commands: parsed sub-commands for project rules, null when the script is unparsed (ADR 0040). */
  commands?: string[] | null;
  /** Direct-argv formatter request. Rules match the command, while target is a display label. */
  formatter?: {command: string; namedAsk?: 'exec_command' | 'formatter'};
  /** Model-supplied, user-facing reason for additional permissions. */
  justification?: string;
}

/** One line of the tool audit trail. `requested` is written before any prompt or execution. */
export interface ToolAuditRecord {
  at: string;
  callId: string;
  tool: string;
  target: string | null;
  phase: 'requested' | 'decided' | 'completed';
  decision?: 'allow' | 'ask' | 'deny' | ApprovalDecision;
  reason?: string;
  outcome?: ToolResult['status'];
  code?: string;
  scopeHash?: string;
}

export type ToolOutput = Omit<ToolResult, 'callId' | 'name'> & {
  /** Core may replace the full read page with a notice if the archive write succeeds. */
  archiveReadProjection?: true;
  /** Native Read only. Cursor validation and publication happen at the final result boundary. */
  readCursor?: ReadCursorReceipt;
  /** Internal paths from a prepared handler that stopped before producing a plan. */
  lessonPaths?: string[];
  commandObservation?: {
    output: string;
    stdout?: string;
    stderr?: string;
    orphanWarning?: string;
    truncated: boolean;
  };
  commandCapture?: NonNullable<CommandOutcome['capturedOutput']> & {incomplete: boolean};
};

export type Audit = (record: Omit<ToolAuditRecord, 'at' | 'callId' | 'tool'>) => void;

export interface CheckpointRestore {
  changes: CheckpointFile[];
  trustedRootsOnly?: boolean;
  beforeWrite?: (inverse: CheckpointFile[]) => boolean;
  afterWrite?: (output: ToolOutput) => void;
}

export interface ToolDispatcherOptions {
  /** Produces redacted host receipts for the optional lesson learner. */
  lessonsEnabled?: () => boolean;
  /** Only safe, bounded host projections. Never supplies a raw settings document. */
  settingsView?: (section: SettingsViewSection) => object;
  /** Owning conversation captured at command launch, including subagents. */
  sessionId?: () => string | undefined;
  /** Optional host attestation for callers outside the core TurnTools invocation path. */
  readVisibility?: ReadVisibilityPort;
  checkpoints?: {
    capture(changes: CheckpointFile[]): void;
    restore(id: string): CheckpointRestore;
    untrackedEffect?(): void;
  };
  workspace: WorkspaceRoot;
  outputArchive?: {
    store: ToolOutputArchive;
    scope(): OutputArchiveScope;
    /**
     * MUST fingerprint all effective source/tool policy configuration, including mutable policy
     * captured by any custom readPolicy closure. Search captures do not enumerate every source
     * file, so every changing rule must change this fingerprint. The dispatcher additionally
     * hashes grant scope/revocations, sandbox and mode; direct source-read revalidation supplements
     * this fingerprint and does not replace it.
     */
    permissionContext(): string;
    policy?(): 'allow' | 'ask' | 'deny' | undefined;
  };
  /** Discovered exact skill files; no arbitrary outside-workspace reads. */
  skills?: SkillCatalog;
  memories?: MemoriesPort;
  /** Plan/Review workflow restriction, checked again after awaiting approval. */
  analysisOnly?: () => boolean;
  grants: SessionGrants;
  /** Resolve to 'deny' for a dismissed or cancelled prompt. Notify when no UI could be asked. */
  approve(request: ApprovalRequest, signal?: AbortSignal, onPromptUnavailable?: () => void): Promise<ApprovalDecision>;
  /** Redact all outputs; incomplete prefixes must withhold any partial registered secret suffix. */
  redact(text: string, incomplete?: boolean): string;
  /** Stateful redaction for Read cursors that preserves source line breaks. Registrations invalidate it. */
  redactStream?(): {push(chunk: string): string; finish(): string; isCurrent(): boolean};
  audit?(record: ToolAuditRecord): void;
  stateDirectory?: string;
  /** Pure current project read-rule decision; hard builtin deny/secret gates always remain. */
  readPolicy?(relative: string, absolute: string): 'allow' | 'ask' | 'deny' | undefined;
  /** Current Edit rule, including canonical external targets; hard path restrictions remain. */
  writePolicy?(relative: string, absolute: string): 'allow' | 'ask' | 'deny' | undefined;
  /** Current named-tool rule, rechecked after agent_message approval. */
  toolPolicy?(tool: string): 'allow' | 'ask' | 'deny' | undefined;
  /** Effective merged permission rules for unconditional discovery filtering. */
  permissionRules?(): PermissionRuleSet | undefined;
  /** Live Bash rule decision for dispatcher-managed command authorization. */
  commandPolicy?(request: PermissionRuleRequest): 'allow' | 'ask' | 'deny' | undefined;
  /** Search deadline; defaults to 30 s. */
  searchDeadlineMs?: number;
  /**
   * ripgrep executable for grep (ADR 0038). Omitted: the trusted `rg` on PATH, if any; `null`:
   * always use the built-in search. A path inside the workspace is never used.
   */
  ripgrep?: string | null;
  /** Command runtime (ADR 0022). Without one exec_command is not offered; sandbox health gates sandboxed launches. */
  commands?: CommandRuntime;
  formatter?: FormatterConfig;
  /**
   * Configured command sandbox (ADR 0034). Read at prepare, authorization and revalidation, so a
   * change before launch invalidates the pending request. Defaults to read-only, on-request.
   */
  sandbox?: () => SandboxConfig;
  /** The sandbox network gate (ADR 0061, ADR 0123); without it sandboxed commands have loopback only. */
  proxy?: {ensure(): Promise<string>; ensureUnix?(): Promise<string>};
  /** Identity of the running turn, when the composition root tracks it. */
  turnId?: () => string | undefined;
  /** Language servers (ADR 0043); `lsp`/`lsp_rename` are offered only while they are available. */
  codeIntel?: LspManager;
  /** Optional advisory check for the descriptor list. Tool calls still use the real LSP availability gate. */
  codeIntelDiscoverable?: () => boolean;
  /** Public web operations, wired only by the composition root. */
  web?: {
    search?(query: string, numResults: number, signal?: AbortSignal): Promise<string>;
    searchEndpoint?: string;
    imageGeneration?: ImageGenerationPort;
  };
  /**
   * User-configured MCP tools (ADR 0068) and resources (ADR 0119), wired only by the composition
   * root. Names are `mcp__server__tool`. The dispatcher authorizes each call before `call`.
   */
  mcp?: {
    /** Optional cheap version token that changes whenever the live MCP tool catalog changes. */
    toolsVersion?(): string;
    tools(): readonly {
      name: string;
      description: string;
      inputSchema: Record<string, unknown>;
      readOnlyHint?: boolean;
      identity?: string;
      configurationOrigin?: 'plugin';
    }[];
    call(
      name: string,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<
      | string
      | {
          text: string;
          isError?: boolean;
          attachments?: Attachment[];
        }
    >;
    servers?(): readonly {name: string; identity: string}[];
    listResources?(
      server: string,
      signal?: AbortSignal,
    ): Promise<
      readonly {
        server: string;
        uri: string;
        name: string;
        description?: string;
        mimeType?: string;
        size?: number;
      }[]
    >;
    listResourceTemplates?(
      server: string,
      signal?: AbortSignal,
    ): Promise<
      readonly {
        server: string;
        uriTemplate: string;
        name: string;
        description?: string;
        mimeType?: string;
      }[]
    >;
    readResource?(
      server: string,
      uri: string,
      signal?: AbortSignal,
    ): Promise<string | {text: string; attachments?: Attachment[]}>;
  };
  /**
   * The agent's own session state (ADR 0042), owned by the composition root. Tools that need it
   * are offered only when it is wired.
   */
  agentState?: {
    updatePlan?(plan: PlanState): void;
    canEnterPlanMode?(): boolean;
    enterPlanMode?(input?: {reason?: string; title?: string}): {mode: 'plan'; path?: string};
    canWritePlan?(): boolean;
    savePlanDraft?(plan: string, title?: string): {path?: string; revision: number};
    getPlanDraft?(): {plan: string; title?: string; path?: string; revision?: number} | null;
    canProposePlan?(): boolean;
    proposePlan?(plan: string, signal?: AbortSignal, title?: string): Promise<PlanApprovalOutcome>;
    /** Ask the user (ADR 0042); resolves `unavailable` without a UI, and on abort the call is cancelled. */
    askUser?(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome>;
    /** Whether a user can answer now; the tool is offered only then (never in non-interactive runs). */
    canAskUser?(): boolean;
  };
  /** Nested subagent execution port (Wave 2 S5a), wired by the composition root. */
  subagents?: SubagentExecutionPort;
  /** Trusted lifecycle hooks (`PreToolUse`, `PostToolUse`, ADR 0120). Never grants permissions. */
  hooks?: HookPort;
}

/**
 * The session's sandbox settings, read per call (ADR 0061): `sandbox.enabled`,
 * `autoAllowBashIfSandboxed`, `excludedCommands`, `allowUnsandboxedCommands`, the writable
 * `additionalDirectories`, the permission mode and the path globs of `Read`/`Edit` deny rules.
 * `readOnly` narrows a subagent profile to an OS sandbox that cannot write the workspace.
 */
export interface SandboxConfig {
  enabled: boolean;
  readOnly?: boolean;
  autoAllowBash: boolean;
  excludedCommands: string[];
  allowUnsandboxed: boolean;
  additionalDirectories: string[];
  /** Commands may use the network through the domain-filtering proxy. */
  network: boolean;
  permissionMode: PermissionMode;
  denyRead?: string[];
  denyWrite?: string[];
  /** The effective read policy has at least one Read deny or ask rule, even with the sandbox off. */
  hasReadRestrictions?: boolean;
}

/** Without a configured sandbox a dispatcher is read-only: nothing can write and nothing escapes. */
export const DEFAULT_SANDBOX_CONFIG: SandboxConfig = {
  enabled: true,
  readOnly: true,
  autoAllowBash: true,
  excludedCommands: [],
  allowUnsandboxed: false,
  additionalDirectories: [],
  network: false,
  permissionMode: 'default',
};
