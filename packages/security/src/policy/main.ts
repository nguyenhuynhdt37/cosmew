import {realpathSync} from 'node:fs';
import {basename, dirname, join, posix} from 'node:path';
import {SANDBOX_MODE_RANK, type PermissionDecision} from '@cosmew/contracts';
import {PROTECTED_STATE_READ_REASON, isSecretFile} from './secret-files';
import type {ExecPolicyContext, ExecSandbox, ReadPolicyContext, WritePolicyContext} from './types';

/** Maximum shell command length, below the shell parser's 64 KiB limit. */
export const MAX_COMMAND_CHARS = 32 * 1024;

function normalizePolicyPath(raw: string): string {
  const normalized = posix.normalize(raw.replace(/\\/g, '/'));
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
}

function resolveNearestRealpath(raw: string): string | null {
  try {
    return realpathSync.native(raw);
  } catch {
    /* path may not exist on disk yet; fall back to nearest existing ancestor */
  }
  const tail: string[] = [];
  let current = raw;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return null;
    tail.unshift(basename(current));
    current = parent;
    try {
      return join(realpathSync.native(current), ...tail);
    } catch {
      /* keep walking up */
    }
  }
}

function canonicalPolicyPaths(raw: string): string[] {
  const logical = normalizePolicyPath(raw).toLowerCase();
  const variants = [logical];
  const real = resolveNearestRealpath(raw);
  if (real) {
    const normalizedReal = normalizePolicyPath(real).toLowerCase();
    if (!variants.includes(normalizedReal)) variants.push(normalizedReal);
  }
  return variants;
}

function isWithinPolicyDirectory(target: string, directory: string): boolean {
  if (directory === '/') return target.startsWith('/');
  return target === directory || target.startsWith(directory + '/');
}

/** Decide one workspace-relative path (`/` separators) whose canonical absolute path is known. */
export function evaluateRead(
  relativePath: string,
  absolutePath: string,
  context: ReadPolicyContext = {},
): PermissionDecision {
  // Case-insensitive file systems (macOS/Windows default) open `.ENV` or `.Git/config` as the real
  // file, so every comparison ignores case; callers also pass on-disk casing via realpath.native.
  const segments = relativePath.toLowerCase().split('/');
  const absolute = normalizePolicyPath(absolutePath).toLowerCase();
  // deny
  if (context.stateDirectory) {
    const statePaths = canonicalPolicyPaths(context.stateDirectory);
    const absolutePaths = canonicalPolicyPaths(absolutePath);
    if (statePaths.some(state => absolutePaths.some(candidate => isWithinPolicyDirectory(candidate, state)))) {
      return {effect: 'deny', reason: PROTECTED_STATE_READ_REASON};
    }
  }
  if (segments.includes('.git') || absolute.split('/').includes('.git'))
    return {effect: 'deny', reason: 'git-internals'};
  // ask
  if (isSecretFile(relativePath)) {
    return {effect: 'ask', reason: 'secret-file'};
  }
  // allow
  return {effect: 'allow', reason: 'default-allow'};
}

/**
 * Base policy for one command (ADR 0022, 0061, 0162). The command dispatcher applies known-safe
 * authorization and the approval adapter applies rules and modes to requests that still ask.
 * The reason selects the kind through
 * `APPROVAL_KIND_FOR_REASON`.
 * - `sandboxed-command`: runs in the OS sandbox and auto-allow is on;
 * - `process-execute`: runs in the sandbox but auto-allow is off;
 * - `unsandboxed-session`: the sandbox is disabled in settings;
 * - `excluded-command`: matches `sandbox.excludedCommands`, runs outside the sandbox;
 * - `unsandboxed-escalation`: `dangerouslyDisableSandbox`, one command outside the sandbox;
 * - `unsandboxed-forbidden` (deny): the same request while `allowUnsandboxedCommands` is false.
 */
export function evaluateExec(
  command: string,
  workdirRelative: string,
  workdirAbsolute: string,
  context: ExecPolicyContext = {},
): PermissionDecision {
  if (!command.trim() || command.length > MAX_COMMAND_CHARS || /[\u0000]/.test(command))
    return {effect: 'deny', reason: 'invalid-command'};
  const location = evaluateRead(workdirRelative === '.' ? '.' : workdirRelative + '/', workdirAbsolute, context);
  if (location.effect === 'deny') return location;
  if (context.escalation) {
    if (context.unsandboxedAllowed === false) return {effect: 'deny', reason: 'unsandboxed-forbidden'};
    return {effect: 'ask', reason: 'unsandboxed-escalation'};
  }
  if (context.sandbox?.unsandboxed)
    return {effect: 'ask', reason: context.excluded ? 'excluded-command' : 'unsandboxed-session'};
  return {effect: 'ask', reason: context.autoAllow === false ? 'process-execute' : 'sandboxed-command'};
}

/**
 * Terminal input review (ADR 0034, 0061). Input never widens a session's authority: the process
 * keeps its launch sandbox. Polls and an interrupt are transport, not new commands. Non-empty
 * input is a `stdin-sandboxed` request when the terminal runs in the OS sandbox (like a sandboxed
 * command) and `stdin-unsandboxed` otherwise. The dispatcher checks launch authority for
 * unsandboxed programs. A session that can no longer satisfy a stricter
 * current policy is refused ("start a new terminal"), because approval cannot retrofit
 * restrictions onto a running process.
 */
export function evaluateStdin(input: {
  chars: string;
  interrupt: boolean;
  tty: boolean;
  launch: ExecSandbox;
  current: ExecSandbox;
  /** `sandbox.autoAllowBashIfSandboxed`; off makes input to a sandboxed terminal ask like any command. */
  autoAllow?: boolean;
}): PermissionDecision {
  if (input.chars.includes('\u0000')) return {effect: 'deny', reason: 'invalid-input'};
  if (!input.chars && !input.interrupt) return {effect: 'allow', reason: 'stdin-poll'};
  if (input.interrupt || input.chars === '\u0003') return {effect: 'allow', reason: 'stdin-interrupt'};
  if (SANDBOX_MODE_RANK[input.launch.mode] > SANDBOX_MODE_RANK[input.current.mode])
    return {effect: 'deny', reason: 'stdin-policy-tightened'};
  if (input.launch.unsandboxed) return {effect: 'ask', reason: 'stdin-unsandboxed'};
  return {effect: 'ask', reason: input.autoAllow === false ? 'stdin-process' : 'stdin-sandboxed'};
}

/**
 * Patch writes cannot modify Git internals or Cosmew durable state (hard deny). A secret-named file
 * (`SECRET_FILE_RULES`) inside a writable root is an `ask` with reason `secret-file-write` (ADR 0191);
 * outside the writable roots it stays denied.
 */
export function evaluateWrite(
  relativePath: string,
  absolutePath: string,
  context: WritePolicyContext = {},
): PermissionDecision {
  const read = evaluateRead(relativePath, absolutePath, context);
  const secretFile = read.effect === 'ask' && read.reason === 'secret-file';
  if (read.effect !== 'allow' && !secretFile) return {effect: 'deny', reason: read.reason};
  if (
    (relativePath + '/' + absolutePath.replace(/\\/g, '/'))
      .toLowerCase()
      .split('/')
      .some(
        p =>
          p === '.hannes' ||
          p === '.futryn' ||
          p === '.cosmew' ||
          p.startsWith('.hannes-patch-') ||
          p.startsWith('.futryn-patch-') ||
          p.startsWith('.cosmew-patch-') ||
          p.startsWith('.cosmew-img-'),
      )
  )
    return {effect: 'deny', reason: 'protected-path'};
  if (secretFile)
    return context.writable === false
      ? {effect: 'deny', reason: read.reason}
      : {effect: 'ask', reason: 'secret-file-write'};
  if (context.writable === false) return {effect: 'ask', reason: 'outside-writable-roots'};
  return {effect: 'ask', reason: 'workspace-patch'};
}
