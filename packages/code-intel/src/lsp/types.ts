import {FutrynError, type ServiceProcess} from '@cosmew/contracts';
import type {ResolvedPath, WorkspaceRoot} from '@cosmew/workspace';

export interface LspDiagnostic {
  range: {start: {line: number; character: number}; end: {line: number; character: number}};
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** Diagnostics publish wait (OpenCode v1 debounce 150 ms) and cap (plan: at most 3 s). */
export const DIAGNOSTIC_DEBOUNCE_MS = 150;
export const DIAGNOSTIC_WAIT_MS = 3_000;

/**
 * Language servers Cosmew can use (ADR 0043, ADR 0124): built-in presets plus optional user-declared
 * servers from `~/.cosmew/config.toml` `[lsp.<id>]`. Nothing is downloaded or installed: a server is
 * the project's own `node_modules/.bin` entry (JS/TS/Python) or an absolute program on PATH outside
 * the workspace, and it always runs inside the command sandbox (read-only, no network).
 */
export interface ServerSpec {
  id: string;
  extensions: string[];
  /** Files that mark a project root, nearest first. */
  roots: string[];
  /** LSP languageId per extension. */
  languageId(extension: string): string;
  /** Candidate command lines, in preference order; `bin:` = project node_modules/.bin, `path:` = PATH. */
  commands(rootAbsolute: string, workspaceRoot: string, workingRoot?: string): string[][];
  /** How to install it, shown when nothing is found. */
  install: string;
}

/** User-level custom LSP server entry declared under `[lsp.<id>]` in `~/.cosmew/config.toml` (ADR 0124). */
export interface CustomLspServerConfig {
  id: string;
  extensions: string[];
  roots: string[];
  command: string;
  args: string[];
  languageId?: string;
}

/** Starts a server process inside the command sandbox; throws when no sandbox is available. */
export type LspLauncher = (argv: string[], cwd: string) => ServiceProcess;

/** Restart budget per server (plan W4), sync size cap, retry cooldown and idle shutdown (10 minutes). */
export const LSP_LIMITS = {
  maxRestarts: 3,
  restartBaseMs: 250,
  idleMs: 10 * 60_000,
  maxErrorsPerFile: 20,
  maxSyncFileBytes: 8 * 1024 * 1024,
  failedCooldownMs: 30_000,
} as const;

export type LspStatus =
  | {ok: true; spec: ServerSpec; root: string}
  | {ok: false; reason: 'no-server-for-language' | 'not-installed' | 'unavailable' | 'crashed'; message: string};

export interface LspManagerOptions {
  workspace: WorkspaceRoot;
  /** Undefined when the host has no command sandbox: LSP is then unavailable. */
  launch?: LspLauncher;
  available?: () => boolean;
  servers?: readonly ServerSpec[];
  idleMs?: number;
  /** Base restart/startup-retry backoff; defaults to `LSP_LIMITS.restartBaseMs`. */
  restartBaseMs?: number;
  /** Cooldown before retrying after exhausting the restart/startup budget; defaults to `LSP_LIMITS.failedCooldownMs`. */
  failedCooldownMs?: number;
  /** Request deadline; defaults to 10 s. */
  requestTimeoutMs?: number;
  /** Re-evaluate read policy before background sync; absent disables background reads. */
  canRead?(file: ResolvedPath): boolean;
}

/** The human/model-readable message for an LSP failure. */
export function lspFailureMessage(error: unknown): string | undefined {
  return (error as {lspMessage?: string} | undefined)?.lspMessage;
}

export function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new FutrynError('CANCELLED'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new FutrynError('CANCELLED'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function diffNewErrors(
  after: readonly LspDiagnostic[],
  before: readonly LspDiagnostic[] | undefined,
): {errors: LspDiagnostic[]; more: number} {
  const key = (d: LspDiagnostic) => JSON.stringify([d.message, d.source ?? '', d.code ?? '']);
  const old = new Map<string, number>();
  for (const d of before ?? []) old.set(key(d), (old.get(key(d)) ?? 0) + 1);
  const fresh: LspDiagnostic[] = [];
  for (const d of after.filter(d => (d.severity ?? 1) === 1)) {
    const count = old.get(key(d)) ?? 0;
    if (count > 0) old.set(key(d), count - 1);
    else fresh.push(d);
  }
  return {
    errors: fresh.slice(0, LSP_LIMITS.maxErrorsPerFile),
    more: Math.max(0, fresh.length - LSP_LIMITS.maxErrorsPerFile),
  };
}
