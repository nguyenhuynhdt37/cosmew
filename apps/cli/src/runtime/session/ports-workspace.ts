import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {CosmewError, type PermissionSettingsPort} from '@cosmew/contracts';
import type {CosmewBackendPorts} from '@cosmew/sdk';
import {terminalText} from '@cosmew/security';
import {sandboxDependencies} from '@cosmew/tools';
import {grantLabel} from '../../permissions/approvals';
import {openExternalURL} from '../../shared/open-url';
import {scanWorkspaceFiles} from '../../shared/workspace-info';
import {buildTerminalRuntimeReport} from './diagnostics';
import type {WorkspacePortsDeps} from './types';
import {createWorkspaceDiscoveryPreparer, prepareWorkspaceImage, previewWorkspaceContext} from './workspace-helpers';

export type {WorkspacePortsDeps};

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

function buildPermissionSettingsPort(deps: WorkspacePortsDeps): PermissionSettingsPort {
  return {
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
  };
}

function buildMemoryAndSkillPorts(deps: WorkspacePortsDeps) {
  const canReadMemories = () =>
    deps.toolsEnabled() && deps.catalogs.memoriesEnabled && (deps.isDiscoveryReady() || deps.catalogs.hasMemoryStore());
  return {
    memories: () => (canReadMemories() ? deps.catalogs.memories().list() : []),
    lessons: () => (deps.toolsEnabled() && deps.catalogs.memoriesEnabled ? deps.catalogs.lessons().list() : []),
    lessonAction: (id: string, action: Parameters<NonNullable<CosmewBackendPorts['lessonAction']>>[1]) => {
      if (!deps.toolsEnabled() || !deps.catalogs.memoriesEnabled) throw new CosmewError('UNSUPPORTED');
      deps.catalogs.lessons().action(id, action);
    },
    memoryDirectory: () =>
      canReadMemories() ? terminalText(deps.redactor.text(deps.catalogs.memories().directory)) : null,
    openMemoryDirectory: async () => {
      if (!deps.toolsEnabled() || !deps.catalogs.memoriesEnabled) throw new CosmewError('UNSUPPORTED');
      deps.catalogs.memories().prepareDirectory();
      await (deps.openMemoryFolder ?? (path => openExternalURL(pathToFileURL(path).href)))(
        deps.catalogs.memories().directory,
      );
    },
    memoryAction: async (
      action: Parameters<NonNullable<CosmewBackendPorts['memoryAction']>>[0],
      name: Parameters<NonNullable<CosmewBackendPorts['memoryAction']>>[1],
      entry?: Parameters<NonNullable<CosmewBackendPorts['memoryAction']>>[2],
    ) => deps.toolPort.invoke({id: crypto.randomUUID(), name: 'memory', input: {...entry, action, name}}),
    skills: () =>
      deps.toolsEnabled() && (deps.isDiscoveryReady() || deps.catalogs.hasSkillCatalog())
        ? deps.projectInstructions.skillReport()
        : {skills: [], errors: [], warnings: []},
    reloadSkills: () => {
      if (!deps.toolsEnabled()) return {skills: [], errors: [], warnings: []};
      deps.catalogs.skills().reload();
      return deps.projectInstructions.skillReport();
    },
    saveSkillOverrides: (changes: Parameters<NonNullable<CosmewBackendPorts['saveSkillOverrides']>>[0]) =>
      deps.settings.update(state => {
        const byWorkspace = (state.projectSkillOverrides ??= {});
        const overrides = (byWorkspace[deps.canonicalWorkspace] ??= {});
        for (const [name, visibility] of Object.entries(changes)) {
          if (visibility === 'on') delete overrides[name];
          else overrides[name] = visibility;
        }
        if (!Object.keys(overrides).length) delete byWorkspace[deps.canonicalWorkspace];
      }),
  };
}

export function buildWorkspacePorts(deps: WorkspacePortsDeps): WorkspacePorts {
  const prepareWorkspace =
    deps.deferWorkspaceDiscovery || deps.waitForMcp ? createWorkspaceDiscoveryPreparer(deps) : undefined;

  return {
    redactText: text => deps.redactor.text(text),
    prepareImage: input => prepareWorkspaceImage(deps, input),
    ...buildMemoryAndSkillPorts(deps),
    plugins: () => deps.pluginManager.snapshot(),
    askSideQuestion: deps.ephemeralTasks.askSideQuestion,
    afterTurnCompleted: deps.ephemeralTasks.afterTurnCompleted,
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
    ...(prepareWorkspace ? {prepareWorkspace} : {}),
    runShellCommand: deps.sessionHelpers.runShellCommand,
    getProjectContext: deps.projectInstructions.getProjectContextReport,
    previewContext: (selection, sessionId, draft) => previewWorkspaceContext(deps, selection, sessionId, draft),
    ...(deps.launchPermissionMode ? {permissionMode: deps.launchPermissionMode} : {}),
    permissionSettings: buildPermissionSettingsPort(deps),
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
