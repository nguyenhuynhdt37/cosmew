import {AsyncLocalStorage} from 'node:async_hooks';
import {realpathSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {
  Message,
  PermissionMode,
  PermissionResolutionScope,
  PermissionRuleSet,
  Selection,
  UserInputOutcome,
  UserQuestion,
} from '@cosmew/contracts';
import type {McpRoot} from '@cosmew/mcp';
import {SENSITIVE_HOME_PATHS, evaluateRead, terminalText, type Redactor} from '@cosmew/security';
import type {FilePermissionSettings} from '../permissions/main';

export interface McpClientLike {
  isSending(): boolean;
  userInputReady(): boolean;
  toolsEnabled(): boolean;
  mode(): 'chat' | 'plan' | 'review';
  permissionMode(): PermissionMode;
  permissionRules(): PermissionRuleSet;
  activeSession(): {id: string; selection: Selection; messages: Message[]} | null;
  status(): {selection: Selection | null; workspace: string};
  requestPermission(
    input: {
      capability: 'mcp.call';
      kind: 'other';
      action: string;
      target: string;
      reason: string;
      riskLevel?: 'low' | 'medium' | 'high';
      ruleTool?: 'Mcp';
      ruleTarget?: string | null;
      requiresApproval?: boolean;
      ignoreAllowRules?: boolean;
      scopeKey?: string;
      decisions?: ('once' | 'session' | 'always')[];
      alwaysRule?: string;
      review?: {target?: string; arguments?: string};
    },
    signal?: AbortSignal,
    onPromptUnavailable?: () => void,
  ): Promise<PermissionResolutionScope>;
  askUser(questions: UserQuestion[], signal?: AbortSignal): Promise<UserInputOutcome>;
  invalidateMcpPermissions(): void;
  notifyMcpStatusChanged(): void;
}

export interface WorkspaceRootEntry {
  workspace: string;
  stateDirectory: string;
  permissionSettings: FilePermissionSettings;
}

function isSameOrUnder(candidate: string, parent: string): boolean {
  const left = candidate.replace(/\\/g, '/').toLowerCase();
  const right = parent.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  return left === right || left.startsWith(right + '/');
}

function hasProtectedSegment(target: string): boolean {
  return target.split(/[\\/]+/).some(segment => {
    const lower = segment.toLowerCase();
    return lower === '.git' || lower === '.cosmew';
  });
}

function sensitiveHomePrefixes(): string[] {
  const homeCandidates = new Set<string>();
  for (const raw of [process.env.HOME, homedir()]) {
    if (!raw?.trim()) continue;
    const resolved = resolve(raw);
    homeCandidates.add(resolved);
    try {
      homeCandidates.add(realpathSync.native(resolved));
    } catch {
      /* home may not resolve in synthetic environments */
    }
  }
  const prefixes: string[] = [];
  for (const home of homeCandidates) {
    for (const rel of SENSITIVE_HOME_PATHS) {
      const joined = join(home, rel);
      prefixes.push(joined);
      try {
        prefixes.push(realpathSync.native(joined));
      } catch {
        /* optional sensitive path may not exist */
      }
    }
  }
  return prefixes;
}

export function createTrustedMcpRootsResolver(deps: {
  directory: string;
  workspaceRootEntries: ReadonlySet<WorkspaceRootEntry>;
  redactor: Redactor;
  notifyRootsChanged: () => Promise<void>;
}) {
  const resolvedStateRoot = (() => {
    try {
      return realpathSync.native(resolve(deps.directory));
    } catch {
      return resolve(deps.directory);
    }
  })();

  const trustedMcpRoots = (): readonly McpRoot[] => {
    const roots: McpRoot[] = [];
    const seen = new Set<string>();
    const sensitive = sensitiveHomePrefixes();
    for (const entry of deps.workspaceRootEntries) {
      let additional: string[] = [];
      try {
        additional = entry.permissionSettings.snapshot().additionalDirectories;
      } catch {
        continue;
      }
      for (const raw of [entry.workspace, ...additional]) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed || /[\x00-\x1f]/.test(trimmed) || hasProtectedSegment(trimmed)) continue;
        const resolved = resolve(trimmed);
        if (hasProtectedSegment(resolved)) continue;
        let canonical: string;
        try {
          canonical = realpathSync.native(resolved);
          if (!statSync(canonical).isDirectory()) continue;
        } catch {
          continue;
        }
        if (hasProtectedSegment(canonical)) continue;
        if (isSameOrUnder(canonical, resolvedStateRoot)) continue;
        if (evaluateRead('.', canonical, {stateDirectory: entry.stateDirectory}).effect === 'deny') continue;
        if (sensitive.some(prefix => isSameOrUnder(canonical, prefix))) continue;
        const uri = pathToFileURL(canonical).href;
        if (seen.has(uri)) continue;
        seen.add(uri);
        const name = terminalText(deps.redactor.text(basename(canonical) || canonical));
        roots.push({uri, ...(name ? {name} : {})});
        if (roots.length >= 64) return roots;
      }
    }
    return roots;
  };

  let lastMcpRootsKey = '';
  let syncingMcpRoots = false;
  const syncMcpRoots = () => {
    if (syncingMcpRoots) return;
    syncingMcpRoots = true;
    try {
      const nextKey = trustedMcpRoots()
        .map(root => root.uri)
        .join('\n');
      if (nextKey === lastMcpRootsKey) return;
      lastMcpRootsKey = nextKey;
      void deps.notifyRootsChanged();
    } finally {
      syncingMcpRoots = false;
    }
  };

  return {trustedMcpRoots, syncMcpRoots};
}

const activeMcpClientStorage = new AsyncLocalStorage<{client?: McpClientLike; workspace?: string}>();

/** Bind an active session client to the async execution context for multi-session MCP sampling/elicitation routing. */
export function runWithMcpClient<T>(client: McpClientLike, fn: () => T): T {
  return activeMcpClientStorage.run({client, workspace: client.status().workspace}, fn);
}

/** Bind a workspace scope for MCP sampling/elicitation fallback when multiple workspaces are open. */
export function runWithMcpWorkspace<T>(workspace: string, fn: () => T): T {
  return activeMcpClientStorage.run({workspace}, fn);
}

export function resolveActiveMcpClient(mcpClients: ReadonlySet<McpClientLike>): McpClientLike | undefined {
  const clients = [...mcpClients];
  if (clients.length === 0) return undefined;
  const scoped = activeMcpClientStorage.getStore();
  if (scoped?.client && mcpClients.has(scoped.client)) return scoped.client;
  if (clients.length === 1) return clients[0];

  const pool = scoped?.workspace ? clients.filter(c => c.status().workspace === scoped.workspace) : clients;
  if (pool.length === 0) return undefined;
  if (pool.length === 1) return pool[0];

  const sending = pool.filter(c => c.isSending());
  if (sending.length === 1) return sending[0];
  if (sending.length > 1) {
    const sendingReady = sending.filter(c => c.toolsEnabled());
    return sendingReady.length === 1 ? sendingReady[0] : undefined;
  }

  const withSession = pool.filter(c => c.activeSession() !== null);
  const candidates = withSession.length > 0 ? withSession : pool;
  if (candidates.length === 1) return candidates[0];

  const interactiveReady = candidates.filter(c => c.toolsEnabled() && c.userInputReady());
  if (interactiveReady.length === 1) return interactiveReady[0];
  if (interactiveReady.length > 1) return undefined;

  const toolsReady = candidates.filter(c => c.toolsEnabled());
  if (toolsReady.length === 1) return toolsReady[0];
  return undefined;
}
