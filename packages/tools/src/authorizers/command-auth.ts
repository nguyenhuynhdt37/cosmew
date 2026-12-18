import {classifyCommand, commandText, isKnownSafeCommand, isProgramLaunch} from '@cosmew/security';
import {createHash} from 'node:crypto';
import {effectiveSandboxMode, sandboxConfig, type ApprovalRequest, type Audit, type ToolOutput} from '../context/main';
import {reviewKnownSafePaths} from '../exec/shell/known-safe';
import {ensureShellParser, shellParsers} from '../exec/shell/shell-parse';
import {ownedStdinSession} from '../handlers/exec/stdin';
import {additionalDirectories, outsideWorkingDirectories, resolveWorkspacePath} from '../working-roots';
import {
  commandDecision,
  commandGrant,
  excludedFromSandbox,
  rememberProgramSession,
  type CommandPathReview,
  type PreparedCommand,
} from './command-auth-helpers';
import type {Authorization, AuthRuntime, PolicyHandler} from './types';

async function authorizeCommand(
  runtime: AuthRuntime,
  prepared: PreparedCommand,
  audit: Audit,
  signal?: AbortSignal,
): Promise<Authorization> {
  const {options, gateway} = runtime;
  const {command, file, runtime: cmdRuntime, label} = prepared;
  let pathReview: CommandPathReview | undefined;
  if (!prepared.stdin) {
    // Phân loại kiểu Codex (ADR 0040); nếu không nạp được bộ phân tích thì đóng an toàn (fail closed).
    const ready = await ensureShellParser();
    signal?.throwIfAborted();
    prepared.classification = classifyCommand(
      command,
      prepared.shell ?? 'bash',
      shellParsers,
      ready,
      options.workspace.root,
    );
    // Lệnh được loại trừ khỏi sandbox chạy ngoài sandbox theo luồng xin quyền bình thường.
    if (excludedFromSandbox(options, prepared) && prepared.sandbox) {
      prepared.excluded = true;
      prepared.sandbox.mode = 'danger-full-access';
      prepared.sandbox.network = true;
      prepared.sandbox.unsandboxed = true;
      delete prepared.sandbox.writableRoots;
      delete prepared.sandbox.denyRead;
      delete prepared.sandbox.denyWrite;
    }
    // Không dùng shell đã bóc tách từ bước phân loại rule để tự động duyệt ngầm.
    const plain = ready && !prepared.login ? shellParsers.plain(command) : null;
    prepared.programLaunch =
      prepared.sandbox?.unsandboxed &&
      isProgramLaunch(plain, file.absolute, options.workspace.root, additionalDirectories(options));
    if (
      process.platform !== 'win32' &&
      !prepared.toolName &&
      !prepared.escapeRequested &&
      !prepared.excluded &&
      plain?.length &&
      plain.every(isKnownSafeCommand)
    ) {
      prepared.safeCommands = plain;
      pathReview = reviewKnownSafePaths(options, plain, file.absolute);
      prepared.safeTargets = createHash('sha256').update(JSON.stringify(pathReview.targets)).digest('hex');
    }
  }
  const {decision, blockBypass: decisionBlocksBypass} = commandDecision(runtime, prepared, file, pathReview);
  prepared.authorizedEffect = decision.effect;
  // Sau khi xét loại trừ và vượt sandbox, từ chối sớm lệnh không thể chạy trong sandbox trước khi hỏi.
  // Giữ các từ chối policy (gồm plan/chỉ đọc) đi theo nhánh quyền hiện hành.
  if (
    !prepared.stdin &&
    !prepared.sandbox?.unsandboxed &&
    decision.effect !== 'deny' &&
    !options.analysisOnly?.() &&
    !cmdRuntime.availability().ok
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
  const grant = commandGrant(prepared);
  const sandboxEnabled = sandboxConfig(options).enabled;
  const stdinUnsandboxedEscape = prepared.stdin?.launch.unsandboxed === true && sandboxEnabled;
  const blockBypass =
    decision.effect === 'ask' &&
    (decisionBlocksBypass || prepared.escapeRequested || prepared.escalation || stdinUnsandboxedEscape);
  let commandSandbox: ApprovalRequest['commandSandbox'] = prepared.stdin?.launch.unsandboxed
    ? sandboxEnabled
      ? 'escape'
      : 'disabled'
    : undefined;
  let sandbox = prepared.stdin?.launch.unsandboxed ? (sandboxEnabled ? 'NO SANDBOX' : 'sandbox off') : cmdRuntime.label;
  if (prepared.sandbox) {
    if (prepared.escalation || prepared.excluded) {
      commandSandbox = prepared.escalation ? 'escape' : 'excluded';
      sandbox = 'NO SANDBOX';
    } else if (prepared.sandbox.unsandboxed) {
      commandSandbox = prepared.escapeRequested ? 'escape' : 'disabled';
      sandbox = prepared.escapeRequested ? 'NO SANDBOX' : 'sandbox off';
    } else {
      commandSandbox = 'sandboxed';
      sandbox = `${cmdRuntime.label} · ${prepared.sandbox.mode === 'read-only' ? 'read-only' : 'sandboxed'}`;
    }
  }
  return gateway.permission({
    decision,
    request: {
      tool: prepared.toolName ?? 'exec_command',
      capability: 'process.execute',
      target: command,
      workdir: prepared.outsideCwd ? file.absolute : file.relative,
      sandbox,
      review: {
        cwd: file.absolute,
        outsideWorkspace: prepared.outsideCwd,
        ...(prepared.justification ? {justification: options.redact(prepared.justification).slice(0, 2048)} : {}),
      },
      ...(commandSandbox ? {commandSandbox} : {}),
      // Quyết định duyệt gắn chặt đúng lệnh, thư mục và cấu hình sandbox này (ADR 0055).
      scopeKey: grant,
      reason: decision.reason,
      ...(prepared.escapeRequested || prepared.escalation || stdinUnsandboxedEscape ? {unsandboxed: true} : {}),
      ...(blockBypass ? {blockBypass: true} : {}),
      ...(prepared.excluded ? {excluded: true} : {}),
      ...(prepared.classification?.dangerous ? {dangerous: true} : {}),
      ...(prepared.justification ? {justification: options.redact(prepared.justification)} : {}),
      ...(prepared.classification
        ? {commands: prepared.classification.commands?.map(commandText) ?? null}
        : prepared.stdin
          ? {}
          : {commands: null}),
    },
    grant,
    target: label,
    audit,
    deniedByPolicy:
      decision.reason === 'stdin-policy-tightened'
        ? 'This terminal was launched with broader permissions than the current sandbox allows; start a new command instead. Nothing was sent.'
        : decision.reason === 'unsandboxed-forbidden'
          ? 'Running a command without the sandbox is not allowed (sandbox.allowUnsandboxedCommands is false). Nothing was run. Work inside the sandbox or ask the user to change the setting.'
          : `Command denied by policy (${decision.reason}). Nothing was run.`,
    deniedByUser: prepared.escalation
      ? 'The user denied running this command without the sandbox. Nothing was run.'
      : 'The user denied running this command. Nothing was run.',
    signal,
  });
}

function revalidateCommand(
  runtime: AuthRuntime,
  prepared: PreparedCommand,
  viaSession: boolean,
  audit: Audit,
): ToolOutput | null {
  const {options} = runtime;
  const {file, runtime: cmdRuntime, runtimeId, label} = prepared;
  if (prepared.sessionId) {
    const session = ownedStdinSession(options, cmdRuntime, prepared.sessionId);
    if (!session || session.cwd !== prepared.workdir)
      return {
        status: 'denied',
        code: 'SESSION_EXPIRED',
        content: 'The session expired before input approval. Nothing was sent.',
        target: label,
      };
  }
  const grant = commandGrant(prepared);
  const transport = prepared.stdin && (!prepared.stdin.chars || prepared.stdin.chars === '\u0003');
  const again = transport ? file : resolveWorkspacePath(options, prepared.workdir);
  if (prepared.programLaunch) {
    prepared.programLaunch = isProgramLaunch(
      shellParsers.plain(prepared.command),
      again.absolute,
      options.workspace.root,
      additionalDirectories(options),
    );
  }
  const pathReview = prepared.safeCommands && reviewKnownSafePaths(options, prepared.safeCommands, again.absolute);
  const {decision: current} = commandDecision(runtime, prepared, again, pathReview);
  // Cấu hình sandbox là một phần của chấp thuận: thay đổi trước lúc chạy sẽ làm vô hiệu nó (không áp bù).
  const config = sandboxConfig(options);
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
        ? !excludedFromSandbox(options, {
            ...prepared,
            excluded: false,
            sandbox: {...prepared.sandbox, unsandboxed: false},
          })
        : effectiveSandboxMode(options, cmdRuntime) !== prepared.sandbox.mode || sandboxBoundsChanged);
  if (
    again.absolute !== file.absolute ||
    again.kind !== 'directory' ||
    outsideWorkingDirectories(options, again.absolute) !== prepared.outsideCwd ||
    current.effect === 'deny' ||
    (prepared.authorizedEffect === 'allow' && current.effect !== 'allow') ||
    (pathReview &&
      createHash('sha256').update(JSON.stringify(pathReview.targets)).digest('hex') !== prepared.safeTargets) ||
    sandboxChanged ||
    cmdRuntime.id !== runtimeId ||
    (viaSession && !options.grants.has('process.execute', grant))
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
  if (!prepared.stdin && !prepared.sandbox?.unsandboxed && !cmdRuntime.availability().ok)
    return {
      status: 'error',
      code: 'SANDBOX_UNAVAILABLE',
      content: 'The command sandbox is unavailable. Nothing was run.',
      target: label,
    };
  return null;
}

export const commandPolicyHandler: PolicyHandler<PreparedCommand> = {
  authorize(runtime, state, prepared) {
    return authorizeCommand(runtime, prepared, state.audit, state.signal);
  },
  revalidate(runtime, state, prepared, authorization) {
    const denied = revalidateCommand(runtime, prepared, authorization.viaSession, state.audit);
    return denied ? state.finish(denied) : null;
  },
  tracksUntrackedCheckpoint: () => true,
  afterExecute(runtime, state, prepared, output) {
    if (!prepared.stdin && output.status === 'ok' && output.sessionId) {
      rememberProgramSession(runtime, prepared, output.sessionId, state.inputGeneration);
    }
    if (runtime.options.outputArchive) {
      state.capturedEvidence = state.sanitizeCommandCapture(output, prepared.sessionId);
    }
    return output;
  },
};
