import {
  CosmewError,
  GOAL_LIMITS,
  goalStartSpecSchema,
  type BatchRunRequest,
  type BatchTaskItemView,
  type GoalEvent,
  type GoalStartSpec,
  type GoalView,
  type HookManagementAction,
  type McpManagementAction,
  type PermissionMode,
  type PluginManagementAction,
  type ScheduledJobEvent,
  type ScheduledJobSpec,
  type SubagentEvent,
  type SubagentNotice,
  type ToolPort,
} from '@cosmew/contracts';
import type {BatchRunner, SubagentManager} from '@cosmew/agents';
import type {GoalRunner, SessionScheduler} from '@cosmew/core';
import type {McpHub} from '@cosmew/mcp';
import type {CosmewBackendPorts} from '@cosmew/sdk';
import {terminalText, type Redactor} from '@cosmew/security';
import type {HookExecutor} from '@cosmew/tools';
import {HooksManager} from '../../hooks/main';
import type {McpManager} from '../../mcp/main';
import type {FilePermissionSettings} from '../../permissions/main';
import type {PluginManager} from '../../plugins/manager/main';

export interface AutomationAndMcpPortsDeps {
  canonicalWorkspace: string;
  historyTransitions: Set<string>;
  untrackedEffect: () => void;
  redactor: Redactor;
  sessionScheduler: SessionScheduler;
  goalRunner: GoalRunner;
  runnerFor: (sessionId: string) => GoalRunner;
  launchGoal: (sessionId: string, run: () => Promise<GoalView>) => GoalView;
  assertGoalIdle: (sessionId: string) => void;
  activeGoalRuns: Map<string, Promise<GoalView>>;
  batchRunner: BatchRunner;
  withSession: <T>(id: string, action: () => T) => T;
  activeSessionId: () => string | undefined;
  resumeSession: (id: string) => void;
  mcpHub: McpHub;
  mcpManager: McpManager;
  webSearch: {status: NonNullable<CosmewBackendPorts['searchMcpStatus']>};
  pluginManager: PluginManager;
  reloadCatalogs: () => void;
  rootSubagents: SubagentManager;
  assertSubagentWorkspace: (agentId: string) => void;
  toolPort: ToolPort;
  subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
  subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
}

export function buildHookPorts(deps: {
  canonicalWorkspace: string;
  permissionSettings: FilePermissionSettings;
  hookExecutor: HookExecutor;
  pluginManager: PluginManager;
  redactor: Redactor;
  toolsEnabled: () => boolean;
  getMode: () => string;
  getPermissionMode: () => PermissionMode;
  activeSessionId: () => string | undefined;
  currentTurnId: () => string | undefined;
}): Pick<CosmewBackendPorts, 'hooks' | 'hooksManagerSnapshot' | 'manageHooks' | 'onNotificationHook'> {
  const hooksManager = new HooksManager({
    permissionSettings: deps.permissionSettings,
    hookExecutor: deps.hookExecutor,
    workspace: deps.canonicalWorkspace,
    getPermissionMode: () => (['plan', 'review'].includes(deps.getMode()) ? 'plan' : deps.getPermissionMode()),
    pluginHooks: () => deps.pluginManager.allPluginHooks(),
    redact: text => terminalText(deps.redactor.text(text)),
  });

  return {
    hooks: () => deps.hookExecutor.snapshot(),
    hooksManagerSnapshot: () => hooksManager.snapshot(),
    manageHooks: (action: HookManagementAction, signal?: AbortSignal) => hooksManager.manage(action, signal),
    onNotificationHook: event => {
      if (!deps.toolsEnabled()) return;
      void deps.hookExecutor
        .run({
          event: 'Notification',
          sessionId: event.sessionId || deps.activeSessionId(),
          turnId: deps.currentTurnId(),
          notificationType: event.notificationType,
          notificationTitle: event.title,
          notificationMessage: event.message,
        })
        .catch(() => undefined);
    },
  };
}

export function buildAutomationAndMcpPorts(deps: AutomationAndMcpPortsDeps) {
  return {
    managePlugin: async (action: PluginManagementAction, signal?: AbortSignal) => {
      const removedMcpServers = action.type === 'uninstall' ? deps.pluginManager.pluginMcpServerNames(action.id) : [];
      const result = await deps.pluginManager.manageAsync(action, signal);
      if (result.ok && action.type === 'uninstall' && removedMcpServers.length > 0) {
        await Promise.allSettled(removedMcpServers.map(name => deps.mcpManager.clearPluginServerValues(name)));
      }
      if (
        ['trust', 'revoke', 'enable', 'disable', 'uninstall', 'update', 'rollback', 'import', 'reload'].includes(
          action.type,
        )
      ) {
        await deps.mcpManager.connect(signal).catch(() => {
          /* Individual MCP failures are captured in MCP status/diagnostics. */
        });
      }
      return result;
    },
    reloadPlugins: async (signal?: AbortSignal) => {
      const snapshot = deps.pluginManager.reload();
      deps.reloadCatalogs();
      await deps.mcpManager.connect(signal).catch(() => {
        /* Individual MCP failures are captured in MCP status/diagnostics. */
      });
      return snapshot;
    },
    scheduledJobs: (sessionId?: string) => deps.sessionScheduler.list(sessionId),
    startScheduledJob: (sessionId: string, spec: ScheduledJobSpec) => deps.sessionScheduler.start(sessionId, spec),
    stopScheduledJob: (idOrAll: string, sessionId?: string, reason?: string) =>
      deps.sessionScheduler.stop(idOrAll, sessionId, reason),
    observeScheduledJobs: (listener: (event: ScheduledJobEvent) => void) => deps.sessionScheduler.observe(listener),
    notifyScheduledIdle: (sessionId: string) => deps.sessionScheduler.notifyIdle(sessionId),
    goal: (sessionId?: string) =>
      sessionId ? deps.withSession(sessionId, () => deps.runnerFor(sessionId).get(sessionId)) : null,
    startGoal: (sessionId: string, spec: GoalStartSpec) =>
      deps.withSession(sessionId, () => {
        deps.assertGoalIdle(sessionId);
        const parsed = requireGoalStartSpec(spec, deps.redactor);
        return deps.launchGoal(sessionId, () => deps.goalRunner.start(sessionId, parsed));
      }),
    pauseGoal: (sessionId: string, reason?: string) =>
      deps.withSession(sessionId, () =>
        deps.runnerFor(sessionId).pause(sessionId, reason && deps.redactor.text(reason)),
      ),
    resumeGoal: (sessionId: string) =>
      deps.withSession(sessionId, () => {
        deps.assertGoalIdle(sessionId);
        if (deps.goalRunner.get(sessionId)?.status !== 'paused') throw new CosmewError('INVALID_INPUT');
        if (deps.activeSessionId() !== sessionId) deps.resumeSession(sessionId);
        return deps.launchGoal(sessionId, () => deps.goalRunner.resume(sessionId));
      }),
    clearGoal: (sessionId: string) => deps.withSession(sessionId, () => deps.runnerFor(sessionId).clear(sessionId)),
    waitForGoal: (sessionId: string, signal?: AbortSignal) =>
      deps.withSession(sessionId, async () => {
        const active = deps.activeGoalRuns.get(sessionId);
        if (!active) return deps.runnerFor(sessionId).get(sessionId);
        if (!signal) return active;
        const runner = deps.runnerFor(sessionId);
        return new Promise<GoalView>((resolve, reject) => {
          const pause = () => {
            try {
              runner.pause(sessionId, 'Paused on interrupt; run /goal resume to continue.');
            } catch (error) {
              reject(error);
            }
          };
          active.then(
            goal => {
              signal.removeEventListener('abort', pause);
              resolve(goal);
            },
            error => {
              signal.removeEventListener('abort', pause);
              reject(error);
            },
          );
          if (signal.aborted) pause();
          else signal.addEventListener('abort', pause, {once: true});
        });
      }),
    observeGoal: (listener: (event: GoalEvent) => void) => deps.goalRunner.observe(listener),
    runBatch: (
      request: BatchRunRequest,
      options?: {
        signal?: AbortSignal;
        onProgress?: (items: readonly BatchTaskItemView[]) => void;
      },
    ) => {
      if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
      deps.untrackedEffect();
      return deps.batchRunner.run(request, options);
    },
    mcpStatus: () => deps.mcpHub.snapshot(),
    mcpManagerSnapshot: () => deps.mcpManager.snapshot(),
    manageMcp: (action: McpManagementAction, signal?: AbortSignal) =>
      deps.mcpManager.perform(action, signal, deps.canonicalWorkspace),
    searchMcpStatus: () => deps.webSearch.status(),
    mcpPrompts: () =>
      deps.mcpHub.prompts().map(prompt => ({
        qualifiedName: prompt.qualifiedName,
        server: prompt.server,
        name: prompt.name,
        ...(prompt.description ? {description: prompt.description} : {}),
        arguments: prompt.arguments.map(arg => ({...arg})),
      })),
    getMcpPrompt: async (qualifiedName: string, args: Record<string, string>, signal?: AbortSignal) => {
      const {record, result} = await deps.mcpHub.getPrompt(qualifiedName, args, signal);
      return {
        qualifiedName: record.qualifiedName,
        server: record.server,
        prompt: record.name,
        ...(result.description ? {description: result.description} : {}),
        text: result.text,
        ...(result.attachments?.length ? {attachments: result.attachments} : {}),
      };
    },
    subagents: (sessionId?: string) =>
      sessionId ? deps.withSession(sessionId, () => deps.rootSubagents.listSubagents(sessionId)) : [],
    inspectSubagent: (agentId: string) => {
      deps.assertSubagentWorkspace(agentId);
      return deps.rootSubagents.inspectSubagent(agentId);
    },
    agentTypes: () => deps.rootSubagents.agentTypes(),
    stopSubagent: (agentId: string) => {
      deps.assertSubagentWorkspace(agentId);
      return deps.rootSubagents.stopSubagent(agentId);
    },
    sendSubagentMessage: async (sessionId: string, agentId: string, message: string, signal?: AbortSignal) => {
      if (
        deps.activeSessionId() !== sessionId ||
        !deps.rootSubagents
          .listSubagents(sessionId)
          .some(child => child.id === agentId && child.parentConversationId === sessionId)
      )
        throw new CosmewError('NOT_FOUND');
      signal?.throwIfAborted();
      return deps.toolPort.invoke(
        {id: crypto.randomUUID(), name: 'agent_message', input: {id: agentId, message}},
        signal,
      );
    },
    observeSubagentNotices: (listener: (notice: SubagentNotice) => void) => {
      deps.subagentNoticeListeners.add(listener);
      return () => deps.subagentNoticeListeners.delete(listener);
    },
    observeSubagentEvents: (listener: (notice: {parentSessionId: string; event: SubagentEvent}) => void) => {
      deps.subagentEventListeners.add(listener);
      return () => deps.subagentEventListeners.delete(listener);
    },
  };
}

function requireGoalStartSpec(spec: GoalStartSpec, redactor: Redactor) {
  const parsed = goalStartSpecSchema.safeParse(spec);
  if (!parsed.success) throw new CosmewError('INVALID_INPUT');
  const objective = redactor.text(parsed.data.objective).slice(0, GOAL_LIMITS.maxObjectiveChars);
  return {...parsed.data, objective};
}
