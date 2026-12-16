import {isAbsolute} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {verifyHeadlessSelection, waitForHeadlessMetadata} from '../shared/headless';
import {configOptions, modeState} from './config-options';
import {attachObservers, startWorkspaceConsent} from './interactions/main';
import {invalidParams, RpcError} from './transport/errors';
import {
  AVAILABLE_COMMANDS,
  MAX_LIST_SESSIONS,
  unknownSession,
  workspacePath,
  type AcpAfterReply,
  type AcpRuntime,
  type AcpSession,
} from './types';
import {chunks} from './update-helpers';

function launchMode(client: FutrynClient): void {
  if (client.permissionMode() === 'bypassPermissions') client.setPermissionMode('default');
}

function parseOpenSessionParams(params: Record<string, unknown>, load: boolean) {
  const cwd = workspacePath(params.cwd);
  const {mcpServers, additionalDirectories} = params;
  if (!Array.isArray(mcpServers)) throw invalidParams('Expected mcpServers array');
  if (
    additionalDirectories !== undefined &&
    (!Array.isArray(additionalDirectories) ||
      additionalDirectories.some(dir => typeof dir !== 'string' || !isAbsolute(dir)))
  ) {
    throw invalidParams('additionalDirectories must contain absolute paths');
  }
  const existingId = load ? params.sessionId : undefined;
  if (load && (typeof existingId !== 'string' || !existingId)) throw invalidParams('Expected sessionId');
  const resumeId = typeof existingId === 'string' ? existingId : undefined;
  return {cwd, mcpServers, additionalDirectories, resumeId};
}

function createAcpClient(runtime: AcpRuntime, cwd: string, getSession: () => AcpSession | undefined): FutrynClient {
  const {app, rpc, sessions, notice} = runtime;
  return app.createFutrynClient(
    cwd,
    {},
    {
      deferWorkspaceDiscovery: true,
      migrateLegacyRules: 'overlay',
      waitForMcp: async () => {
        try {
          await app.connectMcp(rpc.signal);
        } catch {
          const session = getSession();
          if (session && sessions.get(session.id) === session) {
            notice(session.id, 'Cosmew MCP startup failed', 'Check the user MCP configuration with cosmew mcp.');
          }
        }
      },
    },
  );
}

async function prepareAndVerifyClient(
  runtime: AcpRuntime,
  client: FutrynClient,
  existing: AcpSession | undefined,
  resumeId: string | undefined,
  openSignal: AbortSignal,
  checkOpenAborted: () => void,
): Promise<void> {
  client.setSettingsTrustPrompts(false);
  client.setUserInputAvailable(runtime.capabilities.questions || runtime.capabilities.planApproval);
  client.setPromptsAvailable(true);
  launchMode(client);
  if (!existing && resumeId) {
    try {
      client.resumeSession(resumeId);
    } catch {
      throw unknownSession();
    }
  }
  const verification = await verifyHeadlessSelection(client, openSignal);
  checkOpenAborted();
  if (!verification.ok) {
    if (verification.error.code === 'AUTH') {
      throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
    }
    throw new RpcError(-32603, new FutrynError(verification.error.code).message);
  }
  await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), openSignal);
  checkOpenAborted();
}

async function replaySessionHistory(
  runtime: AcpRuntime,
  id: string,
  client: FutrynClient,
  openSignal: AbortSignal,
  checkOpenAborted: () => void,
): Promise<void> {
  for (const message of client.activeSession()?.messages ?? []) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const kind = message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk';
    for (const update of chunks(kind, runtime.app.redactor.text(message.content), crypto.randomUUID())) {
      checkOpenAborted();
      runtime.send(id, update);
      await runtime.rpc.drain(openSignal);
    }
  }
}

function emitOpenSessionNotices(
  runtime: AcpRuntime,
  opened: AcpSession,
  existing: AcpSession | undefined,
  mcpServers: unknown[],
  additionalDirectories: unknown,
): void {
  const {id, client} = opened;
  if (!existing) {
    if (client.workspaceTrusted()) client.setToolsEnabled(true);
    else startWorkspaceConsent(runtime, opened);
  }
  if (mcpServers.length) {
    runtime.notice(
      id,
      'Editor MCP servers ignored',
      'Cosmew uses user-configured MCP servers. Add servers with /mcp or cosmew mcp import.',
    );
  }
  if (Array.isArray(additionalDirectories) && additionalDirectories.length) {
    runtime.notice(
      id,
      'Editor additional directories ignored',
      'Cosmew uses additional directories from trusted permission settings.',
    );
  }
  if (client.permissionSettings().pendingTrust.length) {
    runtime.notice(
      id,
      'Repository settings need approval',
      'Loosening settings require approval of the exact file in the Cosmew TUI.',
    );
  }
  runtime.send(id, {sessionUpdate: 'available_commands_update', availableCommands: AVAILABLE_COMMANDS});
}

function cleanupFailedOpen(
  runtime: AcpRuntime,
  existing: AcpSession | undefined,
  session: AcpSession | undefined,
  createdClient: FutrynClient | undefined,
): void {
  if (existing) return;
  if (session && runtime.sessions.get(session.id) === session) {
    runtime.disposeSession(session);
  } else if (createdClient) {
    createdClient.setUserInputAvailable(false);
    createdClient.setToolsEnabled(false);
    createdClient.revokeToolGrants();
    createdClient.clearSessionView();
  }
}

export async function openSession(
  runtime: AcpRuntime,
  params: Record<string, unknown>,
  afterReply: AcpAfterReply,
  load: boolean,
  requestSignal: AbortSignal,
) {
  const {rpc, sessions, loading, maxSessions} = runtime;
  const {cwd, mcpServers, additionalDirectories, resumeId} = parseOpenSessionParams(params, load);
  if (resumeId && loading.has(resumeId)) throw invalidParams('Session is already loading');
  if (resumeId) loading.add(resumeId);
  const openSignal = AbortSignal.any([rpc.signal, requestSignal]);
  const checkOpenAborted = () => {
    if (rpc.signal.aborted) throw new RpcError(-32603, 'ACP connection closed');
    if (requestSignal.aborted) throw new RpcError(-32800, 'Request cancelled');
  };
  let session: AcpSession | undefined;
  let createdClient: FutrynClient | undefined;
  const existing = resumeId ? sessions.get(resumeId) : undefined;
  try {
    checkOpenAborted();
    if (existing && (existing.client.workspace() !== cwd || existing.turn)) {
      throw existing.turn ? invalidParams('Session has an active turn') : unknownSession();
    }
    const client = existing?.client ?? (createdClient = createAcpClient(runtime, cwd, () => session));
    await prepareAndVerifyClient(runtime, client, existing, resumeId, openSignal, checkOpenAborted);
    if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
    const id = resumeId ?? client.createSession().id;
    launchMode(client); // Tạo session sẽ đặt lại chế độ SDK về mặc định trong settings.
    if (load) await replaySessionHistory(runtime, id, client, openSignal, checkOpenAborted);
    checkOpenAborted();
    const opened: AcpSession = existing ?? {id, client, permissions: new AbortController()};
    if (!existing) {
      attachObservers(runtime, opened);
      runtime.evictIdleSessions(maxSessions - 1, id);
      sessions.set(id, opened);
    } else {
      runtime.touchSession(opened);
    }
    session = opened;
    afterReply(
      () => emitOpenSessionNotices(runtime, opened, existing, mcpServers, additionalDirectories),
      () => {
        if (!existing && sessions.get(opened.id) === opened) runtime.disposeSession(opened);
      },
    );
    return {...(load ? {} : {sessionId: id}), modes: modeState(client), configOptions: configOptions(client)};
  } catch (error) {
    cleanupFailedOpen(runtime, existing, session, createdClient);
    if (requestSignal.aborted && !rpc.signal.aborted && !(error instanceof RpcError)) {
      throw new RpcError(-32800, 'Request cancelled');
    }
    throw error;
  } finally {
    if (resumeId) loading.delete(resumeId);
  }
}

export function listSessions(runtime: AcpRuntime, args: Record<string, unknown>) {
  const {app, sessions} = runtime;
  let cwd: string;
  if (args.cwd !== undefined) {
    cwd = workspacePath(args.cwd);
  } else {
    const activeWorkspaces = new Set([...sessions.values()].map(s => s.client.workspace()));
    if (activeWorkspaces.size === 1) cwd = [...activeWorkspaces][0]!;
    else throw invalidParams('cwd must be absolute');
  }
  const existingSession = [...sessions.values()].find(s => s.client.workspace() === cwd);
  const tempClient = existingSession
    ? undefined
    : app.createFutrynClient(cwd, {}, {deferWorkspaceDiscovery: true, migrateLegacyRules: 'overlay'});
  try {
    const sourceClient = existingSession?.client ?? tempClient!;
    const listed = sourceClient
      .listSessions()
      .slice(0, MAX_LIST_SESSIONS)
      .map(entry => ({
        sessionId: entry.id,
        cwd,
        title: app.redactor.text(entry.title),
        preview: app.redactor.text(entry.preview),
        messageCount: entry.messageCount,
        lastState: entry.lastState,
        modelId: entry.selection.modelId,
        accountId: entry.selection.accountId,
      }));
    return {sessions: listed};
  } finally {
    if (tempClient) {
      tempClient.setToolsEnabled(false);
      tempClient.revokeToolGrants();
      tempClient.clearSessionView();
    }
  }
}
