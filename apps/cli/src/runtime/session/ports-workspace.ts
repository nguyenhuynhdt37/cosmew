import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  CosmewError,
  type Account,
  type ModelInfo,
  type PermissionMode,
  type PermissionSettingsPort,
  type PlanState,
  type ToolPort,
} from '@cosmew/contracts';
import {Conversation, estimateInitialContext} from '@cosmew/core';
import type {AccountManager} from '@cosmew/models';
import type {SqliteConversations, SqliteSettings} from '@cosmew/persistence';
import type {CosmewBackendPorts, CosmewClient} from '@cosmew/sdk';
import {terminalText, type Redactor, type SessionGrants} from '@cosmew/security';
import {sandboxDependencies, validateImageAttachment, type SandboxConfig, type ToolDispatcher} from '@cosmew/tools';
import type {WorkspaceRoot} from '@cosmew/workspace';
import type {createProjectInstructionsRuntime} from '../../config/project-instructions';
import {grantLabel} from '../../permissions/approvals';
import type {FilePermissionSettings} from '../../permissions/main';
import type {PluginManager} from '../../plugins/manager/main';
import {openExternalURL} from '../../providers/chatgpt-oauth-client';
import {scanWorkspaceFiles} from '../../shared/workspace-info';
import type {WorkspaceDiffTracker} from '../rewind-diff/diff-tracker';
import type {ConversationWiring} from '../subagent/types';
import {buildTerminalRuntimeReport} from './diagnostics';
import type {SessionLifecycleHelpers} from './lifecycle-helpers';
import type {WorkspaceCatalogs} from './workspace-catalogs';

type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;

export interface WorkspacePortsDeps {
  getClient: () => CosmewClient | undefined;
  workspaceRoot: string;
  canonicalWorkspace: string;
  redactor: Redactor;
  settings: SqliteSettings;
  conversations: SqliteConversations;
  accounts: AccountManager;
  grants: SessionGrants;
  workspaceTree: () => WorkspaceRoot;
  permissionSettings: FilePermissionSettings;
  syncMcpRoots: () => void;
  launchPermissionMode?: PermissionMode;
  deferWorkspaceDiscovery?: boolean;
  waitForMcp?: (signal?: AbortSignal) => Promise<void>;
  openMemoryFolder?: (path: string) => Promise<void>;
  toolsEnabled: () => boolean;
  catalogs: WorkspaceCatalogs;
  isDiscoveryReady: () => boolean;
  markDiscoveryReady: () => void;
  tools: () => ToolDispatcher;
  toolPort: ToolPort;
  wiring: ConversationWiring;
  projectInstructions: ProjectInstructionsRuntime;
  diffTracker: WorkspaceDiffTracker;
  ephemeralTasks: {
    askSideQuestion: NonNullable<CosmewBackendPorts['askSideQuestion']>;
    afterTurnCompleted: NonNullable<CosmewBackendPorts['afterTurnCompleted']>;
  };
  sessionHelpers: SessionLifecycleHelpers;
  activeConversations: Map<string, Conversation>;
  pluginManager: PluginManager;
  plans: Map<string, PlanState | null>;
  sandboxConfigNow: () => SandboxConfig;
  withSession: <T>(id: string, action: () => T) => T;
  assertSessionWorkspace: (id: string) => void;
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  modelTools: (account: Account, modelId: string, tools: ToolPort | undefined) => ToolPort | undefined;
}

type WorkspacePorts = Pick<
  CosmewBackendPorts,
  | 'redactText'
  | 'prepareImage'
  | 'memories'
  | 'lessons'
  | 'lessonAction'
  | 'memoryDirectory'
  | 'openMemoryDirectory'
  | 'memoryAction'
  | 'skills'
  | 'reloadSkills'
  | 'plugins'
  | 'askSideQuestion'
  | 'afterTurnCompleted'
  | 'saveSkillOverrides'
  | 'availableTools'
  | 'prepareWorkspace'
  | 'runShellCommand'
  | 'getProjectContext'
  | 'previewContext'
  | 'permissionMode'
  | 'permissionSettings'
  | 'sandboxDependencies'
  | 'savePlanProposal'
  | 'getPlanProposal'
  | 'getPlan'
  | 'backgroundTasks'
  | 'stopBackgroundTask'
  | 'backgroundCurrentTask'
  | 'observeBackgroundTasks'
  | 'toolGrants'
  | 'workspace'
  | 'terminalRuntime'
  | 'settings'
  | 'listWorkspaceFiles'
  | 'readAllowedWithoutApproval'
  | 'getWorkspaceDiff'
  | 'refreshWorkspaceDiff'
  | 'sanitizeText'
>;

export function buildWorkspacePorts(deps: WorkspacePortsDeps): WorkspacePorts {
  let discoveryTask: Promise<void> | undefined;

  return {
    redactText: text => deps.redactor.text(text),
    prepareImage: async input => {
      if (
        !input ||
        !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(input.mediaType) ||
        (typeof input.data === 'string') === (typeof input.path === 'string')
      )
        throw new CosmewError('INVALID_INPUT');
      let data = input.data;
      if (typeof input.path === 'string') {
        const result = await deps.toolPort.invoke({id: crypto.randomUUID(), name: 'read', input: {path: input.path}});
        if (result.status !== 'ok') throw new CosmewError('POLICY');
        const attachment = result.attachments?.[0];
        if (!attachment || attachment.mime !== input.mediaType) throw new CosmewError('INVALID_INPUT');
        data = attachment.data;
      }
      try {
        return validateImageAttachment(input.mediaType, data!, text => deps.redactor.text(text));
      } catch {
        throw new CosmewError('INVALID_INPUT');
      }
    },
    memories: () =>
      deps.toolsEnabled() &&
      deps.catalogs.memoriesEnabled &&
      (deps.isDiscoveryReady() || deps.catalogs.hasMemoryStore())
        ? deps.catalogs.memories().list()
        : [],
    lessons: () => (deps.toolsEnabled() && deps.catalogs.memoriesEnabled ? deps.catalogs.lessons().list() : []),
    lessonAction: (id, action) => {
      if (!deps.toolsEnabled() || !deps.catalogs.memoriesEnabled) throw new CosmewError('UNSUPPORTED');
      deps.catalogs.lessons().action(id, action);
    },
    memoryDirectory: () =>
      deps.toolsEnabled() &&
      deps.catalogs.memoriesEnabled &&
      (deps.isDiscoveryReady() || deps.catalogs.hasMemoryStore())
        ? terminalText(deps.redactor.text(deps.catalogs.memories().directory))
        : null,
    openMemoryDirectory: async () => {
      if (!deps.toolsEnabled() || !deps.catalogs.memoriesEnabled) throw new CosmewError('UNSUPPORTED');
      deps.catalogs.memories().prepareDirectory();
      await (deps.openMemoryFolder ?? (path => openExternalURL(pathToFileURL(path).href)))(
        deps.catalogs.memories().directory,
      );
    },
    memoryAction: async (action, name, entry) =>
      deps.toolPort.invoke({id: crypto.randomUUID(), name: 'memory', input: {...entry, action, name}}),
    skills: () =>
      deps.toolsEnabled() && (deps.isDiscoveryReady() || deps.catalogs.hasSkillCatalog())
        ? deps.projectInstructions.skillReport()
        : {skills: [], errors: [], warnings: []},
    reloadSkills: () => {
      if (!deps.toolsEnabled()) return {skills: [], errors: [], warnings: []};
      deps.catalogs.skills().reload();
      return deps.projectInstructions.skillReport();
    },
    plugins: () => deps.pluginManager.snapshot(),
    askSideQuestion: deps.ephemeralTasks.askSideQuestion,
    afterTurnCompleted: deps.ephemeralTasks.afterTurnCompleted,
    saveSkillOverrides: changes =>
      deps.settings.update(state => {
        const byWorkspace = (state.projectSkillOverrides ??= {});
        const overrides = (byWorkspace[deps.canonicalWorkspace] ??= {});
        for (const [name, visibility] of Object.entries(changes)) {
          if (visibility === 'on') delete overrides[name];
          else overrides[name] = visibility;
        }
        if (!Object.keys(overrides).length) delete byWorkspace[deps.canonicalWorkspace];
      }),
    availableTools: () => {
      if (!deps.toolsEnabled() || !deps.isDiscoveryReady()) return [];
      const selection = deps.getClient()?.status().selection;
      return selection
        ? (deps
            .modelTools(deps.accounts.get(selection.accountId), selection.modelId, deps.wiring.tools)
            ?.descriptors()
            .map(d => d.name) ?? [])
        : [];
    },
    ...(deps.deferWorkspaceDiscovery || deps.waitForMcp
      ? {
          prepareWorkspace: (signal?: AbortSignal, onUpdate?: () => void) => {
            const yieldTick = (ms = 0) =>
              new Promise<void>(resolveTick => {
                const timer = setTimeout(resolveTick, ms);
                timer.unref?.();
              });
            const warmDiscovery = () => {
              if (deps.isDiscoveryReady()) return Promise.resolve();
              discoveryTask ??= (async () => {
                await yieldTick(20);
                if (signal?.aborted || !deps.toolsEnabled()) return;
                try {
                  deps.catalogs.skills();
                } catch {}
                await yieldTick();
                if (signal?.aborted || !deps.toolsEnabled()) return;
                try {
                  deps.catalogs.agentDefinitions();
                } catch {}
                await yieldTick();
                if (signal?.aborted || !deps.toolsEnabled()) return;
                if (deps.catalogs.memoriesEnabled) {
                  try {
                    deps.catalogs.memories().list();
                  } catch {}
                }
                if (signal?.aborted || !deps.toolsEnabled()) return;
                onUpdate?.();
                await yieldTick();
                if (signal?.aborted || !deps.toolsEnabled()) return;
                deps.catalogs.warmCommandRuntime();
                if (signal?.aborted || !deps.toolsEnabled()) return;
                try {
                  deps.tools();
                } catch {}
                deps.markDiscoveryReady();
                onUpdate?.();
              })().finally(() => {
                if (!deps.isDiscoveryReady()) discoveryTask = undefined;
              });
              return discoveryTask;
            };
            return (async () => {
              await warmDiscovery();
              if (signal?.aborted || !deps.toolsEnabled()) return;
              if (deps.waitForMcp) await deps.waitForMcp(signal);
            })();
          },
        }
      : {}),
    runShellCommand: deps.sessionHelpers.runShellCommand,
    getProjectContext: deps.projectInstructions.getProjectContextReport,
    previewContext: (selection, sessionId, draft) => {
      const projectBytes = deps.projectInstructions.getProjectReportBytes();
      const active = sessionId ? deps.activeConversations.get(sessionId) : undefined;
      if (active) return active.previewContext(draft, projectBytes);
      if (!selection) return undefined;
      const account = deps.accounts.get(selection.accountId);
      if (account.status === 'logged-out') return undefined;
      if (sessionId)
        return deps.sessionHelpers.openStoredConversation(sessionId).conv.previewContext(draft, projectBytes);
      return estimateInitialContext(
        draft ? [draft] : [],
        deps.isDiscoveryReady() ? deps.modelTools(account, selection.modelId, deps.wiring.tools) : undefined,
        {
          budget: deps.wiring.budget,
          analysisOnly: deps.wiring.analysisOnly,
          additionalInstructions: deps.wiring.modeInstructions,
          contextLimit: () => deps.cachedModel(account, selection.modelId)?.contextLimit,
        },
        projectBytes,
      );
    },
    ...(deps.launchPermissionMode ? {permissionMode: deps.launchPermissionMode} : {}),
    permissionSettings: {
      snapshot: () => deps.permissionSettings.snapshot(),
      addRule: (scope, effect, rule) => deps.permissionSettings.addRule(scope, effect, rule),
      removeRule: (scope, effect, rule) => deps.permissionSettings.removeRule(scope, effect, rule),
      addAllowedDomain: (scope, domain) => deps.permissionSettings.addAllowedDomain(scope, domain),
      updateSandbox: patch => deps.permissionSettings.updateSandbox(patch),
      addAdditionalDirectory: (dir, options) => {
        const added = deps.permissionSettings.addAdditionalDirectory(dir, options);
        deps.syncMcpRoots();
        return added;
      },
      trust: (path, hash, persist) => {
        deps.permissionSettings.trust(path, hash, persist);
        deps.syncMcpRoots();
      },
    } satisfies PermissionSettingsPort,
    sandboxDependencies: () => sandboxDependencies(),
    savePlanProposal: (id, proposal) => deps.withSession(id, () => deps.conversations.savePlanProposal(id, proposal)),
    getPlanProposal: id => deps.withSession(id, () => deps.conversations.loadPlanProposal(id)),
    getPlan: id => {
      deps.assertSessionWorkspace(id);
      if (!deps.plans.has(id)) deps.plans.set(id, deps.conversations.loadPlan(id));
      return deps.plans.get(id) ?? null;
    },
    backgroundTasks: sessionId => deps.catalogs.backgroundTasks.list(sessionId),
    stopBackgroundTask: (id, sessionId, options) => deps.catalogs.backgroundTasks.stop(id, sessionId, options),
    backgroundCurrentTask: sessionId => deps.catalogs.backgroundTasks.background(sessionId),
    observeBackgroundTasks: listener => deps.catalogs.backgroundTasks.observe(listener),
    toolGrants: {
      list: () => deps.grants.list().map(grant => grantLabel(grant, deps.workspaceTree())),
      clear: capability => deps.grants.clear(capability),
    },
    workspace: resolve(deps.workspaceRoot),
    terminalRuntime: () =>
      buildTerminalRuntimeReport({
        sandboxConfig: deps.sandboxConfigNow(),
        runtime: deps.catalogs.getCommandRuntime(),
        runtimeReport: deps.catalogs.getRuntimeReport(),
        warmCommandRuntime: deps.catalogs.warmCommandRuntime,
      }),
    settings: deps.settings,
    listWorkspaceFiles: query => scanWorkspaceFiles(deps.workspaceRoot, query),
    readAllowedWithoutApproval: deps.diffTracker.diffAllowed,
    getWorkspaceDiff: deps.diffTracker.getWorkspaceDiff,
    refreshWorkspaceDiff: deps.diffTracker.refreshWorkspaceDiff,
    sanitizeText: text => terminalText(deps.redactor.text(text)),
  };
}
