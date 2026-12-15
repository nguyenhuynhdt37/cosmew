import {isAbsolute} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {verifyHeadlessSelection, waitForHeadlessMetadata} from '../shared/headless';
import {runWithMcpClient} from '../mcp/interactions-roots';
import {configOptions, modeState} from './config-options';
import {completedReason, resolveSlashCommandMessage, stopReason} from './formatters';
import {attachObservers, startWorkspaceConsent} from './interactions';
import {promptContent} from './prompt';
import {invalidParams, RpcError} from './rpc';
import {
  AVAILABLE_COMMANDS,
  MAX_LIST_SESSIONS,
  raceWithAbort,
  unknownSession,
  workspacePath,
  type AcpAfterReply,
  type AcpRuntime,
  type AcpSession,
} from './types';
import {chunks, planUpdate, TurnUpdates} from './updates';

function launchMode(client: FutrynClient) {
  if (client.permissionMode() === 'bypassPermissions') client.setPermissionMode('default');
}

export async function openSession(
  runtime: AcpRuntime,
  params: Record<string, unknown>,
  afterReply: AcpAfterReply,
  load: boolean,
  requestSignal: AbortSignal,
) {
  const {app, rpc, sessions, loading, maxSessions, capabilities, send, notice} = runtime;
  const cwd = workspacePath(params.cwd);
  const {mcpServers, additionalDirectories} = params;
  if (!Array.isArray(mcpServers)) throw invalidParams('Expected mcpServers array');
  if (
    additionalDirectories !== undefined &&
    (!Array.isArray(additionalDirectories) ||
      additionalDirectories.some(dir => typeof dir !== 'string' || !isAbsolute(dir)))
  )
    throw invalidParams('additionalDirectories must contain absolute paths');

  const existingId = load ? params.sessionId : undefined;
  if (load && (typeof existingId !== 'string' || !existingId)) throw invalidParams('Expected sessionId');
  const resumeId = typeof existingId === 'string' ? existingId : undefined;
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
    if (existing && (existing.client.workspace() !== cwd || existing.turn))
      throw existing.turn ? invalidParams('Session has an active turn') : unknownSession();
    const client: FutrynClient =
      existing?.client ??
      (createdClient = app.createFutrynClient(
        cwd,
        {},
        {
          deferWorkspaceDiscovery: true,
          migrateLegacyRules: 'overlay',
          waitForMcp: async () => {
            try {
              await app.connectMcp(rpc.signal);
            } catch {
              if (session && sessions.get(session.id) === session)
                notice(session.id, 'Cosmew MCP startup failed', 'Check the user MCP configuration with cosmew mcp.');
            }
          },
        },
      ));
    client.setSettingsTrustPrompts(false);
    client.setUserInputAvailable(capabilities.questions || capabilities.planApproval);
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
      if (verification.error.code === 'AUTH')
        throw new RpcError(-32000, 'Run cosmew and /login first, then select an active model.');
      throw new RpcError(-32603, new FutrynError(verification.error.code).message);
    }
    await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), openSignal);
    checkOpenAborted();
    if (workspacePath(cwd) !== cwd) throw invalidParams('Workspace path changed');
    const id = resumeId ?? client.createSession().id;
    launchMode(client); // Session creation resets the SDK mode to its settings default.
    if (load) {
      for (const message of client.activeSession()?.messages ?? []) {
        if (message.role !== 'user' && message.role !== 'assistant') continue;
        const kind = message.role === 'user' ? 'user_message_chunk' : 'agent_message_chunk';
        for (const update of chunks(kind, app.redactor.text(message.content), crypto.randomUUID())) {
          checkOpenAborted();
          send(id, update);
          await rpc.drain(openSignal);
        }
      }
    }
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
      () => {
        if (!existing) {
          if (client.workspaceTrusted()) client.setToolsEnabled(true);
          else startWorkspaceConsent(runtime, opened);
        }
        if (mcpServers.length)
          notice(
            id,
            'Editor MCP servers ignored',
            'Cosmew uses user-configured MCP servers. Add servers with /mcp or cosmew mcp import.',
          );
        if (Array.isArray(additionalDirectories) && additionalDirectories.length)
          notice(
            id,
            'Editor additional directories ignored',
            'Cosmew uses additional directories from trusted permission settings.',
          );
        if (client.permissionSettings().pendingTrust.length)
          notice(
            id,
            'Repository settings need approval',
            'Loosening settings require approval of the exact file in the Cosmew TUI.',
          );
        send(id, {sessionUpdate: 'available_commands_update', availableCommands: AVAILABLE_COMMANDS});
      },
      () => {
        if (!existing && sessions.get(opened.id) === opened) {
          runtime.disposeSession(opened);
        }
      },
    );
    return {...(load ? {} : {sessionId: id}), modes: modeState(client), configOptions: configOptions(client)};
  } catch (error) {
    if (!existing) {
      if (session && sessions.get(session.id) === session) {
        runtime.disposeSession(session);
      } else if (createdClient) {
        createdClient.setUserInputAvailable(false);
        createdClient.setToolsEnabled(false);
        createdClient.revokeToolGrants();
        createdClient.clearSessionView();
      }
    }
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

async function sendAgentMessage(
  runtime: AcpRuntime,
  sessionId: string,
  message: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return false;
  for (const update of chunks('agent_message_chunk', runtime.app.redactor.text(message))) {
    if (signal.aborted) return false;
    runtime.send(sessionId, update);
    await runtime.rpc.drain(signal);
  }
  return !signal.aborted;
}

export async function handlePrompt(
  runtime: AcpRuntime,
  session: AcpSession,
  value: unknown,
  requestSignal: AbortSignal,
) {
  const {app, rpc, maxSessions, send} = runtime;
  if (session.turn) throw invalidParams('Session already has an active prompt');
  runtime.touchSession(session);
  const {text, images, plainText} = promptContent(value);
  const {client, id} = session;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, rpc.signal, requestSignal]);
  const updates = new TurnUpdates(
    client.workspace(),
    update => send(id, update),
    () => app.redactor.stream(),
  );
  const approvals = new Set<Promise<void>>();
  session.turn = {controller, updates, approvals};
  const offPlan = client.onReactiveEvent(event => {
    if (event.kind === 'plan.updated') {
      updates.flush();
      send(id, planUpdate(client.plan()));
    }
  });
  const attached: string[] = [];
  try {
    if (session.consent) await raceWithAbort(session.consent, signal);
    if (signal.aborted) return {stopReason: 'cancelled'};
    if (plainText) {
      const trimmed = text.trim();
      if (/^\/trust(?:\s|$)/i.test(trimmed)) {
        const trustArgs = trimmed.slice('/trust'.length).trim();
        let message: string;
        if (trustArgs) {
          message = 'Usage: /trust — Request workspace tool access for this session (takes no arguments).';
        } else if (client.toolsEnabled()) {
          message = client.workspaceTrusted()
            ? 'Workspace tools are already enabled and this folder is trusted.'
            : 'Workspace tools are already enabled for this session.';
        } else {
          const consentTask = startWorkspaceConsent(runtime, session);
          const onTurnAbort = () => session.consentController?.abort();
          signal.addEventListener('abort', onTurnAbort, {once: true});
          try {
            await raceWithAbort(consentTask, signal);
          } finally {
            signal.removeEventListener('abort', onTurnAbort);
          }
          if (signal.aborted) return {stopReason: 'cancelled'};
          message = client.toolsEnabled()
            ? client.workspaceTrusted()
              ? 'Workspace tools enabled and folder trust saved.'
              : 'Workspace tools enabled for this session.'
            : 'Workspace access remains disabled (chat-only mode).';
        }
        return (await sendAgentMessage(runtime, id, message, signal))
          ? {stopReason: 'end_turn'}
          : {stopReason: 'cancelled'};
      }

      const slashMessage = await resolveSlashCommandMessage(session, trimmed, text => app.redactor.text(text), signal);
      if (slashMessage !== undefined) {
        return (await sendAgentMessage(runtime, id, slashMessage, signal))
          ? {stopReason: 'end_turn'}
          : {stopReason: 'cancelled'};
      }
    }
    for (const image of images) attached.push((await client.attachImage(image)).id);
    if (signal.aborted) return {stopReason: 'cancelled'};
    let finishReason = '';
    await runWithMcpClient(client, async () => {
      for await (const event of client.sendMessage(text, {signal})) {
        updates.event(event);
        if (event.type === 'completed') finishReason = event.finishReason;
      }
    });
    if (signal.aborted) return {stopReason: 'cancelled'};
    return {stopReason: completedReason(finishReason, client.getSession(id)?.turns?.at(-1)?.stopReason)};
  } catch (error) {
    const reason = signal.aborted ? 'cancelled' : stopReason(error);
    if (reason) return {stopReason: reason};
    if (error instanceof FutrynError) {
      if (error.code === 'INVALID_INPUT') throw invalidParams();
      throw new RpcError(-32603, new FutrynError(error.code).message);
    }
    throw error;
  } finally {
    controller.abort();
    offPlan();
    for (const attachmentId of attached) client.removeImageAttachment(attachmentId);
    await Promise.allSettled(approvals);
    updates.finish();
    session.turn = undefined;
    runtime.evictIdleSessions(maxSessions);
  }
}
