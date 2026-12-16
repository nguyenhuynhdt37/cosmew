import {spawn} from 'node:child_process';
import {
  FutrynError,
  type CommandRuntime,
  type CommandSandbox,
  type ConfiguredHook,
  type HookInput,
} from '@cosmew/contracts';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG} from '../context/types';
import {clipBytes} from '../limits';
import {
  buildSandboxedHookEnv,
  compactSandboxPayloadJson,
  formatPosixEnvExports,
  sanitizeHookEnv,
  shellSingleQuote,
} from './env-and-payload';
import {
  HOOK_OUTPUT_DRAIN_MS,
  hookRunError,
  MAX_HOOK_OUTPUT_BYTES,
  type HookRuntimeContext,
  type RawHookRun,
  type StdinCapableCommandRuntime,
} from './types';

export function hasPipeStdinRuntime(runtime: CommandRuntime): runtime is StdinCapableCommandRuntime {
  return typeof (runtime as Partial<StdinCapableCommandRuntime>).runWithStdin === 'function';
}

export async function runSandboxed(
  ctx: HookRuntimeContext,
  hook: ConfiguredHook,
  input: HookInput,
  getPayloadJson: () => string,
  pluginDataDir: string | undefined,
  signal?: AbortSignal,
): Promise<RawHookRun> {
  const depthState = ctx.causalDepth.getStore();
  if (depthState && (depthState.mcpDepth > 0 || depthState.evalDepth > 0)) {
    return hookRunError('Skipped recursive command hook.');
  }
  const runtime = typeof ctx.options.commands === 'function' ? ctx.options.commands() : ctx.options.commands;
  if (!runtime) {
    return hookRunError('Skipped: sandbox is enabled but no sandbox runtime is available.');
  }
  const availability = runtime.availability();
  if (!availability.ok) {
    return hookRunError(`Skipped: sandbox unavailable (${availability.reason}).`);
  }
  const modes = runtime.capabilities?.().modes ?? ['read-only'];
  const sandboxCfg = ctx.options.getSandboxConfig?.() ?? DEFAULT_SANDBOX_CONFIG;
  const desired: CommandSandbox['mode'] = sandboxCfg.readOnly ? 'read-only' : 'workspace-write';
  const mode: CommandSandbox['mode'] | undefined = modes.includes(desired)
    ? desired
    : modes.includes('read-only')
      ? 'read-only'
      : undefined;
  if (!mode) {
    return hookRunError('Skipped: sandbox runtime cannot enforce a confined mode for hooks.');
  }
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  const appendBounded = (chunks: string[], currentBytes: number, text: string): number => {
    if (currentBytes >= MAX_HOOK_OUTPUT_BYTES || !text) return currentBytes;
    const remaining = MAX_HOOK_OUTPUT_BYTES - currentBytes;
    const candidate = text.length > remaining + 1 ? text.slice(0, remaining + 1) : text;
    const candidateBytes = Buffer.byteLength(candidate, 'utf8');
    if (candidateBytes <= remaining && candidate.length === text.length) {
      chunks.push(text);
      return currentBytes + candidateBytes;
    }
    const clipped = clipBytes(candidate, remaining).text;
    if (clipped) chunks.push(clipped);
    return MAX_HOOK_OUTPUT_BYTES;
  };
  const payloadJson = getPayloadJson();
  const timeoutMs = Math.min(1_800_000, Math.max(1000, Math.round(hook.timeoutMs)));
  const sandbox: CommandSandbox = {
    mode,
    network: false,
    writableRoots: sandboxCfg.additionalDirectories,
    denyRead: sandboxCfg.denyRead,
    denyWrite: sandboxCfg.denyWrite,
  };
  const onOutput = (chunk: {stream: 'stdout' | 'stderr'; text: string}) => {
    if (chunk.stream === 'stdout') {
      stdoutBytes = appendBounded(stdoutChunks, stdoutBytes, chunk.text);
    } else {
      stderrBytes = appendBounded(stderrChunks, stderrBytes, chunk.text);
    }
  };
  const envExports = formatPosixEnvExports(buildSandboxedHookEnv(ctx.options.workspace, input, hook, pluginDataDir));
  const runViaStdin = hasPipeStdinRuntime(runtime);
  const stdinCommand = envExports ? `export ${envExports}\n${hook.command}` : hook.command;
  if (runViaStdin && stdinCommand.length > MAX_COMMAND_CHARS) {
    return hookRunError('Hook command exceeds sandbox command length limit.');
  }
  const envPrefix = envExports ? `export ${envExports}; ` : '';
  const wrapCommand = (json: string) =>
    `${envPrefix}printf '%s' ${shellSingleQuote(json)} | sh -c ${shellSingleQuote(hook.command)}`;
  let fallbackCommand: string | undefined;
  if (!runViaStdin) {
    fallbackCommand = wrapCommand(payloadJson);
    if (fallbackCommand.length > MAX_COMMAND_CHARS) {
      const compacted = compactSandboxPayloadJson(payloadJson, wrapCommand);
      if (!compacted) {
        return hookRunError('Hook command exceeds sandbox command length limit.');
      }
      fallbackCommand = wrapCommand(compacted);
    }
  }
  try {
    const outcome = runViaStdin
      ? await runtime.runWithStdin(
          {
            command: stdinCommand,
            cwd: ctx.options.workspace,
            timeoutMs,
            maxOutputBytes: MAX_HOOK_OUTPUT_BYTES,
            shell: 'sh',
            sandbox,
            onOutput,
          },
          payloadJson,
          signal,
        )
      : await runtime.run(
          {
            command: fallbackCommand!,
            cwd: ctx.options.workspace,
            timeoutMs,
            maxOutputBytes: MAX_HOOK_OUTPUT_BYTES,
            shell: 'sh',
            sandbox,
            onOutput,
          },
          signal,
        );
    if (outcome.kind === 'cancelled') throw new FutrynError('CANCELLED');
    if (outcome.sandboxFailed) {
      return hookRunError('Skipped: sandbox failed to launch hook.');
    }
    let stdout = stdoutChunks.join('');
    const stderr = stderrChunks.join('');
    if (!stdout && !stderr && outcome.output) stdout = outcome.output;
    return {
      exitCode: outcome.exitCode,
      stdout: clipBytes(stdout, MAX_HOOK_OUTPUT_BYTES).text,
      stderr: clipBytes(stderr, MAX_HOOK_OUTPUT_BYTES).text,
      timedOut: outcome.kind === 'timeout',
    };
  } catch (error) {
    if (signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
      throw new FutrynError('CANCELLED');
    }
    return hookRunError('Hook execution failed inside sandbox.');
  }
}

export async function runDirect(
  ctx: HookRuntimeContext,
  hook: ConfiguredHook,
  input: HookInput,
  payloadJson: string,
  pluginDataDir: string | undefined,
  signal?: AbortSignal,
): Promise<RawHookRun> {
  const depthState = ctx.causalDepth.getStore();
  if (depthState && (depthState.mcpDepth > 0 || depthState.evalDepth > 0)) {
    return hookRunError('Skipped recursive command hook.');
  }
  const shell = ctx.options.shell ?? (process.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
  const argv =
    process.platform === 'win32' && !ctx.options.shell ? [shell, '/c', hook.command] : [shell, '-c', hook.command];
  const posix = process.platform !== 'win32';
  return await new Promise<RawHookRun>(resolveRun => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(argv[0]!, argv.slice(1), {
        cwd: ctx.options.workspace,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: sanitizeHookEnv(ctx.options.workspace, input, hook, pluginDataDir, ctx.options.env),
        detached: posix,
      });
    } catch {
      resolveRun(hookRunError('Failed to start hook shell process.'));
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutEnded = !proc.stdout;
    let stderrEnded = !proc.stderr;
    let exited = false;
    let exitCode: number | null = null;
    let timedOut = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
    let drainTimer: ReturnType<typeof setTimeout> | undefined;

    const collect = (chunks: Buffer[], totalRef: 'out' | 'err', chunk: Buffer) => {
      const current = totalRef === 'out' ? stdoutBytes : stderrBytes;
      if (current >= MAX_HOOK_OUTPUT_BYTES) return;
      const remaining = MAX_HOOK_OUTPUT_BYTES - current;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      if (totalRef === 'out') stdoutBytes += slice.byteLength;
      else stderrBytes += slice.byteLength;
    };

    const killProcessTree = (sig: NodeJS.Signals) => {
      if (posix && proc.pid) {
        try {
          process.kill(-proc.pid, sig);
          return;
        } catch {
          /* fallback sang pid trực tiếp */
        }
      }
      try {
        proc.kill(sig);
      } catch {
        /* đã thoát từ trước */
      }
    };

    const finish = (override?: RawHookRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceKillTimer);
      clearTimeout(drainTimer);
      signal?.removeEventListener('abort', onAbort);
      proc.stdout?.destroy();
      proc.stderr?.destroy();
      if (override) {
        resolveRun(override);
        return;
      }
      if (signal?.aborted) {
        resolveRun(hookRunError('__CANCELLED__'));
        return;
      }
      resolveRun({
        exitCode,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        timedOut,
      });
    };

    const maybeFinish = () => {
      if (exited && stdoutEnded && stderrEnded) finish();
    };

    const terminate = () => {
      killProcessTree('SIGTERM');
      if (!forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          killProcessTree('SIGKILL');
          finish();
        }, 250);
        forceKillTimer.unref?.();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, hook.timeoutMs);
    timer.unref?.();

    const onAbort = () => terminate();
    if (signal?.aborted) {
      onAbort();
    } else {
      signal?.addEventListener('abort', onAbort, {once: true});
    }

    proc.stdout?.on('data', (chunk: Buffer) => collect(stdoutChunks, 'out', chunk));
    proc.stderr?.on('data', (chunk: Buffer) => collect(stderrChunks, 'err', chunk));
    proc.stdout?.once('end', () => {
      stdoutEnded = true;
      maybeFinish();
    });
    proc.stderr?.once('end', () => {
      stderrEnded = true;
      maybeFinish();
    });
    proc.stdout?.once('error', () => {
      stdoutEnded = true;
      maybeFinish();
    });
    proc.stderr?.once('error', () => {
      stderrEnded = true;
      maybeFinish();
    });

    proc.once('error', () => {
      finish(hookRunError('Failed to start hook shell process.'));
    });

    proc.once('exit', code => {
      exited = true;
      exitCode = code;
      maybeFinish();
      if (!settled && !drainTimer) {
        // Giới hạn việc kế thừa pipe mồ côi sau khi tiến trình shell chính thoát.
        drainTimer = setTimeout(() => finish(), HOOK_OUTPUT_DRAIN_MS);
        drainTimer.unref?.();
      }
    });

    if (proc.stdin) {
      proc.stdin.on('error', () => {
        /* hook đã đóng stdin sớm */
      });
      try {
        proc.stdin.end(payloadJson);
      } catch {
        /* hook đã đóng stdin sớm */
      }
    }
  }).then(res => {
    if (res.errorSummary === '__CANCELLED__' || signal?.aborted) {
      throw new FutrynError('CANCELLED');
    }
    return res;
  });
}
