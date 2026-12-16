import {FutrynError, type CommandOutcome, type CommandRequest, type CommandRuntime} from '@cosmew/contracts';
import type {ToolOutput} from '../context/types';
import {formatOutcome} from '../exec/command';

/**
 * Kết quả hướng tới model của một lần khởi chạy lệnh hoặc gửi input tới session đang sở hữu. Chỉ báo cáo
 * những gì thực sự quan sát được: kết quả chưa xác nhận không bao giờ được báo là thành công.
 */
export function commandOutcomeResult(
  outcome: CommandOutcome,
  timeoutMs: number,
  target: string,
  canEscalate = false,
): ToolOutput {
  const durationMs = outcome.durationMs;
  if (outcome.kind === 'unconfirmed') {
    return {
      status: 'error',
      code: 'EXECUTION_UNKNOWN',
      content: 'Command completion or namespace teardown could not be confirmed. Do not replay this command.',
      target,
      durationMs,
    };
  }
  if (outcome.sandboxFailed || outcome.kind === 'spawn-failed') {
    return {
      status: 'error',
      code: 'SANDBOX_FAILED',
      content: 'The sandbox could not start the command; no unsandboxed fallback was attempted.',
      target,
      durationMs,
    };
  }

  const {content, truncated} = formatOutcome(outcome, timeoutMs, canEscalate);
  const incomplete = outcome.kind === 'running' || outcome.lifecycle?.output === 'cut-off';
  const common = {
    content,
    target,
    truncated: truncated || undefined,
    durationMs,
    commandObservation: {
      output: outcome.capturedOutput
        ? outcome.capturedOutput.stdout + '\n' + outcome.capturedOutput.stderr
        : outcome.output,
      truncated: (outcome.capturedOutput?.omittedBytes ?? outcome.omittedBytes) > 0 || incomplete,
      stdout: outcome.stdout ?? outcome.capturedOutput?.stdout,
      stderr: outcome.stderr ?? outcome.capturedOutput?.stderr,
      orphanWarning: outcome.orphanWarning,
    },
    ...(outcome.capturedOutput ? {commandCapture: {...outcome.capturedOutput, incomplete}} : {}),
  };
  switch (outcome.kind) {
    case 'running':
      return {status: 'ok', sessionId: outcome.sessionId, ...common};
    case 'cancelled':
      return {status: 'error', code: 'CANCELLED', ...common};
    case 'timeout':
      return {status: 'error', code: 'TIMEOUT', ...common};
  }
  // Codex SandboxErr::Denied: báo là bị từ chối; model có thể xin thử lại với nâng quyền, hệ thống không tự thử lại.
  if (outcome.sandboxDenied) return {status: 'error', code: 'SANDBOX_DENIED', exitCode: outcome.exitCode, ...common};
  return {status: 'ok', exitCode: outcome.exitCode, ...common};
}

export async function runCommand(
  runtime: CommandRuntime,
  request: CommandRequest,
  target: string,
  signal?: AbortSignal,
  canEscalate = false,
): Promise<ToolOutput> {
  try {
    return commandOutcomeResult(await runtime.run(request, signal), request.timeoutMs, target, canEscalate);
  } catch (error) {
    // Từ chối khởi chạy là kết quả trung thực chứ không phải lỗi tool chung; cả hai trường hợp đều không chạy lệnh.
    if (error instanceof FutrynError && error.code === 'BUDGET') {
      return {
        status: 'error',
        code: 'BUDGET',
        content: 'Too many running sessions or protected paths. Collect or stop a session first. Nothing was run.',
        target,
      };
    }
    if (error instanceof FutrynError && error.code === 'POLICY') {
      return {
        status: 'error',
        code: 'SANDBOX_FAILED',
        content:
          'The sandbox refused to launch: the workspace changed while protections were applied, or a path cannot be protected. Nothing was run.',
        target,
      };
    }
    throw error;
  }
}
