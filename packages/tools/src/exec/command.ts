import {z} from 'zod';
import {MAX_COMMAND_CHARS} from '@cosmew/security';
import {plainTerminalText} from './output';
import type {CommandOutcome} from '@cosmew/contracts';

/**
 * Bounds for one exec_command call. Yield bounds default to synchronous-first waits (60 s default,
 * 120 s max, matching OpenCode's `bash` default timeout) with a 4 000-token default output budget
 * (up to 14 000 tokens via `max_output_tokens`; overflow is archived in `tool_output`). `timeout_ms`
 * is Cosmew's hard lease: Codex keeps terminals until exit or eviction, Cosmew's PID1 deadline
 * bounds an orphan after an owner crash. Output tokens are approximated as 4 bytes each.
 */
export const EXEC_LIMITS = {
  defaultYieldMs: 60_000,
  minYieldMs: 250,
  maxYieldMs: 120_000,
  stdinDefaultYieldMs: 250,
  pollDefaultYieldMs: 5_000,
  /** Lease for commands that may become sessions; one-shot runtimes keep the old 10 s default. */
  defaultLeaseMs: 300_000,
  defaultTimeoutMs: 10_000,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 1_800_000,
  defaultOutputTokens: 4_000,
  minOutputTokens: 100,
  maxOutputTokens: 14_000,
  bytesPerToken: 4,
} as const;

export const clampYield = (ms: number | undefined, fallback: number) =>
  Math.min(EXEC_LIMITS.maxYieldMs, Math.max(EXEC_LIMITS.minYieldMs, ms ?? fallback));

const SHELLS: Record<string, 'bash' | 'sh'> = {
  bash: 'bash',
  '/bin/bash': 'bash',
  '/usr/bin/bash': 'bash',
  sh: 'sh',
  '/bin/sh': 'sh',
  '/usr/bin/sh': 'sh',
};

/** Strict: unknown arguments never silently change the execution mode. */
export const execInput = z.strictObject({
  cmd: z.string().min(1).max(MAX_COMMAND_CHARS),
  workdir: z.string().min(1).max(1024).optional(),
  shell: z.string().min(1).max(64).optional(),
  login: z.boolean().optional(),
  tty: z.boolean().optional(),
  yield_time_ms: z.number().int().min(0).max(300_000).optional(),
  max_output_tokens: z.number().int().min(EXEC_LIMITS.minOutputTokens).max(EXEC_LIMITS.maxOutputTokens).optional(),
  timeout_ms: z.number().int().min(EXEC_LIMITS.minTimeoutMs).max(EXEC_LIMITS.maxTimeoutMs).optional(),
  dangerouslyDisableSandbox: z.boolean().optional(),
  justification: z.string().min(1).max(500).optional(),
});
export type ExecInput = z.infer<typeof execInput>;
export const shellOf = (value: string | undefined) => (value === undefined ? ('bash' as const) : SHELLS[value]);

export const execDescriptor = {
  name: 'exec_command',
  description:
    'Run shell command (PTY if tty:true, else pipes); returns output or session ID for write_stdin. Sandbox disabled by default; normal shell permissions apply (autoAllowBashIfSandboxed defaults to false). Enabled sandbox restricts writes, protects credentials/.git, filters HTTP(S). Never bypass denied paths/domains.',
  inputSchema: {
    type: 'object',
    properties: {
      cmd: {type: 'string'},
      workdir: {type: 'string', description: 'Cwd (default ".").'},
      tty: {type: 'boolean', description: 'PTY (else pipes).'},
      shell: {type: 'string', description: 'bash (default) or sh.'},
      login: {type: 'boolean', description: 'Login shell.'},
      yield_time_ms: {
        type: 'integer',
        description: `Wait ms (default ${EXEC_LIMITS.defaultYieldMs}, ${EXEC_LIMITS.minYieldMs}-${EXEC_LIMITS.maxYieldMs}). Omit for normal cmds; set 2000-5000 only for servers/interactive.`,
      },
      max_output_tokens: {
        type: 'integer',
        minimum: EXEC_LIMITS.minOutputTokens,
        maximum: EXEC_LIMITS.maxOutputTokens,
        description: `Default ${EXEC_LIMITS.defaultOutputTokens}; middle omitted.`,
      },
      timeout_ms: {
        type: 'integer',
        minimum: EXEC_LIMITS.minTimeoutMs,
        maximum: EXEC_LIMITS.maxTimeoutMs,
        description: `Hard lease ms (default ${EXEC_LIMITS.defaultLeaseMs}).`,
      },
      dangerouslyDisableSandbox: {
        type: 'boolean',
        description:
          'When the sandbox is enabled, request one unsandboxed run (needs justification; always prompts; refused if allowUnsandboxedCommands is false).',
      },
      justification: {type: 'string', description: 'Reason if disabling sandbox.'},
    },
    required: ['cmd'],
    additionalProperties: false,
  },
  capability: 'process.execute' as const,
};

/** Model-facing text: a small header with the facts, then the cleaned output. */
export function formatOutcome(
  outcome: CommandOutcome,
  timeoutMs: number,
  canEscalate = false,
): {content: string; truncated: boolean} {
  const output = plainTerminalText(outcome.output);
  const truncated = outcome.omittedBytes > 0 || outcome.lifecycle?.output === 'cut-off';
  const head = [
    outcome.kind === 'running'
      ? `Running session: ${outcome.sessionId}. Poll or send input with write_stdin; the original hard deadline still applies.`
      : outcome.kind === 'timeout'
        ? timeoutMs > 0
          ? `Timed out after ${timeoutMs} ms; termination requested.`
          : 'The original session hard deadline expired; termination requested.'
        : outcome.kind === 'cancelled'
          ? outcome.lifecycle?.leader === 'not-started'
            ? 'Cancelled before launch.'
            : outcome.lifecycle?.stopRequested
              ? 'Cancelled; termination requested.'
              : 'Cancelled; termination status unconfirmed.'
          : outcome.exitCode === null
            ? outcome.signal
              ? `Process exited after signal ${outcome.signal}.`
              : 'Process completion is unconfirmed.'
            : `Exit code: ${outcome.exitCode}`,
    ...(outcome.sandboxDenied
      ? [
          canEscalate
            ? 'The sandbox likely denied this operation (a path outside the working directory, a protected or credential path, or a network domain the user has not allowed). Nothing was retried. If it needs access the sandbox never gives, you may retry the same command with dangerouslyDisableSandbox true and a justification: the user is asked first and, if approved, it runs once WITHOUT the sandbox. Do not repeat it unchanged.'
            : 'The sandbox likely denied this operation (a path outside the working directory, a protected or credential path, or a network domain). Nothing was retried; do not repeat it unchanged.',
        ]
      : []),
    `Wall time: ${(outcome.durationMs / 1000).toFixed(2)} s`,
    `Leader exit: ${outcome.lifecycle?.leader ?? 'unconfirmed'}.`,
    `Descendant termination: ${outcome.lifecycle?.descendants ?? 'unconfirmed'}.`,
    `Output capture: ${outcome.lifecycle?.output ?? 'unconfirmed'}.`,
    outcome.omittedBytes > 0
      ? `Output (${outcome.omittedBytes} bytes omitted from the middle):`
      : truncated && outcome.kind !== 'running'
        ? 'Output (capture ended before EOF):'
        : 'Output:',
  ];
  return {
    content: `${head.join('\n')}\n${output || '(no output)'}`,
    truncated: truncated && outcome.kind !== 'running',
  };
}
