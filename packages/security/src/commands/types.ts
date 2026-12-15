/**
 * Command classification for the approval policy (ADR 0040), ported from Codex at
 * openai/codex 090be4df0724cdef5758e6a0934ba557af8b6bbe (read 2026-11-17):
 * - `core/src/exec_policy.rs` `commands_for_exec_policy`: a script that parses as plain commands
 *   (`try_parse_word_only_commands_sequence`) is judged per sub-command; anything else is one
 *   opaque command;
 * - `shell-command/src/command_safety/is_dangerous_command.rs`: `rm` with force, through `sudo`,
 *   `env`, a `trap` action and the literal commands of a `bash|zsh|sh -c|-lc` script.
 *
 * The dangerous check is a best-effort display hint, as in Codex, NOT a security boundary: the
 * boundary is the sandbox (writes only in the working directory, `.git` read-only, Cosmew state and
 * credential directories denied, network only through the domain-filtering proxy).
 */

/** Codex `MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH`. */
export const MAX_DANGEROUS_COMMAND_WRAPPER_DEPTH = 8;

/** Tree-sitter parsers supplied by `@cosmew/tools` (Codex `bash.rs`); null = cannot parse. */
export interface ShellParsers {
  /** `try_parse_word_only_commands_sequence`: allowlist; null when anything else appears. */
  plain(script: string): string[][] | null;
  /** `parse_shell_lc_literal_commands` on a script: literal words of every command node. */
  literal(script: string): string[][] | null;
}

export type DangerousCommandMatch = 'forced-rm' | 'other';

export interface CommandClassification {
  /**
   * The parsed sub-commands (Codex `commands_for_exec_policy`), or null when the script is
   * unparsed: then it is one opaque command that no allow rule can match.
   */
  commands: string[][] | null;
  dangerous: DangerousCommandMatch | null;
  /** The parser could not load: nothing was checked (fail closed). */
  parserUnavailable?: boolean;
}

export const commandBasename = (word: string): string => word.split('/').filter(Boolean).at(-1) ?? '';
