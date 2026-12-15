import type {Readable, Writable} from 'node:stream';
import {version} from '../../package.json';
import type {Application} from '../bootstrap/startup';
import {applyModeChange, applyModelChange, setConfigOption} from './config-options';
import {listSessions, openSession} from './session-open';
import {handlePrompt} from './session-prompt';
import {invalidParams, object, RpcError, type ObjectValue} from './transport/errors';
import {AcpConnection} from './transport/rpc';
import {
  MAX_ACP_SESSIONS,
  METHODS,
  unknownSession,
  type AcpClientCapabilities,
  type AcpRuntime,
  type AcpServerOptions,
  type AcpSession,
} from './types';
import {textBlock} from './update-helpers';

function handleCancel(sessions: Map<string, AcpSession>, args: ObjectValue | undefined) {
  const session = typeof args?.sessionId === 'string' ? sessions.get(args.sessionId) : undefined;
  if (!session) return {};
  session.consentController?.abort();
  session.turn?.controller.abort();
  session.permissions.abort();
  session.permissions = new AbortController();
  return {};
}

function handleInitialize(capabilities: AcpClientCapabilities, args: ObjectValue | undefined) {
  if (!Number.isInteger(args?.protocolVersion) || Number(args?.protocolVersion) < 1) {
    throw invalidParams('Expected positive integer protocolVersion');
  }
  const sessionCaps = object(object(args?.clientCapabilities)?.session);
  capabilities.notices = sessionCaps?.notices !== undefined && sessionCaps.notices !== false;
  capabilities.questions = sessionCaps?.questions !== undefined && sessionCaps.questions !== false;
  capabilities.planApproval = sessionCaps?.planApproval !== undefined && sessionCaps.planApproval !== false;
  return {
    protocolVersion: 1,
    agentInfo: {name: 'cosmew', version},
    authMethods: [],
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: {image: true, audio: false, embeddedContext: true},
      mcpCapabilities: {http: false, sse: false},
      sessionCapabilities: {list: {}},
    },
  };
}

function createAcpRuntime(app: Application, rpc: AcpConnection, maxSessions: number): AcpRuntime {
  const sessions = new Map<string, AcpSession>();
  const loading = new Set<string>();
  const permissionTasks = new Set<Promise<void>>();
  const capabilities: AcpClientCapabilities = {notices: false, questions: false, planApproval: false};
  const send = (sessionId: string, update: object) => rpc.notify('session/update', {sessionId, update});
  const disposeSession = (session: AcpSession) => {
    session.stopObserving?.();
    session.stopObserving = undefined;
    session.stopPlanObserving?.();
    session.stopPlanObserving = undefined;
    session.consentController?.abort();
    session.permissions.abort();
    session.client.setUserInputAvailable(false);
    session.client.setToolsEnabled(false);
    session.client.revokeToolGrants();
    session.client.clearSessionView();
    sessions.delete(session.id);
  };
  return {
    app,
    rpc,
    maxSessions,
    sessions,
    loading,
    permissionTasks,
    capabilities,
    send,
    notice: (sessionId, title, description) => {
      if (capabilities.notices) send(sessionId, {sessionUpdate: 'notice', title, description, severity: 'warning'});
      else send(sessionId, {sessionUpdate: 'agent_message_chunk', content: textBlock(title + '\n\n' + description)});
    },
    touchSession: session => {
      if (!sessions.has(session.id)) return;
      sessions.delete(session.id);
      sessions.set(session.id, session);
    },
    disposeSession,
    evictIdleSessions: (limit, excludeId) => {
      if (sessions.size <= limit) return;
      for (const [candidateId, candidate] of [...sessions.entries()]) {
        if (sessions.size <= limit) break;
        if (candidateId === excludeId || candidate.turn || candidate.consent || loading.has(candidateId)) continue;
        disposeSession(candidate);
      }
    },
  };
}

export function serveAcp(
  app: Application,
  input: Readable,
  output: Writable,
  signal?: AbortSignal,
  options?: AcpServerOptions,
): Promise<void> {
  const rpc = new AcpConnection(input, output, value => app.redactor.text(value));
  const runtime = createAcpRuntime(app, rpc, Math.max(1, options?.maxSessions ?? MAX_ACP_SESSIONS));
  let initialized = false;

  return rpc
    .run((method, params, afterReply, requestSignal) => {
      const args = object(params ?? {});
      if (method === 'session/cancel') return handleCancel(runtime.sessions, args);
      if (method === 'initialize') {
        const result = handleInitialize(runtime.capabilities, args);
        initialized = true;
        return result;
      }
      if (!METHODS.has(method)) throw new RpcError(-32601, 'Method not found');
      if (!initialized) throw new RpcError(-32600, 'Initialize ACP first');
      if (!args) throw invalidParams();
      if (method === 'authenticate') return {};
      if (method === 'session/list') return listSessions(runtime, args);
      if (method === 'session/new' || method === 'session/load') {
        return openSession(runtime, args, afterReply, method === 'session/load', requestSignal);
      }
      if (typeof args.sessionId !== 'string') throw invalidParams('Expected sessionId');
      const session = runtime.sessions.get(args.sessionId);
      if (!session) throw unknownSession();
      if (runtime.loading.has(session.id)) throw invalidParams('Session is already loading');
      if (method === 'session/prompt') return handlePrompt(runtime, session, args.prompt, requestSignal);
      if (method === 'session/set_model') {
        return applyModelChange(runtime, session, {
          modelId: args.modelId,
          accountId: args.accountId,
          reasoningEffort: args.reasoningEffort,
          fastMode: args.fastMode,
        });
      }
      if (method === 'session/set_config_option') return setConfigOption(runtime, session, args);
      applyModeChange(runtime, session, args.modeId, false);
      return {};
    }, signal)
    .finally(async () => {
      const remaining = [...runtime.sessions.values()];
      for (const session of remaining) runtime.disposeSession(session);
      await Promise.allSettled([...runtime.permissionTasks, ...remaining.map(session => session.consent)]);
    });
}
