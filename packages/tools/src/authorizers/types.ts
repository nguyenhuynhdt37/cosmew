import type {LspDiagnostic} from '@cosmew/code-intel';
import type {HookRanEvent, PermissionDecision, SubagentEvent, ToolCall, ToolResult} from '@cosmew/contracts';
import type {ResolvedPath} from '@cosmew/workspace';
import type {
  ApprovalDecision,
  ApprovalDenialReason,
  ApprovalRequest,
  Audit,
  SandboxConfig,
  ToolDispatcherOptions,
  ToolOutput,
} from '../context/types';
import type {PreparedTool, ToolHandler} from '../handlers/types';
import type {PatchFormatter} from '../runtimes/format-patch';

export type Authorization = {
  gate: ToolOutput | null;
  viaSession: boolean;
  scopeHash?: string;
  sourceRead?: {file: ResolvedPath; decision: PermissionDecision};
  readDecision?: PermissionDecision;
};

export type ActivePreparedTool = Exclude<PreparedTool, {kind: 'deferred'}>;
export type LspRuleAuthorization = {gate: ToolOutput | null; revalidate: () => ToolOutput | null};

export interface ActiveHookTurnContext {
  toolName: string;
  toolUseId: string;
  getHookInput: () => unknown;
  enabled: boolean;
  onEvent?: (event: SubagentEvent | HookRanEvent) => void;
  addPermissionContext: (text: string) => void;
}

export interface PermissionCheckParams {
  decision: PermissionDecision;
  request: ApprovalRequest;
  grant: string;
  target: string;
  audit: Audit;
  deniedByPolicy: string;
  deniedByUser: string;
  signal?: AbortSignal;
  allowPrompt?: boolean;
}

export interface PermissionGateway {
  requestUserApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<{answer: ApprovalDecision; blockedReason?: string; denialReason?: ApprovalDenialReason}>;
  permission(params: PermissionCheckParams): Promise<Authorization>;
}

export interface AuthRuntime {
  readonly options: ToolDispatcherOptions;
  readonly gateway: PermissionGateway;
  readonly patchFormatter: PatchFormatter;
  readonly approvedProgramSessions: Map<string, string>;
  resolveRoute(name: string): {handler: ToolHandler} | ToolOutput;
}

export interface CheckpointWritePolicySnapshot {
  mode: SandboxConfig['permissionMode'];
  roots: string;
  effects: (('allow' | 'ask' | 'deny') | undefined)[];
}

export interface ImageWriteAuthSnapshot {
  scopeKey: string;
  decisionEffect: PermissionDecision['effect'];
  decisionReason: string;
  generation: number;
  outsideWorkspace: boolean;
  editRule?: 'allow' | 'ask' | 'deny';
  toolRule?: 'allow' | 'ask' | 'deny';
  referenceReads?: readonly {file: ResolvedPath; viaSession: boolean; decision?: PermissionDecision}[];
}

export interface InvokePolicyState {
  readonly call: ToolCall;
  readonly resolvedHandler: ToolHandler;
  readonly effectiveInput: unknown;
  readonly signal?: AbortSignal;
  readonly audit: Audit;
  readonly checkpointRestore?: 'rewind' | 'one-step';
  readonly learn: boolean;
  readonly lspRule?: LspRuleAuthorization;
  readonly inputGeneration: number;
  restorePolicy?: CheckpointWritePolicySnapshot;
  imageAuth?: ImageWriteAuthSnapshot;
  beforeDiagnostics?: Map<string, LspDiagnostic[] | undefined>;
  changedPaths?: string[];
  unscopedChange?: true;
  capturedEvidence?: {content: string; truncated: boolean};
  finish(output: ToolOutput, hookContext?: string): ToolResult;
  sanitizeCommandCapture(output: ToolOutput, polledSession?: string): {content: string; truncated: boolean} | undefined;
}

export interface PolicyHandler<P extends ActivePreparedTool = ActivePreparedTool> {
  beforeAuthorize?(runtime: AuthRuntime, state: InvokePolicyState, prepared: P): Promise<void> | void;
  authorize(runtime: AuthRuntime, state: InvokePolicyState, prepared: P): Promise<Authorization> | Authorization;
  revalidate?(
    runtime: AuthRuntime,
    state: InvokePolicyState,
    prepared: P,
    authorization: Authorization,
  ): ToolResult | null;
  prepareExecution?(
    runtime: AuthRuntime,
    state: InvokePolicyState,
    prepared: P,
    authorization: Authorization,
  ): Promise<ToolResult | null> | ToolResult | null;
  beforeExecute?(runtime: AuthRuntime, state: InvokePolicyState, prepared: P): ToolOutput | undefined;
  tracksUntrackedCheckpoint?(prepared: P): boolean;
  afterExecute?(
    runtime: AuthRuntime,
    state: InvokePolicyState,
    prepared: P,
    output: ToolOutput,
    authorization: Authorization,
  ): Promise<ToolOutput | {early: ToolResult}> | ToolOutput | {early: ToolResult};
  beforeReturn?(
    runtime: AuthRuntime,
    state: InvokePolicyState,
    prepared: P,
    output: ToolOutput,
    authorization: Authorization,
    extraHookContext: string,
  ): ToolResult | undefined;
}
