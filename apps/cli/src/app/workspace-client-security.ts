import {homedir} from 'node:os';
import {
  FutrynError,
  type HookConfigChangeSource,
  type HookPort,
  type PlanState,
  type SubagentEvent,
  type SubagentNotice,
} from '@cosmew/contracts';
import type {Conversation} from '@cosmew/core';
import type {CheckpointStore, SqliteConversations} from '@cosmew/persistence';
import type {FutrynClient} from '@cosmew/sdk';
import {SessionGrants} from '@cosmew/security';
import {SandboxProxy, type CheckpointRestore, type SandboxConfig} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {FilePermissionSettings} from '../permissions/main';
import {sandboxConfigFromSettings} from '../permissions/sandbox-config';
import type {HostLoadedState, WorkspaceClientFactoryDeps, WorkspaceSecurityState, WorkspaceSessionState} from './types';

export function createSubagentWorkspaceGuard(
  conversations: SqliteConversations,
  assertSessionWorkspace: (id: string, workspace: string) => void,
  canonicalWorkspace: string,
) {
  return (agentId: string) => {
    let record = conversations.getSubagentSession(agentId);
    if (!record) return;
    const seen = new Set<string>();
    while (record) {
      if (seen.has(record.id) || seen.size >= 64) throw new FutrynError('POLICY');
      seen.add(record.id);
      const parent = conversations.getSubagentSession(record.parentConversationId);
      if (!parent) {
        assertSessionWorkspace(record.parentConversationId, canonicalWorkspace);
        return;
      }
      record = parent;
    }
  };
}

export function createWorkspaceSessionState(params: {
  workspaceRoot: string;
  canonicalWorkspace: string;
  stateDirectory: string;
  hostLoadedNow: HostLoadedState;
  checkpointStore: CheckpointStore;
  deferWorkspaceDiscovery?: boolean;
}): WorkspaceSessionState {
  let client: FutrynClient | undefined;
  let discoveryReady = !params.deferWorkspaceDiscovery;
  let currentTurnConversation: Conversation | undefined;
  let activeCheckpoint: string | undefined;
  let checkpointRestore: {id: string; request: CheckpointRestore} | undefined;
  let workspace: WorkspaceRoot | undefined;

  return {
    workspaceRoot: params.workspaceRoot,
    canonicalWorkspace: params.canonicalWorkspace,
    stateDirectory: params.stateDirectory,
    hostLoadedNow: params.hostLoadedNow,
    getClient: () => client,
    setClient: next => {
      client = next;
    },
    toolsEnabled: () => client?.toolsEnabled() === true,
    isDiscoveryReady: () => discoveryReady,
    markDiscoveryReady: () => {
      discoveryReady = true;
    },
    activeHooksRef: {current: undefined as HookPort | undefined},
    grants: new SessionGrants(),
    activeConversations: new Map<string, Conversation>(),
    getCurrentTurnConversation: () => currentTurnConversation,
    setCurrentTurnConversation: conv => {
      currentTurnConversation = conv;
    },
    getActiveCheckpoint: () => activeCheckpoint,
    setActiveCheckpoint: id => {
      activeCheckpoint = id;
    },
    getCheckpointRestore: () => checkpointRestore,
    setCheckpointRestore: value => {
      checkpointRestore = value;
    },
    untrackedEffect: () => {
      if (activeCheckpoint) params.checkpointStore.markUntrackedEffects(activeCheckpoint);
      params.checkpointStore.invalidateRedo(params.canonicalWorkspace);
    },
    workspaceTree: () => (workspace ??= new WorkspaceRoot(params.workspaceRoot)),
    plans: new Map<string, PlanState | null>(),
    subagentNoticeListeners: new Set<(notice: SubagentNotice) => void>(),
    subagentEventListeners: new Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>(),
  };
}

function emitConfigChangeHook(
  session: WorkspaceSessionState,
  configSource: HookConfigChangeSource,
  configFilePath: string,
): void {
  if (!session.toolsEnabled() || !session.activeHooksRef.current) return;
  void session.activeHooksRef.current
    .run({
      event: 'ConfigChange',
      sessionId: session.getClient()?.activeSession()?.id,
      turnId: session.getClient()?.currentTurnId(),
      configSource,
      configFilePath,
    })
    .catch(() => undefined);
}

export function createWorkspaceSecurityState(params: {
  deps: WorkspaceClientFactoryDeps;
  session: WorkspaceSessionState;
  migrateLegacyRules?: 'overlay';
}): WorkspaceSecurityState {
  const {deps, session} = params;
  const {storage, security, extensions, runtimeState, services} = deps;

  const onPluginConfigChange = (event: {source: 'plugin_settings'; filePath: string}) => {
    emitConfigChangeHook(session, event.source, event.filePath);
  };
  extensions.pluginConfigChangeListeners.add(onPluginConfigChange);
  runtimeState.sessionHookShutdowns.add(async () => {
    extensions.pluginConfigChangeListeners.delete(onPluginConfigChange);
  });

  const permissionSettings = new FilePermissionSettings({
    workspace: session.canonicalWorkspace,
    stateDirectory: session.stateDirectory,
    store: storage.settings,
    migrateLegacyRules: params.migrateLegacyRules,
    launch: {allow: services.permissions?.allow, deny: services.permissions?.deny},
    onConfigChange: ({source, filePath}) => {
      extensions.syncMcpRoots();
      emitConfigChangeHook(session, source, filePath);
    },
  });

  const sandboxConfigNow = (): SandboxConfig =>
    sandboxConfigFromSettings(
      permissionSettings.snapshot(),
      session.getClient()?.permissionMode() ?? 'default',
      session.canonicalWorkspace,
      process.env.HOME ?? homedir(),
    );

  const sandboxProxy = new SandboxProxy({
    decide: (target, signal) => {
      const client = session.getClient();
      return client ? client.authorizeNetwork(target.host, target.port, signal) : Promise.resolve(false);
    },
    onEvent: event =>
      storage.toolAudit.append({
        at: new Date().toISOString(),
        callId: 'sandbox-proxy',
        tool: 'sandbox_network',
        target: `${event.host}:${event.port}`,
        phase: 'decided',
        decision: event.allowed ? 'allow' : 'deny',
        reason: event.reason,
      }),
  });
  security.sandboxProxies.add(sandboxProxy);

  return {permissionSettings, sandboxConfigNow, sandboxProxy};
}
