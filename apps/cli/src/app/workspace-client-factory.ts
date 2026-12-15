import {realpathSync} from 'node:fs';
import {resolve} from 'node:path';
import type {ProjectContextOptions} from '@cosmew/contracts';
import {FutrynClient} from '@cosmew/sdk';
import type {ToolDispatcher} from '@cosmew/tools';
import {canonicalWorkspacePath} from '../runtime/session/main';
import type {CreateClientOptions, WorkspaceClientFactoryDeps} from './types';
import {assembleWorkspaceRuntime} from './workspace-client-assembly';
import {createWorkspaceClientPorts} from './workspace-client-ports';
import {
  createSubagentWorkspaceGuard,
  createWorkspaceSecurityState,
  createWorkspaceSessionState,
} from './workspace-client-security';
import {createWorkspaceSubsystems} from './workspace-client-subsystems';

export type {CreateClientOptions, WorkspaceClientFactoryDeps};

function createWorkspaceClient(
  deps: WorkspaceClientFactoryDeps,
  workspaceRoot: string,
  contextOptions: ProjectContextOptions,
  clientOptions: CreateClientOptions,
): FutrynClient {
  const stateDirectory = realpathSync.native(resolve(deps.directory));
  const canonicalWorkspace = canonicalWorkspacePath(workspaceRoot);
  const withSession = <T>(id: string, action: () => T): T => {
    deps.assertSessionWorkspace(id, canonicalWorkspace);
    return action();
  };
  const assertSubagentWorkspace = createSubagentWorkspaceGuard(
    deps.storage.conversations,
    deps.assertSessionWorkspace,
    canonicalWorkspace,
  );
  const session = createWorkspaceSessionState({
    workspaceRoot,
    canonicalWorkspace,
    stateDirectory,
    hostLoadedNow: deps.providers.hostSync.getHostLoaded(),
    checkpointStore: deps.storage.checkpointStore,
    deferWorkspaceDiscovery: clientOptions.deferWorkspaceDiscovery,
  });
  const workspaceSecurity = createWorkspaceSecurityState({
    deps,
    session,
    migrateLegacyRules: clientOptions.migrateLegacyRules,
  });

  const toolsRef: {current: (() => ToolDispatcher) | undefined} = {current: undefined};
  const {catalogs, diffTracker, projectInstructions, ephemeralTasks} = createWorkspaceSubsystems({
    deps,
    session,
    workspaceSecurity,
    contextOptions,
    toolsRef,
  });

  const runtime = assembleWorkspaceRuntime({
    deps,
    session,
    workspaceSecurity,
    catalogs,
    diffTracker,
    projectInstructions,
    execOptions: clientOptions.exec,
  });
  toolsRef.current = runtime.rootTools.tools;

  const client = new FutrynClient(
    createWorkspaceClientPorts({
      deps,
      session,
      workspaceSecurity,
      clientOptions,
      catalogs,
      diffTracker,
      projectInstructions,
      ephemeralTasks,
      runtime,
      withSession,
      assertSubagentWorkspace,
    }),
  );
  session.setClient(client);
  deps.extensions.mcpClients.add(client);
  deps.extensions.workspaceRootEntries.add({
    workspace: canonicalWorkspace,
    stateDirectory,
    permissionSettings: workspaceSecurity.permissionSettings,
  });
  deps.extensions.syncMcpRoots();
  return client;
}

/** One SDK client per workspace: tools, approvals, project context and sessions for the TUI/CLI. */
export function createWorkspaceClientFactory(deps: WorkspaceClientFactoryDeps) {
  return (
    workspaceRoot = resolve('.'),
    contextOptions: ProjectContextOptions = {},
    clientOptions: CreateClientOptions = {},
  ): FutrynClient => createWorkspaceClient(deps, workspaceRoot, contextOptions, clientOptions);
}
