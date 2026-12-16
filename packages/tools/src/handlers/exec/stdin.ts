import {z} from 'zod';
import {isAbsolute} from 'node:path';
import {FutrynError, type CommandRuntime, type CommandSessionInfo} from '@cosmew/contracts';
import type {ResolvedPath} from '@cosmew/workspace';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import {outsideWorkingDirectories, resolveWorkspacePath} from '../../working-roots';
import {EXEC_LIMITS, clampYield} from '../../exec/command';
import {commandOutcomeResult} from '../../runtimes/process';
import type {ToolHandler} from '../types';

/**
 * Hàm `write_stdin` của Codex (handlers/unified_exec/write_stdin.rs, ghim tại 75fc67e8). Session ID
 * là UUID do runtime sở hữu, không bao giờ là PID, và không khôi phục sau khi khởi động lại. `signal` là phần mở rộng của Cosmew.
 */

/** Input dài hơn mức này không thể hiển thị đầy đủ trên hộp thoại duyệt nên sẽ bị từ chối. */
const MAX_REVIEWABLE_INPUT = 900;

const input = z.strictObject({
  session_id: z.string().uuid(),
  chars: z.string().max(8000).default(''),
  yield_time_ms: z.number().int().min(0).max(300_000).optional(),
  signal: z.enum(['SIGINT', 'SIGTERM']).optional(),
});

const descriptor = {
  name: 'write_stdin',
  capability: 'process.execute' as const,
  description:
    'Send chars/signal to exec_command session (empty polls). PTY \\u0003=Ctrl-C; SIGINT interrupts, SIGTERM ends. Launch sandbox/deadline persist; restart drops.',
  inputSchema: {
    type: 'object',
    properties: {
      session_id: {type: 'string'},
      chars: {
        type: 'string',
        maxLength: 8000,
      },
      yield_time_ms: {
        type: 'integer',
        description: `Wait ms (write ${EXEC_LIMITS.stdinDefaultYieldMs}, poll ${EXEC_LIMITS.pollDefaultYieldMs}). Omit or use >=10000 when polling empty chars; avoid 1s loops.`,
      },
      signal: {type: 'string', enum: ['SIGINT', 'SIGTERM']},
    },
    required: ['session_id'],
    additionalProperties: false,
  },
};

const refuse = (code: string, content: string): ToolOutput => ({status: 'error', code, content});

export function ownedStdinSession(options: ToolDispatcherOptions, runtime: CommandRuntime, id: string) {
  const session = runtime.session?.(id);
  if (!session || ('ownerSessionId' in session && session.ownerSessionId !== options.sessionId?.())) return undefined;
  return session;
}

function isSessionEnded(session: CommandSessionInfo, runtime: CommandRuntime, id: string): boolean {
  if ('ended' in session && typeof (session as {ended?: unknown}).ended === 'boolean') {
    return (session as {ended: boolean}).ended;
  }
  const task = runtime.backgroundTasks?.().find(item => item.id === id);
  return task !== undefined && task.status !== 'running';
}

const SESSION_ENDED_MESSAGE =
  'Session has already ended; cannot send input or signals. Poll with empty chars to collect any remaining output.';

/** Lớp truyền dẫn nhắm tới tiến trình đang chạy và dùng đường dẫn khởi chạy chuẩn hóa cho policy. */
function transportFile(options: ToolDispatcherOptions, cwd: string): ResolvedPath {
  if (!isAbsolute(cwd)) throw new Error('Expected a canonical session cwd');
  const relative = options.workspace.relativeOf(cwd);
  const inProject = relative !== '..' && !relative.startsWith('../') && !isAbsolute(relative);
  return {
    absolute: cwd,
    relative: inProject ? relative : cwd.replace(/\\/g, '/'),
    kind: 'directory',
    root: inProject ? options.workspace.root : cwd,
  };
}

export function stdinHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor,
    // Truyền dẫn session dùng sandbox lúc khởi chạy ban đầu, không phụ thuộc trạng thái khởi tạo sandbox mới.
    // Bước prepare và kiểm tra lại của dispatcher vẫn đòi hỏi runtime này sở hữu session đang sống.
    available: () => {
      const runtime = options.commands;
      return (
        !!runtime?.writeStdin &&
        !!runtime.session &&
        (runtime.capabilities?.().unsandboxed === true || runtime.availability().ok)
      );
    },
    unavailable: {status: 'error', code: 'UNSUPPORTED', content: 'No verified session runtime on this host.'},

    prepare(args) {
      const parsed = input.safeParse(args);
      if (!parsed.success)
        return refuse(
          'INVALID_INPUT',
          'Expected session_id, at most 8000 input characters, optional yield_time_ms and signal. The output budget is set at launch.',
        );
      const data = parsed.data;
      const runtime = options.commands!;

      const session = ownedStdinSession(options, runtime, data.session_id);
      if (!session) return refuse('SESSION_NOT_FOUND', 'No owned session with this ID; nothing was replayed.');
      if (data.signal && data.chars) return refuse('INVALID_INPUT', 'Send input or a signal, not both.');
      // Sự đồng ý chỉ bao phủ đúng dữ liệu được gửi: input mà hộp thoại duyệt không hiển thị hết sẽ bị từ chối.
      if (JSON.stringify(data.chars).length > MAX_REVIEWABLE_INPUT)
        return refuse(
          'INVALID_INPUT',
          'Input too long to review in one approval; send it in parts of at most about 850 characters. Nothing was sent.',
        );

      const isWrite = !!data.chars || !!data.signal;
      if (isWrite && isSessionEnded(session, runtime, data.session_id)) {
        return refuse('SESSION_ENDED', SESSION_ENDED_MESSAGE);
      }
      const yieldMs = clampYield(
        data.yield_time_ms,
        isWrite ? EXEC_LIMITS.stdinDefaultYieldMs : EXEC_LIMITS.pollDefaultYieldMs,
      );
      const file =
        data.chars && data.chars !== '\u0003'
          ? resolveWorkspacePath(options, session.cwd)
          : transportFile(options, session.cwd);
      const command = `stdin ${data.session_id}: ${data.signal ?? JSON.stringify(data.chars)}`;
      const launch = session.sandbox ?? {mode: 'read-only' as const, network: false};

      return {
        kind: 'command',
        toolName: 'write_stdin',
        file,
        workdir: session.cwd,
        outsideCwd: outsideWorkingDirectories(options, file.absolute),
        command,
        label: options.redact(command).slice(0, 1024),
        runtime,
        runtimeId: runtime.id,
        sessionId: data.session_id,
        // Phê duyệt cấp "session" chỉ bao phủ input cho duy nhất session này, không áp cho session hay lần chạy khác.
        grantCommand: `stdin ${data.session_id}`,
        observedCommand: session.command,
        executionKey: JSON.stringify({session: data.session_id, launch}),
        stdin: {chars: data.chars, interrupt: data.signal !== undefined, tty: session.tty === true, launch},
        execute: async (signal, onOutput) => {
          if (isWrite) {
            const live = ownedStdinSession(options, runtime, data.session_id);
            if (!live) return refuse('SESSION_NOT_FOUND', 'No owned session with this ID; nothing was replayed.');
            if (isSessionEnded(live, runtime, data.session_id)) return refuse('SESSION_ENDED', SESSION_ENDED_MESSAGE);
          }
          try {
            const outcome = await runtime.writeStdin!(
              data.session_id,
              data.chars,
              yieldMs,
              signal,
              data.signal,
              onOutput,
            );
            return commandOutcomeResult(outcome, 0, command);
          } catch (error) {
            if (error instanceof FutrynError && error.code === 'POLICY') {
              const live = ownedStdinSession(options, runtime, data.session_id);
              if (!live) return refuse('SESSION_NOT_FOUND', 'No owned session with this ID; nothing was replayed.');
              if (isWrite && isSessionEnded(live, runtime, data.session_id)) {
                return refuse('SESSION_ENDED', SESSION_ENDED_MESSAGE);
              }
            }
            throw error;
          }
        },
      };
    },
  };
}
