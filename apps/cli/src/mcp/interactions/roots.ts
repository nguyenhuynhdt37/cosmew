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
import type {FilePermissionSettings} from '../../permissions/main';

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
      /* thư mục home có thể không phân giải được trong môi trường giả lập */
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
        /* đường dẫn nhạy cảm tùy chọn có thể không tồn tại */
      }
    }
  }
  return prefixes;
}

function resolveTrustedRootCandidate(params: {
  raw: unknown;
  resolvedStateRoot: string;
  stateDirectory: string;
  sensitive: readonly string[];
  redactor: Redactor;
}): McpRoot | null {
  if (typeof params.raw !== 'string') return null;
  const trimmed = params.raw.trim();
  if (!trimmed || /[\x00-\x1f]/.test(trimmed) || hasProtectedSegment(trimmed)) return null;
  const resolved = resolve(trimmed);
  if (hasProtectedSegment(resolved)) return null;
  let canonical: string;
  try {
    canonical = realpathSync.native(resolved);
    if (!statSync(canonical).isDirectory()) return null;
  } catch {
    return null;
  }
  if (hasProtectedSegment(canonical)) return null;
  if (isSameOrUnder(canonical, params.resolvedStateRoot)) return null;
  if (evaluateRead('.', canonical, {stateDirectory: params.stateDirectory}).effect === 'deny') return null;
  if (params.sensitive.some(prefix => isSameOrUnder(canonical, prefix))) return null;
  const uri = pathToFileURL(canonical).href;
  const name = terminalText(params.redactor.text(basename(canonical) || canonical));
  return {uri, ...(name ? {name} : {})};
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
        const root = resolveTrustedRootCandidate({
          raw,
          resolvedStateRoot,
          stateDirectory: entry.stateDirectory,
          sensitive,
          redactor: deps.redactor,
        });
        if (!root || seen.has(root.uri)) continue;
        seen.add(root.uri);
        roots.push(root);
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

/** Gắn một session client đang hoạt động vào ngữ cảnh thực thi bất đồng bộ để định tuyến MCP sampling/elicitation đa phiên. */
export function runWithMcpClient<T>(client: McpClientLike, fn: () => T): T {
  return activeMcpClientStorage.run({client, workspace: client.status().workspace}, fn);
}

/** Gắn phạm vi workspace làm fallback cho MCP sampling/elicitation khi có nhiều workspace đang mở. */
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
