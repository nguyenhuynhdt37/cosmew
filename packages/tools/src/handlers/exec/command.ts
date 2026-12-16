import type {CommandRequest, CommandRuntime, CommandSandbox} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {effectiveSandboxMode, sandboxConfig, type ToolDispatcherOptions, type ToolOutput} from '../../context/main';
import {outsideWorkingDirectories, resolveWorkspacePath} from '../../working-roots';
import {EXEC_LIMITS, clampYield, execDescriptor, execInput, shellOf, type ExecInput} from '../../exec/command';
import {runCommand} from '../../runtimes/process';
import {guardKnownSafeRequest} from '../../exec/shell/known-safe';
import {NativeCommandRuntime} from '../../exec/runtime/native';
import type {PreparedTool, ToolHandler} from '../types';

const refuse = (code: string, content: string): ToolOutput => ({status: 'error', code, content});

/** Năng lực mặc định giả định cho các runtime trước ADR 0034: chỉ pipe, bash, không mạng. */
const LEGACY_CAPABILITIES = {network: false, tty: false, unsandboxed: false, shells: ['bash'] as ('bash' | 'sh')[]};

/**
 * Chuẩn bị `exec_command` (Codex handlers/unified_exec/preparation.rs, ghim tại 75fc67e8, theo
 * cấu hình ADR 0061): xác thực đối số, quyết định sandbox hiệu lực và tạo yêu cầu.
 * Không gì chạy tại đây; orchestrator sẽ cấp quyền và kiểm tra lại trước `execute`.
 */
export function commandHandler(options: ToolDispatcherOptions): ToolHandler {
  const available = (discovery = false) => {
    const runtime = options.commands;
    if (!runtime) return false;
    const config = sandboxConfig(options);
    if ((!config.enabled || config.allowUnsandboxed) && runtime.capabilities?.().unsandboxed === true) return true;
    if (discovery && runtime instanceof NativeCommandRuntime) return runtime.knownAvailability()?.ok ?? true;
    return runtime.availability().ok;
  };
  return {
    descriptor: execDescriptor,
    // Cung cấp khi backend khỏe, khi sandbox đang tắt, hoặc khi người dùng cho phép lệnh ngoài sandbox
    // (mỗi lần chạy đó vẫn cần duyệt riêng; lệnh bắt buộc sandbox sẽ fail-closed). Chỉ khi
    // `allowUnsandboxedCommands: false` đi cùng backend lỗi thì mới gỡ bỏ tool.
    available,
    discoverable: () => available(true),
    unavailable: {
      status: 'error',
      code: 'SANDBOX_UNAVAILABLE',
      content: 'exec_command is unavailable: no verified command sandbox on this host. Nothing was run.',
    },

    prepare(args) {
      const parsed = execInput.safeParse(args);
      if (!parsed.success) {
        const cmdTooLong = parsed.error.issues.some(issue => issue.path[0] === 'cmd' && issue.code === 'too_big');
        if (cmdTooLong) {
          return refuse(
            'INVALID_INPUT',
            `Invalid arguments for exec_command: cmd exceeds the ${MAX_COMMAND_CHARS}-character limit. Shorten the command, split it into steps, or run a script file instead.`,
          );
        }
        const unknownKeys = parsed.error.issues.flatMap(issue =>
          issue.code === 'unrecognized_keys' ? issue.keys.slice(0, 5) : [],
        );
        const detail = unknownKeys.length ? ` Unsupported parameter(s): ${unknownKeys.join(', ')}.` : '';
        return refuse(
          'INVALID_INPUT',
          `Invalid arguments for exec_command.${detail} Supported: cmd (required, max ${MAX_COMMAND_CHARS} chars), workdir, tty, shell, login, yield_time_ms, max_output_tokens, timeout_ms, dangerouslyDisableSandbox, justification.`,
        );
      }
      const input = parsed.data;
      const runtime = options.commands!;
      const config = sandboxConfig(options);

      // Khi sandbox đang tắt thì không có gì để vượt ra. Yêu cầu vượt sandbox tường minh vẫn
      // cần phê duyệt mà không thay đổi trạng thái sandbox hiệu lực của lệnh.
      const escalated = input.dangerouslyDisableSandbox === true && config.enabled;
      if (input.dangerouslyDisableSandbox && !input.justification)
        return refuse(
          'INVALID_INPUT',
          'dangerouslyDisableSandbox needs a justification for the user. Nothing was run.',
        );

      const mode = effectiveSandboxMode(options, runtime);
      if (!mode)
        return refuse('SANDBOX_UNAVAILABLE', 'This runtime cannot enforce the configured sandbox. Nothing was run.');
      // Lối thoát chỉ chạy ngoài sandbox đúng một lần; orchestrator hỏi người dùng trước khi chạy.
      const unsandboxed = escalated || mode === 'danger-full-access';
      const sandbox: CommandSandbox = {
        mode: escalated ? 'danger-full-access' : mode,
        network: unsandboxed,
        ...(unsandboxed ? {unsandboxed: true} : {}),
        ...(!unsandboxed && mode === 'workspace-write' && config.additionalDirectories.length
          ? {writableRoots: [...config.additionalDirectories]}
          : {}),
        ...(!unsandboxed && config.denyRead?.length ? {denyRead: [...config.denyRead]} : {}),
        ...(!unsandboxed && config.denyWrite?.length ? {denyWrite: [...config.denyWrite]} : {}),
      };

      const shell = shellOf(input.shell);
      const capabilityError = checkCapabilities(runtime, input, shell, sandbox);
      if (capabilityError) return capabilityError;

      const file = resolveWorkspacePath(options, input.workdir ?? '.');
      if (file.kind !== 'directory')
        return {
          status: 'error',
          code: 'NOT_A_DIRECTORY',
          content: `${file.relative} is not a directory.`,
          target: file.relative,
        };

      const outsideCwd = outsideWorkingDirectories(options, file.absolute);
      const sessions = !!runtime.writeStdin;
      const label = options.redact(`${file.relative === '.' ? '' : file.relative + ': '}${input.cmd}`).slice(0, 1024);
      const request = buildRequest(input, file.absolute, sandbox, shell!, sessions);
      if (options.outputArchive) request.captureOutput = true;
      request.taskSessionId = options.sessionId?.();
      // Các gốc ghi được của Seatbelt không áp cho lệnh ngoài sandbox hoặc chỉ đọc. Danh sách gốc
      // cwd gồm đúng cwd bên ngoài của lần gọi này và do runtime kiểm tra.
      request.cwdRoots = [...config.additionalDirectories, ...(outsideCwd ? [file.absolute] : [])];
      // Lệnh bị sandbox từ chối chỉ được thử lại ngoài sandbox khi cấu hình cho phép và vẫn hỏi được người dùng.
      const canEscalate = config.enabled && !escalated && config.allowUnsandboxed;
      // Phạm vi phê duyệt ràng buộc mọi thứ ảnh hưởng đến thẩm quyền hoặc vòng đời, không chỉ chuỗi lệnh.
      const executionKey = JSON.stringify({
        timeoutMs: request.timeoutMs,
        session: sessions,
        sandbox,
        tty: request.tty,
        shell,
        login: request.login,
      });

      const prepared: Extract<PreparedTool, {kind: 'command'}> = {
        kind: 'command',
        file,
        command: input.cmd,
        workdir: input.workdir ?? '.',
        outsideCwd,
        label,
        runtime,
        runtimeId: runtime.id,
        executionKey,
        shell: shell!,
        login: input.login,
        escapeRequested: input.dangerouslyDisableSandbox,
        sandbox,
        ...(escalated ? {escalation: true} : {}),
        ...(input.justification ? {justification: input.justification} : {}),
        execute: async (signal, onOutput) => {
          // Proxy lọc tên miền là đường mạng duy nhất của lệnh trong sandbox (ADR 0061). Lúc này
          // orchestrator có thể đã chuyển lệnh sang ngoài sandbox (lệnh thuộc danh sách loại trừ).
          if (!sandbox.unsandboxed && config.network && options.proxy) {
            try {
              sandbox.proxyUrl = await options.proxy.ensure();
              if (process.platform === 'linux' && options.proxy.ensureUnix) {
                sandbox.proxySocketPath = await options.proxy.ensureUnix();
              }
            } catch {
              return refuse('SANDBOX_FAILED', 'The sandbox network proxy could not start. Nothing was run.');
            }
          }
          const launch = {...request, onOutput};
          return runCommand(
            runtime,
            prepared.safeCommands ? guardKnownSafeRequest(launch) : launch,
            label,
            signal,
            canEscalate,
          );
        },
      };
      return prepared;
    },
  };
}

/** Yêu cầu mà runtime không thể thực thi đúng bị từ chối, không bao giờ âm thầm hạ cấp. */
function checkCapabilities(
  runtime: CommandRuntime,
  input: ExecInput,
  shell: 'bash' | 'sh' | undefined,
  sandbox: CommandSandbox,
): ToolOutput | undefined {
  const capabilities = runtime.capabilities?.() ?? LEGACY_CAPABILITIES;
  if (!shell || !capabilities.shells.includes(shell)) {
    return refuse(
      'UNSUPPORTED',
      `Shell ${JSON.stringify(input.shell)} is not available in this sandbox (available: ${capabilities.shells.join(', ')}). Nothing was run.`,
    );
  }
  if (input.tty && !capabilities.tty)
    return refuse('UNSUPPORTED', 'This runtime cannot allocate a PTY; omit tty. Nothing was run.');
  if (sandbox.unsandboxed && !capabilities.unsandboxed)
    return refuse('UNSUPPORTED', 'This runtime cannot run a command without its sandbox. Nothing was run.');
  if (input.tty && !runtime.writeStdin)
    return refuse('UNSUPPORTED', 'This runtime does not support sessions. Nothing was run.');
  return undefined;
}

function buildRequest(
  input: ExecInput,
  cwd: string,
  sandbox: CommandSandbox,
  shell: 'bash' | 'sh',
  sessions: boolean,
): CommandRequest {
  return {
    command: input.cmd,
    cwd,
    sandbox,
    tty: input.tty === true,
    shell,
    login: input.login === true,
    timeoutMs: input.timeout_ms ?? (sessions ? EXEC_LIMITS.defaultLeaseMs : EXEC_LIMITS.defaultTimeoutMs),
    // Codex: mọi lệnh chạy đều yield sau yield_time_ms; lệnh vẫn đang chạy khi đó trở thành session chứ không phải timeout.
    yieldTimeMs: sessions ? clampYield(input.yield_time_ms, EXEC_LIMITS.defaultYieldMs) : undefined,
    maxOutputBytes: (input.max_output_tokens ?? EXEC_LIMITS.defaultOutputTokens) * EXEC_LIMITS.bytesPerToken,
  };
}
