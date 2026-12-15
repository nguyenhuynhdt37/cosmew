import type {Readable, Writable} from 'node:stream';
import {version} from '../../package.json';
import type {Application} from '../bootstrap/startup';
import {applyModeChange, applyModelChange, setConfigOption} from './config-options';
import {AcpConnection, invalidParams, object, RpcError} from './rpc';
import {handlePrompt, listSessions, openSession} from './session-handlers';
import {
  MAX_ACP_SESSIONS,
  METHODS,
  unknownSession,
  type AcpClientCapabilities,
  type AcpRuntime,
  type AcpServerOptions,
  type AcpSession,
} from './types';
import {textBlock} from './updates';

export function serveAcp(
  app: Application,
  input: Readable,
  output: Writable,
  signal?: AbortSignal,
  options?: AcpServerOptions,
): Promise<void> {
  const maxSessions = Math.max(1, options?.maxSessions ?? MAX_ACP_SESSIONS);
  const rpc = new AcpConnection(input, output, value => app.redactor.text(value));
  const sessions = new Map<string, AcpSession>();
  const loading = new Set<string>();
  const permissionTasks = new Set<Promise<void>>();
  const capabilities: AcpClientCapabilities = {
    notices: false,
    questions: false,
    planApproval: false,
  };
  let initialized = false;

  const touchSession = (session: AcpSession) => {
    if (!sessions.has(session.id)) return;
    sessions.delete(session.id);
    sessions.set(session.id, session);
  };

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

  const evictIdleSessions = (limit: number, excludeId?: string) => {
    if (sessions.size <= limit) return;
    for (const [candidateId, candidate] of [...sessions.entries()]) {
      if (sessions.size <= limit) break;
      if (candidateId === excludeId) continue;
      if (candidate.turn || candidate.consent || loading.has(candidateId)) continue;
      disposeSession(candidate);
    }
  };

  const send = (sessionId: string, update: object) => rpc.notify('session/update', {sessionId, update});
  const notice = (sessionId: string, title: string, description: string) => {
    if (capabilities.notices) send(sessionId, {sessionUpdate: 'notice', title, description, severity: 'warning'});
    else send(sessionId, {sessionUpdate: 'agent_message_chunk', content: textBlock(title + '\n\n' + description)});
  };

  const runtime: AcpRuntime = {
    app,
    rpc,
    maxSessions,
    sessions,
    loading,
    permissionTasks,
    capabilities,
    send,
    notice,
    touchSession,
    disposeSession,
    evictIdleSessions,
  };

  return rpc
    .run((method, params, afterReply, requestSignal) => {
      const args = object(params ?? {});
      if (method === 'session/cancel') {
        const session = typeof args?.sessionId === 'string' ? sessions.get(args.sessionId) : undefined;
        if (session) {
          session.consentController?.abort();
          session.turn?.controller.abort();
          session.permissions.abort();
          session.permissions = new AbortController();
        }
        return {};
      }
      if (method === 'initialize') {
        if (!Number.isInteger(args?.protocolVersion) || Number(args?.protocolVersion) < 1)
          throw invalidParams('Expected positive integer protocolVersion');
        initialized = true;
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
      if (!METHODS.has(method)) throw new RpcError(-32601, 'Method not found');
      if (!initialized) throw new RpcError(-32600, 'Initialize ACP first');
      if (!args) throw invalidParams();
      if (method === 'authenticate') return {};
      if (method === 'session/list') return listSessions(runtime, args);
      if (method === 'session/new' || method === 'session/load')
        return openSession(runtime, args, afterReply, method === 'session/load', requestSignal);
      if (typeof args.sessionId !== 'string') throw invalidParams('Expected sessionId');
      const session = sessions.get(args.sessionId);
      if (!session) throw unknownSession();
      if (loading.has(session.id)) throw invalidParams('Session is already loading');
      if (method === 'session/prompt') return handlePrompt(runtime, session, args.prompt, requestSignal);
      if (method === 'session/set_model')
        return applyModelChange(runtime, session, {
          modelId: args.modelId,
          accountId: args.accountId,
          reasoningEffort: args.reasoningEffort,
          fastMode: args.fastMode,
        });
      if (method === 'session/set_config_option') return setConfigOption(runtime, session, args);
      applyModeChange(runtime, session, args.modeId, false);
      return {};
    }, signal)
    .finally(async () => {
      const remaining = [...sessions.values()];
      for (const session of remaining) {
        runtime.disposeSession(session);
      }
      await Promise.allSettled([...permissionTasks, ...remaining.map(session => session.consent)]);
    });
}
