import type {LspDiagnostic} from '@cosmew/code-intel';
import type {
  HookRanEvent,
  PermissionDecision,
  SubagentEvent,
  ToolCall,
  ToolResult,
  VerificationDispatch,
  VerificationWorkspaceObservation,
} from '@cosmew/contracts';
import type {ResolvedPath} from '@cosmew/workspace';
import type {ApprovalDecision, ApprovalRequest, Audit, ToolDispatcherOptions, ToolOutput} from '../context';
import type {UiObservations} from '../exec/verification-ui-adapter';
import type {PreparedTool, ToolHandler} from '../handlers/types';
import type {PatchFormatter} from '../runtimes/format-patch';
import type {VerificationObserver} from '../verification-observer';

export type Authorization = {
  gate: ToolOutput | null;
  viaSession: boolean;
  scopeHash?: string;
  sourceRead?: {file: ResolvedPath; decision: PermissionDecision};
  readDecision?: PermissionDecision;
  policyDenied?: string;
  denialReason?: string;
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

export interface PermissionGateway {
  requestUserApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<{answer: ApprovalDecision; blockedReason?: string}>;
  permission(
    decision: PermissionDecision,
    request: ApprovalRequest,
    grant: string,
    target: string,
    audit: Audit,
    deniedByPolicy: string,
    deniedByUser: string,
    signal?: AbortSignal,
    allowPrompt?: boolean,
  ): Promise<Authorization>;
}

export interface AuthRuntime {
  readonly options: ToolDispatcherOptions;
  readonly gateway: PermissionGateway;
  readonly observer: VerificationObserver;
  readonly patchFormatter: PatchFormatter;
  readonly approvedProgramSessions: Map<string, string>;
  resolveRoute(name: string): {handler: ToolHandler} | ToolOutput;
}

export interface CheckpointWritePolicySnapshot {
  mode: ReturnType<typeof import('../context').sandboxConfig>['permissionMode'];
  roots: string;
  effects: (('allow' | 'ask' | 'deny') | undefined)[];
}

export interface InvokePolicyState {
  readonly call: ToolCall;
  readonly resolvedHandler: ToolHandler;
  readonly effectiveInput: unknown;
  readonly signal?: AbortSignal;
  readonly audit: Audit;
  readonly checkpointRestore?: 'rewind' | 'one-step';
  readonly verification?: VerificationDispatch;
  readonly observation?: NonNullable<ToolResult['verification']>;
  readonly learn: boolean;
  readonly lspRule?: LspRuleAuthorization;
  readonly inputGeneration: number;
  restorePolicy?: CheckpointWritePolicySnapshot;
  uiTracked?: boolean;
  uiSession?: string;
  uiReview?: ReturnType<UiObservations['approvalContext']>;
  authorizeNetwork?: () => boolean;
  authorizeKeys?: () => boolean;
  liveDenial?: {rule?: string};
  beforeDiagnostics?: Map<string, LspDiagnostic[] | undefined>;
  endObservation?: () => void;
  shellWorkspace?: VerificationWorkspaceObservation;
  appliedPaths: string[];
  changedPaths?: string[];
  unscopedChange?: true;
  capturedEvidence?: {content: string; truncated: boolean};
  mcpHooks?: ReturnType<VerificationObserver['beginMcp']>;
  setLiveDenial(rule?: string): void;
  blockProbe(
    prepared: PreparedTool,
    reason: string,
    rule?: string,
    code?: string,
    detail?: string,
  ): ToolResult | undefined;
  finishAuthorization(prepared: PreparedTool, output: ToolOutput, authorization?: Authorization): ToolResult;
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
  beginExecution?(runtime: AuthRuntime, state: InvokePolicyState, prepared: P): void;
  finallyExecution?(
    runtime: AuthRuntime,
    state: InvokePolicyState,
    prepared: P,
    output: ToolOutput | undefined,
  ): Promise<void> | void;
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
