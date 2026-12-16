import {realpathSync, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';
import type {WorkspaceDiffBase} from '@cosmew/contracts';
import {SLASH_COMMANDS, type FutrynClient} from '@cosmew/sdk';
import type {Application} from '../bootstrap/startup';
import {invalidParams, RpcError} from './transport/errors';
import type {AcpConnection} from './transport/rpc';
import type {TurnUpdates} from './updates';

export const MODES = [
  {id: 'default', name: 'Default', description: 'Ask before file edits and commands when required by policy'},
  {id: 'acceptEdits', name: 'Accept edits', description: 'Allow ordinary edits in trusted working directories'},
  {id: 'plan', name: 'Plan', description: 'Read-only mode for investigation and planning'},
] as const;

export const METHODS = new Set([
  'authenticate',
  'session/new',
  'session/load',
  'session/list',
  'session/prompt',
  'session/set_mode',
  'session/set_model',
  'session/set_config_option',
  'session/cancel',
]);

export const ACP_COMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = {
  '/help': 'Show commands available in this editor session',
  '/status': 'Show workspace, model, permission mode, sandbox, and session status',
  '/model': 'Show the active model and provider for this session (read-only)',
  '/diff': 'Show current workspace diff (optional: uncommitted, session, branch)',
  '/usage': 'Show session token usage and estimated cost (read-only)',
  '/context': 'Show context window usage and auto-compaction threshold (read-only)',
};

export const ACP_COMMAND_ORDER = ['/help', '/status', '/model', '/diff', '/usage', '/context', '/compact'] as const;
export const ACP_COMMAND_SET = new Set<string>(ACP_COMMAND_ORDER);
export const DIFF_BASES = new Set<WorkspaceDiffBase>(['uncommitted', 'session', 'branch']);

export const AVAILABLE_COMMANDS = ACP_COMMAND_ORDER.flatMap(name => {
  const command = SLASH_COMMANDS.find(entry => entry.command === name);
  if (!command) return [];
  return [
    {
      name: command.command.slice(1),
      description: ACP_COMMAND_DESCRIPTIONS[command.command] ?? command.description,
      ...(command.command === '/compact'
        ? {input: {hint: 'What to preserve'}}
        : command.command === '/diff'
          ? {input: {hint: 'uncommitted | session | branch'}}
          : {}),
    },
  ];
});

export const MAX_ACP_DIFF_CHARS = 32 * 1024;
export const MAX_LIST_SESSIONS = 100;
export const DEFAULT_PERMISSION_TIMEOUT_MS = 120_000;
export const DEFAULT_INTERACTION_TIMEOUT_MS = 300_000;
export const MAX_TIMEOUT_MS = 2_147_483_647;
export const MAX_ACP_SESSIONS = 64;

export type AcpServerOptions = {
  maxSessions?: number;
};

export type AcpTurn = {
  controller: AbortController;
  updates: TurnUpdates;
  approvals: Set<Promise<void>>;
};

export type AcpSession = {
  id: string;
  client: FutrynClient;
  consent?: Promise<void>;
  consentController?: AbortController;
  permissions: AbortController;
  stopObserving?: () => void;
  stopPlanObserving?: () => void;
  turn?: AcpTurn;
};

export type AcpClientCapabilities = {
  notices: boolean;
  questions: boolean;
  planApproval: boolean;
};

export type AcpAfterReply = (callback: () => void, onReplyFailed?: () => void) => void;

export interface AcpRuntime {
  readonly app: Application;
  readonly rpc: AcpConnection;
  readonly maxSessions: number;
  readonly sessions: Map<string, AcpSession>;
  readonly loading: Set<string>;
  readonly permissionTasks: Set<Promise<void>>;
  readonly capabilities: AcpClientCapabilities;
  readonly send: (sessionId: string, update: object) => void;
  readonly notice: (sessionId: string, title: string, description: string) => void;
  readonly touchSession: (session: AcpSession) => void;
  readonly disposeSession: (session: AcpSession) => void;
  readonly evictIdleSessions: (limit: number, excludeId?: string) => void;
}

export const unknownSession = () => new RpcError(-32002, 'Unknown ACP session');

export function workspacePath(cwd: unknown): string {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.length > 4096) throw invalidParams('cwd must be absolute');
  try {
    const path = realpathSync.native(cwd);
    if (path.length <= 4096 && statSync(path).isDirectory()) return path;
  } catch {
    // Báo thông điệp chẩn đoán cố định mà không lặp lại đường dẫn được truyền vào.
  }
  throw invalidParams('cwd must be an existing directory');
}

export async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    return undefined;
  }
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>(resolve => {
        onAbort = () => {
          void promise.catch(() => {});
          resolve(undefined);
        };
        signal.addEventListener('abort', onAbort, {once: true});
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}
