import {
  browserProbeTool,
  normalizeVerificationQaPath,
  uiProbeTool,
  verificationProbeSchema,
  type PermissionDecision,
  type ToolPort,
  type ToolResult,
  type UiProbePlatform,
  type VerificationDispatch,
  type VerificationProbe,
  type VerificationWorkspaceObservation,
} from '@cosmew/contracts';
import {commandText} from '@cosmew/security';
import {sandboxConfig, type ToolDispatcherOptions, type ToolOutput} from './context';
import {NativeCommandRuntime} from './exec/native';
import {detectRuntimeErrors} from './exec/runtime-errors';
import {testSummary} from './exec/test-summary';
import {BrowserObservations, browserServerLogs} from './exec/verification-browser';
import {UiObservations} from './exec/verification-ui-adapter';
import {inspectScreenshotAttachment} from './exec/visual-inspect';
import type {PreparedTool, ToolHandler} from './handlers/types';
import {probeDigest, probeText, verificationCwd} from './handlers/verification-probes';
import {clipBytes} from './limits';
import {VerificationWorkspace} from './verification-workspace';

export type ProbeBlock = {probe: VerificationProbe; code: string; detail?: string};

type PreparedMcp = Extract<PreparedTool, {kind: 'mcp'}>;
type PreparedCommand = Extract<PreparedTool, {kind: 'command'}>;
type PreparedReadOrSearch = Extract<PreparedTool, {kind: 'read' | 'search'}>;

/** Tracks verification probes, denial caching, workspace diffs, and UI/browser/command observations. */
export class VerificationObserver {
  readonly workspace: VerificationWorkspace;
  readonly browser: BrowserObservations;
  readonly ui: UiObservations;
  private readonly blockedProbes = new WeakMap<VerificationDispatch, Map<string, ProbeBlock>>();

  constructor(
    private readonly options: ToolDispatcherOptions,
    readonly probes: ReadonlyMap<string, ToolHandler>,
    private readonly browserTools: () => string[],
    private readonly uiTools: (platform: UiProbePlatform) => string[],
    readOracle: NonNullable<ToolPort['verificationOracle']>,
  ) {
    this.workspace = new VerificationWorkspace(options, readOracle);
    this.ui = UiObservations.forConnection(options.mcp);
    this.browser = BrowserObservations.forConnection(options.mcp, {
      inspectScreenshot: inspectScreenshotAttachment,
      serverLogs: (observation, url, sessionId) => browserServerLogs(options, observation, url, sessionId),
    });
  }

  observeWorkspace(dispatch: VerificationDispatch, appliedPaths?: readonly string[]): Promise<void> {
    return this.workspace.observe(dispatch, appliedPaths);
  }

  beginWorkspaceTool(dispatch: VerificationDispatch): (() => void) | undefined {
    return this.workspace.beginTool(dispatch);
  }

  observeShell(dispatch: VerificationDispatch): Promise<VerificationWorkspaceObservation | undefined> {
    return this.workspace.shell(dispatch);
  }

  isBrowserTool(callName: string): boolean {
    return this.browserTools().includes(callName);
  }

  isUiTrackedTool(callName: string): boolean {
    const uiTool = uiProbeTool(callName);
    return !!uiTool && this.uiTools(uiTool.platform).includes(callName);
  }

  probeKey(
    callName: string,
    effectiveInput: unknown,
    prepared: PreparedTool | ToolOutput,
    verification?: VerificationDispatch,
  ): string | undefined {
    if (!verification) return;
    if (!('kind' in prepared)) {
      const probe = prepared.verificationProbe;
      if (probe?.kind === 'http') return JSON.stringify(['http', probe.target.url, probe.target.method]);
      return;
    }
    if (prepared.kind === 'verification-http')
      return JSON.stringify(['http', prepared.target.url, prepared.target.method]);
    if (prepared.kind === 'command' && callName === 'verify_terminal')
      return JSON.stringify(['terminal', prepared.file.absolute, prepared.command]);
    if (prepared.kind === 'mcp') {
      const session = this.options.sessionId?.();
      if (this.isUiTrackedTool(callName)) {
        const context = this.ui.approvalContext(
          callName,
          prepared.uiInput,
          prepared.identity,
          session,
          this.options.redact,
        );
        return JSON.stringify([callName, prepared.identity, session, context?.target]);
      }
      return this.browser.targetKey(callName, effectiveInput, prepared.identity, session);
    }
  }

  uiDenialContext(callName: string, initialPrepared: PreparedTool | ToolOutput, key: string | undefined) {
    if (key !== undefined && 'kind' in initialPrepared && initialPrepared.kind === 'mcp' && uiProbeTool(callName)) {
      return {
        uiDenialKey: key,
        uiDenialReceipt: this.ui.denialReceipt(
          callName,
          initialPrepared.uiInput,
          initialPrepared.identity,
          this.options.sessionId?.(),
          this.options.redact,
        ),
      };
    }
    return {uiDenialKey: undefined, uiDenialReceipt: undefined};
  }

  uiApprovalContext(
    callName: string,
    prepared: PreparedMcp,
    uiTracked: boolean | undefined,
    uiSession: string | undefined,
  ) {
    return uiProbeTool(callName)
      ? this.ui.approvalContext(
          callName,
          prepared.uiInput,
          prepared.identity,
          uiTracked ? uiSession : undefined,
          this.options.redact,
        )
      : undefined;
  }

  getBlockedProbe(verification: VerificationDispatch, key: string): ProbeBlock | undefined {
    return this.blockedProbes.get(verification)?.get(key);
  }

  buildProbeBlock(
    verification: VerificationDispatch,
    callName: string,
    effectiveInput: unknown,
    prepared: PreparedTool,
    reason: string,
    rule?: string,
    code = 'DENIED',
    detail?: string,
    uiDenial?: {key?: string; receipt?: ReturnType<UiObservations['denialReceipt']>},
  ): ProbeBlock | undefined {
    const key = uiDenial?.key ?? this.probeKey(callName, effectiveInput, prepared, verification);
    if (key === undefined) return;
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
        this.browser.denied(callName, effectiveInput, prepared.identity, session, this.options.redact, denial) ??
        uiDenial?.receipt?.(denial);
    }
    if (!probe) return;
    const blocked = this.blockedProbes.get(verification) ?? new Map<string, ProbeBlock>();
    if (!this.blockedProbes.has(verification)) this.blockedProbes.set(verification, blocked);
    const block = {probe, code, detail};
    blocked.set(key, block);
    return block;
  }

  /** Agent state touches no workspace, process or network: allowed, but audited like any call. */
  verificationRestriction(tool: string): boolean {
    const config = sandboxConfig(this.options);
    return (
      config.permissionMode === 'plan' ||
      config.readOnly ||
      !!this.options.analysisOnly?.() ||
      this.options.toolPolicy?.(tool) === 'deny' ||
      (tool === 'verify_terminal' && this.options.toolPolicy?.('exec_command') === 'deny')
    );
  }

  verificationQaRestricted(): boolean {
    const config = sandboxConfig(this.options);
    return config.readOnly || config.permissionMode === 'plan' || !!this.options.analysisOnly?.();
  }

  probeDenyRule(tool: string, prepared: PreparedTool): string | undefined {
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

  verificationNetworkDecision(origin: string): PermissionDecision {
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

  decorateCommandObservation(
    observation: NonNullable<ToolResult['verification']>,
    callName: string,
    effectiveInput: unknown,
    prepared: PreparedCommand,
  ): void {
    if (callName === 'exec_command') {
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
    } else if (callName === 'write_stdin' && prepared.stdin && !prepared.stdin.chars && !prepared.stdin.interrupt) {
      observation.readOnlyPoll = true;
    }
  }

  recordQaReadPaths(
    observation: NonNullable<ToolResult['verification']>,
    prepared: PreparedReadOrSearch,
    output: ToolOutput,
  ): void {
    if (output.status !== 'ok' || prepared.file.root !== this.options.workspace.root) return;
    const paths = prepared.kind === 'read' ? [prepared.file.relative] : (output.readPaths ?? []);
    const verified = paths.flatMap(raw => {
      const path = normalizeVerificationQaPath(raw);
      return path && this.options.redact(path) === path ? [path] : [];
    });
    if (verified.length) observation.readPaths = verified.slice(0, 64);
  }

  buildCommandProbe(
    prepared: PreparedCommand,
    output: ToolOutput,
    shellWorkspace?: VerificationWorkspaceObservation,
  ): VerificationProbe | undefined {
    if (!output.commandObservation || output.exitCode === undefined) return;
    const {stdout, stderr, output: combinedOutput, identity, truncated, orphanWarning} = output.commandObservation;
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
    return verificationProbeSchema.parse({
      kind: 'command',
      target,
      observation: commandRecord,
      digest: probeDigest([target, commandRecord, text]),
      excerpt: clipBytes(text, 4096).text,
    });
  }

  beginMcp(
    callName: string,
    callId: string,
    effectiveInput: unknown,
    prepared: PreparedMcp,
    uiTracked: boolean,
    verification?: VerificationDispatch,
  ) {
    const session = this.options.sessionId?.();
    return {
      browser: this.browser.begin(
        callName,
        callId,
        effectiveInput,
        prepared.identity,
        session,
        this.options.redact,
        !!verification && this.isBrowserTool(callName),
      ),
      ui: this.ui.begin(
        callName,
        callId,
        prepared.uiInput,
        prepared.identity,
        session,
        this.options.redact,
        uiTracked,
        !!verification,
      ),
    };
  }
}
