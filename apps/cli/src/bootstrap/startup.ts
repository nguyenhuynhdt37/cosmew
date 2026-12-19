import {Redactor} from '@cosmew/security';
import {createConversationFactory} from '../app/conversation-factory';
import {createStartupProviders} from '../app/startup-providers';
import {createShutdownCommands, createStartupAuthAndMigrations, createStartupExtensions} from '../app/startup-services';
import {createStartupRuntimeState, createStartupStorage} from '../app/startup-stores';
import type {StartupServices} from '../app/types';
import {createWorkspaceClientFactory} from '../app/workspace-client-factory';
import {defaultStateDirectory} from '../shared/paths';

export {
  parsePermissionFlags,
  PERMISSION_CLI_OPTIONS,
  resolvePermissionFlags,
  type LaunchPermissionFlags,
} from '../permissions/commands';
export {computeWorkspaceGitDiff, scanWorkspaceFiles} from '../shared/workspace-info';

/**
 * Gốc lắp ráp thành phần (CLAUDE.md, dependency rules): nơi duy nhất nối models, security,
 * persistence, core, tools, workspace và SDK client với nhau.
 */
export function startup(directory = defaultStateDirectory(), services: StartupServices = {}) {
  const runtimeState = createStartupRuntimeState();
  const redactor = new Redactor();
  const storage = createStartupStorage(directory, redactor);
  const {security, migrationCleanup, takeStartupNotices} = createStartupAuthAndMigrations({
    directory,
    storage,
    redactor,
    services,
  });
  const {extensions, attachMcpInteractions} = createStartupExtensions({directory, security, services});
  const providers = createStartupProviders({directory, storage, security, services});
  providers.voiceTranscription.setStatusChangeListener(() => {
    for (const client of extensions.mcpClients) client.notifyVoiceStatusChanged();
  });
  const {providerRuntime, hostSync} = providers;

  attachMcpInteractions({storage, providers});

  const {createConversationForSelection, assertSessionWorkspace, conversation, resumeConversation} =
    createConversationFactory({storage, security, providers});

  const createCosmewClient = createWorkspaceClientFactory({
    directory,
    storage,
    security,
    providers,
    extensions,
    runtimeState,
    assertSessionWorkspace,
    createConversationForSelection,
    services,
  });

  const shutdownCommands = createShutdownCommands({
    runtimeState,
    security,
    extensions,
    shutdownMetadata: providerRuntime.shutdownMetadata,
  });

  return {
    stateDirectory: directory,
    db: storage.db,
    settings: storage.settings,
    conversations: storage.conversations,
    customThemes: storage.customThemes,
    redactor: security.redactor,
    vault: security.vault,
    registry: providers.registry,
    integrations: providers.integrations,
    accounts: providers.accounts,
    router: providers.router,
    imageGeneration: providers.imageGeneration,
    voiceTranscription: providers.voiceTranscription,
    transport: providerRuntime.transport,
    catalog: providerRuntime.catalog,
    resolveAccount: providerRuntime.resolveAccount,
    conversation,
    resumeConversation,
    createCosmewClient,
    validateAccount: providerRuntime.validateAccount,
    discoverModels: providerRuntime.discoverModels,
    hostConfig: providers.hostConfig,
    addHostProvider: hostSync.addHostProvider,
    removeProvider: hostSync.removeProvider,
    quickConnectProvider: providerRuntime.quickConnectProvider,
    hostConfigDiagnostics: () => hostSync.getHostLoaded().diagnostics,
    /** Hoàn tất khi thông tin xác thực của các tài khoản đã di chuyển xong được xóa. */
    migrationCleanup,
    takeStartupNotices,
    mcpManager: extensions.mcpManager,
    pluginManager: extensions.pluginManager,
    connectMcp: (signal?: AbortSignal) => extensions.mcpManager.connect(signal),
    shutdownCommands,
  };
}

export type Application = ReturnType<typeof startup>;
