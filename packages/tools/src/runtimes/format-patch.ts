import type {CommandFilterOutcome, CommandSandbox, PermissionDecision} from '@cosmew/contracts';
import {commandText, evaluateExec} from '@cosmew/security';
import {MAX_PATCH_FILE_BYTES, type FileSnapshot, type WorkspaceRoot} from '@cosmew/workspace';
import {join} from 'node:path';
import {
  commandGrantTarget,
  readDecision,
  sandboxConfig,
  type ApprovalRequest,
  type Audit,
  type ToolDispatcherOptions,
} from '../context/main';
import type {PreparedTool} from '../handlers/types';
import {
  affectsFormatterCode,
  detectFormatters,
  formatterCodeFingerprint,
  formatterExecutableIdentity,
  formatterFor,
  type DetectedFormatter,
} from './formatters';

type Patch = Extract<PreparedTool, {kind: 'patch'}>;
type FormatterRequest = ApprovalRequest & {scopeKey: string};
type Authorization = {gate: {code?: string} | null; viaSession: boolean};
type Authorize = (
  decision: PermissionDecision,
  request: FormatterRequest,
  audit: Audit,
  signal?: AbortSignal,
) => Promise<Authorization>;
type Filtered = {output: string} | {reason: string};
type FormatterGrants = {revision: number; targets: Map<ToolDispatcherOptions['grants'], Set<string>>};

// Các dispatcher của subagent trong cùng workspace dùng chung trạng thái theo dõi thay đổi mã formatter.
const workspaceGrants = new WeakMap<WorkspaceRoot, FormatterGrants>();

function decodeOutput(outcome: CommandFilterOutcome): Filtered {
  switch (outcome.kind) {
    case 'exited':
      return {reason: `exited with code ${outcome.exitCode ?? 'unknown'}`};
    case 'oversized':
      return {reason: 'output exceeded the size limit'};
    case 'timeout':
      return {reason: 'timed out'};
    case 'unavailable':
      return {reason: 'is unavailable'};
    case 'ok': {
      if (!outcome.stdout.length) return {reason: 'returned empty output'};
      if (outcome.stdout.length > MAX_PATCH_FILE_BYTES) return {reason: 'output exceeded the size limit'};
      try {
        const output = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(outcome.stdout);
        return output.includes('\0') ? {reason: 'returned binary output'} : {output};
      } catch {
        return {reason: 'returned non-UTF-8 output'};
      }
    }
  }
}

/** Chỉ do ToolOrchestrator gọi, đi qua luồng quyền và audit tiêu chuẩn của nó. */
export class PatchFormatter {
  private readonly bySession = new Map<string, DetectedFormatter[]>();
  private readonly declined = new Set<string>();
  private readonly pending = new Map<string, Promise<Authorization>>();
  private readonly codeGrants: FormatterGrants;

  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly authorize: Authorize,
  ) {
    const {workspace} = options;
    this.codeGrants = workspaceGrants.get(workspace) ?? {revision: 0, targets: new Map()};
    workspaceGrants.set(workspace, this.codeGrants);
  }

  recordWrites(changes: readonly {path: string}[]): void {
    if (!changes.some(({path}) => affectsFormatterCode(path))) return;
    this.codeGrants.revision++;
    for (const [grants, targets] of this.codeGrants.targets) {
      for (const target of targets) {
        if (grants.has('process.execute', target)) grants.revoke('process.execute', target);
      }
    }
    this.codeGrants.targets.clear();
  }

  private session(): string {
    return this.options.sessionId?.() ?? this.options.grants.scopeId;
  }

  private sandbox(): CommandSandbox | undefined {
    const {formatter, commands, analysisOnly} = this.options;
    const config = sandboxConfig(this.options);
    if (
      !formatter?.enabled ||
      !formatter.autoFormat() ||
      !commands?.runFilter ||
      config.readOnly ||
      config.permissionMode === 'plan' ||
      analysisOnly?.()
    )
      return;
    const mode = config.enabled ? 'read-only' : 'danger-full-access';
    if (!commands.capabilities?.().modes.includes(mode)) return;
    return mode === 'read-only'
      ? {mode, network: false, denyRead: config.denyRead, denyWrite: config.denyWrite}
      : {mode, network: true, unsandboxed: true};
  }

  private sourceAllowed(snapshot: FileSnapshot): boolean {
    const {workspace} = this.options;
    return (
      (snapshot.base ?? workspace.root) === workspace.root &&
      readDecision(this.options, snapshot.path, join(workspace.root, snapshot.path)).effect === 'allow'
    );
  }

  enabled(): boolean {
    return this.sandbox() !== undefined;
  }

  async format(prepared: Patch, audit: Audit, signal?: AbortSignal): Promise<void> {
    const session = this.session();
    let formatters = this.bySession.get(session);
    if (!formatters) {
      try {
        formatters = detectFormatters(this.options);
      } catch {
        formatters = [];
      }
      this.bySession.set(session, formatters);
    }
    const {plan, runtime} = prepared;
    let failure: string | undefined;
    const formatted = new Set<string>();
    for (const change of plan.changes) {
      const {snapshot, after, moveFrom} = change;
      if (after === null || after === snapshot.content) continue;
      if (!this.sourceAllowed(snapshot) || (moveFrom && !this.sourceAllowed(moveFrom))) continue;
      const spec = formatterFor(formatters, snapshot.path);
      if (!spec) continue;
      try {
        const result = await this.filter(
          spec,
          snapshot.path,
          after,
          session,
          () => {
            if (!this.sourceAllowed(snapshot) || (moveFrom && !this.sourceAllowed(moveFrom))) return false;
            runtime.revalidate(plan);
            return true;
          },
          audit,
          signal,
        );
        if ('reason' in result) {
          failure ??= `Not formatted: ${spec.id} ${result.reason}.`;
          continue;
        }
        if (result.output !== after) runtime.replaceContent(change, result.output);
        formatted.add(spec.id);
      } catch {
        signal?.throwIfAborted();
        failure ??= `Not formatted: ${spec.id} is unavailable.`;
      }
    }
    if (plan.changes.some(change => change.formatted)) runtime.refreshPlan(plan);
    plan.formatNote =
      failure ??
      (formatted.size === 1
        ? `Formatted with ${[...formatted][0]}.`
        : formatted.size
          ? `Formatted with ${formatted.size} formatters.`
          : undefined);
  }

  private policy(command: string, segments: string[]) {
    const bash = this.options.formatter?.commandPolicy?.(command, segments);
    const exec = this.options.toolPolicy?.('exec_command');
    const named = this.options.toolPolicy?.('formatter');
    if ([bash, exec, named].includes('deny')) return 'deny';
    if (exec === 'ask') return 'exec_command';
    if (named === 'ask') return 'formatter';
    return bash;
  }

  private async approve(
    key: string,
    revision: number,
    decision: PermissionDecision,
    request: FormatterRequest,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Authorization | undefined> {
    // Tuần tự hoá câu hỏi cho từng formatter. Câu trả lời "once" chỉ tiêu thụ cho đúng lần gọi của nó.
    let pending: Promise<Authorization> | undefined;
    while ((pending = this.pending.get(key))) {
      await pending.catch(() => undefined);
      signal?.throwIfAborted();
    }
    if (this.declined.has(key) || revision !== this.codeGrants.revision) return;
    const approval = this.authorize(decision, request, audit, signal);
    this.pending.set(key, approval);
    try {
      const result = await approval;
      if (result.gate?.code === 'DENIED') this.declined.add(key);
      return result;
    } finally {
      this.pending.delete(key);
    }
  }

  private async filter(
    spec: DetectedFormatter,
    path: string,
    stdin: string,
    session: string,
    revalidate: () => boolean,
    audit: Audit,
    signal?: AbortSignal,
  ): Promise<Filtered> {
    signal?.throwIfAborted();
    const {executable} = spec;
    if (!executable || !spec.identity) return {reason: 'is unavailable'};
    const identity = formatterExecutableIdentity(executable);
    if (!identity || (!spec.local && identity !== spec.identity)) return {reason: 'executable changed'};
    if (Buffer.byteLength(stdin) > MAX_PATCH_FILE_BYTES) return {reason: 'input exceeded the size limit'};

    const {commands, grants, workspace, stateDirectory} = this.options;
    const argv: [string, ...string[]] = [executable, ...spec.args(path)];
    const command = commandText(argv);
    const alias = commandText([spec.program, ...argv.slice(1)]);
    const segments = alias === command ? [command] : [command, alias];
    const sandbox = this.sandbox();
    if (!sandbox || !commands?.runFilter) return {reason: 'is unavailable'};
    const config = sandboxConfig(this.options);
    const decision = evaluateExec(command, '.', workspace.root, {
      stateDirectory,
      sandbox,
      autoAllow: !spec.local && config.autoAllowBash,
    });
    const rule = this.policy(command, segments);
    const target = (
      spec.local
        ? `Run ${spec.id} from this project's node_modules to format ${path}?`
        : `Format ${path} with ${spec.id}`
    ).slice(0, 1024);
    const key = JSON.stringify([session, spec.id]);
    if (decision.effect === 'deny' || rule === 'deny' || this.declined.has(key)) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'formatter-policy-or-session'});
      return {reason: 'was denied'};
    }
    if (!sandbox.unsandboxed && !commands.availability().ok) return {reason: 'sandbox is unavailable'};
    const fingerprint = formatterCodeFingerprint(this.options, spec, executable, path);
    if (!fingerprint) return {reason: 'could not verify its configuration or package'};
    const scope = JSON.stringify([commands.id, sandbox, config.permissionMode, config.autoAllowBash, rule]);
    const {revision} = this.codeGrants;
    const grant = commandGrantTarget(
      spec.id,
      workspace.root,
      scope,
      JSON.stringify([session, identity, fingerprint, revision]),
    );
    const generation = grants.generationFor('process.execute');
    const authorization = await this.approve(
      key,
      revision,
      decision,
      {
        tool: 'formatter',
        capability: 'process.execute',
        target,
        formatter: {command, namedAsk: rule === 'exec_command' || rule === 'formatter' ? rule : undefined},
        commands: rule === 'ask' ? segments : [command],
        workdir: '.',
        reason: spec.local ? 'workspace-formatter' : decision.reason,
        commandSandbox: sandbox.unsandboxed ? 'disabled' : 'sandboxed',
        scopeKey: grant,
        review: {cwd: workspace.root, target: spec.local ? `${target}\n${command}` : command},
      },
      audit,
      signal,
    );
    if (revision !== this.codeGrants.revision) {
      if (authorization?.viaSession && grants.has('process.execute', grant)) grants.revoke('process.execute', grant);
      audit({target, phase: 'decided', decision: 'deny', reason: 'formatter-code-changed'});
      return {reason: 'configuration or package changed'};
    }
    if (!authorization || authorization.gate) return {reason: 'was denied'};
    if (authorization.viaSession) {
      const targets = this.codeGrants.targets.get(grants) ?? new Set<string>();
      targets.add(grant);
      this.codeGrants.targets.set(grants, targets);
    }
    const current = sandboxConfig(this.options);
    const currentScope = JSON.stringify([
      commands.id,
      this.sandbox(),
      current.permissionMode,
      current.autoAllowBash,
      this.policy(command, segments),
    ]);
    if (
      scope !== currentScope ||
      this.session() !== session ||
      grants.generationFor('process.execute') !== generation ||
      (authorization.viaSession && !grants.has('process.execute', grant)) ||
      formatterExecutableIdentity(executable) !== identity ||
      !revalidate()
    ) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'formatter-revalidation'});
      return {reason: 'permissions or executable changed'};
    }
    if (formatterCodeFingerprint(this.options, spec, executable, path) !== fingerprint) {
      audit({target, phase: 'decided', decision: 'deny', reason: 'formatter-code-changed'});
      return {reason: 'configuration or package changed'};
    }
    signal?.throwIfAborted();
    audit({target, phase: 'decided', decision: 'allow', reason: 'formatter-launch'});
    const outcome = await commands.runFilter({argv, cwd: workspace.root, stdin, sandbox}, signal);
    signal?.throwIfAborted();
    return decodeOutput(outcome);
  }
}
