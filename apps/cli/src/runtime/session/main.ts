import type {
  Account,
  GoalView,
  ModelInfo,
  ProjectContextOptions,
  SubagentEvent,
  SubagentNotice,
  ToolPort,
  TurnBudget,
  VoiceTranscriptionPort,
  WebSearchPort,
} from '@cosmew/contracts';
import type {BatchRunner, SubagentManager} from '@cosmew/agents';
import type {GoalRunner, SessionScheduler} from '@cosmew/core';
import type {CosmewBackendPorts} from '@cosmew/sdk';
import type {HookExecutor} from '@cosmew/tools';
import type {McpManager} from '../../mcp/main';
import {buildRuntimeDiagnostics, buildTerminalRuntimeReport} from './diagnostics';
import {createConversationWiring, createSessionLifecycleHelpers} from './lifecycle-helpers';
import {buildAutomationAndMcpPorts, buildHookPorts} from './ports-automation';
import {buildProviderPorts} from './ports-providers';
import {buildSessionPorts} from './ports-sessions';
import {buildWorkspacePorts} from './ports-workspace';
import type {
  AutomationAndMcpPortsDeps,
  ProviderPortsDeps,
  SessionLifecycleHelpers,
  SessionPortsDeps,
  WorkspacePortsDeps,
} from './types';
import {
  canonicalWorkspacePath,
  createWorkspaceCatalogs,
  resolveUserStateRoot,
  type WorkspaceCatalogs,
} from './workspace-catalogs';

export {
  buildAutomationAndMcpPorts,
  buildRuntimeDiagnostics,
  buildTerminalRuntimeReport,
  canonicalWorkspacePath,
  createConversationWiring,
  createSessionLifecycleHelpers,
  createWorkspaceCatalogs,
  resolveUserStateRoot,
  type Account,
  type AutomationAndMcpPortsDeps,
  type HookExecutor,
  type ModelInfo,
  type ProjectContextOptions,
  type SessionLifecycleHelpers,
  type ToolPort,
  type TurnBudget,
  type WorkspaceCatalogs,
};

export type WorkspaceClientPortsDeps = WorkspacePortsDeps &
  ProviderPortsDeps &
  SessionPortsDeps & {
    automation: {
      hookExecutor: HookExecutor;
      sessionScheduler: SessionScheduler;
      goalRunner: GoalRunner;
      runnerFor: (sessionId: string) => GoalRunner;
      launchGoal: (sessionId: string, run: () => Promise<GoalView>) => GoalView;
      assertGoalIdle: (sessionId: string) => void;
      batchRunner: BatchRunner;
      rootSubagents: SubagentManager;
    };
    activeGoalRuns: Map<string, Promise<GoalView>>;
    untrackedEffect: () => void;
    mcpManager: McpManager;
    webSearch: {status: NonNullable<CosmewBackendPorts['searchMcpStatus']>};
    webSearchPort: WebSearchPort;
    voicePort: VoiceTranscriptionPort;
    subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
    subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
  };

export function buildWorkspaceClientPorts(deps: WorkspaceClientPortsDeps): CosmewBackendPorts {
  const workspacePorts = buildWorkspacePorts(deps);
  const hookPorts = buildHookPorts({
    canonicalWorkspace: deps.canonicalWorkspace,
    permissionSettings: deps.permissionSettings,
    hookExecutor: deps.automation.hookExecutor,
    pluginManager: deps.pluginManager,
    redactor: deps.redactor,
    toolsEnabled: deps.toolsEnabled,
    getMode: () => deps.getClient()?.mode() ?? '',
    getPermissionMode: () => deps.getClient()?.permissionMode() ?? 'default',
    activeSessionId: () => deps.getClient()?.activeSession()?.id,
    currentTurnId: () => deps.getClient()?.currentTurnId(),
  });
  const automationAndMcp = buildAutomationAndMcpPorts({
    canonicalWorkspace: deps.canonicalWorkspace,
    historyTransitions: deps.historyTransitions,
    untrackedEffect: deps.untrackedEffect,
    redactor: deps.redactor,
    sessionScheduler: deps.automation.sessionScheduler,
    goalRunner: deps.automation.goalRunner,
    runnerFor: deps.automation.runnerFor,
    launchGoal: deps.automation.launchGoal,
    assertGoalIdle: deps.automation.assertGoalIdle,
    activeGoalRuns: deps.activeGoalRuns,
    batchRunner: deps.automation.batchRunner,
    withSession: deps.withSession,
    activeSessionId: () => deps.getClient()?.activeSession()?.id,
    resumeSession: id => deps.getClient()?.resumeSession(id),
    mcpHub: deps.mcpHub,
    mcpManager: deps.mcpManager,
    webSearch: deps.webSearch,
    webSearchPort: deps.webSearchPort,
    voicePort: deps.voicePort,
    pluginManager: deps.pluginManager,
    reloadCatalogs: deps.catalogs.reloadCatalogs,
    rootSubagents: deps.automation.rootSubagents,
    assertSubagentWorkspace: deps.assertSubagentWorkspace,
    toolPort: deps.toolPort,
    subagentNoticeListeners: deps.subagentNoticeListeners,
    subagentEventListeners: deps.subagentEventListeners,
  });
  const providerPorts = buildProviderPorts(deps);
  const sessionPorts = buildSessionPorts(deps);

  return {
    ...workspacePorts,
    ...hookPorts,
    ...automationAndMcp,
    ...providerPorts,
    ...sessionPorts,
  };
}
