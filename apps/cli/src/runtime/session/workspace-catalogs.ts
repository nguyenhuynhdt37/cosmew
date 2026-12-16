import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {permissionRuleDecision, type Account} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
import type {Conversation} from '@cosmew/core';
import {isBuiltinAgentName} from '@cosmew/agents';
import type {AccountManager, ModelCatalog, ProviderRegistry} from '@cosmew/models';
import {
  FileLessons,
  FileMemories,
  SqliteConversations,
  type SqliteSettings,
  type openPrivateDatabase,
} from '@cosmew/persistence';
import type {CosmewClient} from '@cosmew/sdk';
import {evaluateRead, terminalText, type Redactor} from '@cosmew/security';
import type {CommandRuntime} from '@cosmew/tools';
import {AgentDefinitionCatalog, SkillCatalog, type WorkspaceRoot} from '@cosmew/workspace';
import type {HostConfigStore} from '../../config/host-config-store';
import type {FileAppearanceStore} from '../../config/user-settings';
import type {CommandRuntimes} from '../../permissions/commands';
import type {PluginManager} from '../../plugins/manager/main';
import type {BackgroundTasks} from '../background-tasks';
import {createWorkspaceCommandSubsystem} from './workspace-commands';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;

export interface WorkspaceCatalogsDeps {
  db: PersistenceDb;
  settings: SqliteSettings;
  appearanceStore: FileAppearanceStore;
  hostConfig: HostConfigStore;
  hostLoadedNow: ReturnType<HostConfigStore['load']>;
  pluginManager: PluginManager;
  pluginReloadListeners: Set<() => void>;
  canonicalWorkspace: string;
  stateDirectory: string;
  workspaceTree: () => WorkspaceRoot;
  redactor: Redactor;
  toolsEnabled: () => boolean;
  getClient: () => CosmewClient | undefined;
  activeConversations: Map<string, Conversation>;
  getCurrentTurnConversation: () => Conversation | undefined;
  conversations: SqliteConversations;
  backgroundTaskRegistries: Set<BackgroundTasks>;
  commandRuntimes: CommandRuntimes;
  runtimeWarmupAbort: AbortController;
  runtimeWarmups: Set<Promise<void>>;
  languageServerManagers: Set<LspManager>;
  catalog: (account: Account) => ModelCatalog;
  accounts: AccountManager;
  registry?: ProviderRegistry;
  services: {
    memoriesHome?: string;
    skillsHome?: string;
    commands?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
  };
}

/** Memory người dùng nằm trong `~/.cosmew`. Thư mục cũ được di chuyển khi khởi động state, không xử lý ở đây. */
export function resolveUserStateRoot(home: string): string {
  let root: string;
  try {
    root = realpathSync.native(resolve(home));
  } catch {
    root = resolve(home);
  }
  return join(root, '.cosmew');
}

export function canonicalWorkspacePath(path: string): string {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
}

function isCatalogPathReadable(
  deps: Pick<WorkspaceCatalogsDeps, 'stateDirectory' | 'getClient'>,
  trustedUserRoots: ReadonlyArray<{relativePrefix: string; stateSubdir: string}>,
  relative: string,
  absolute: string,
): boolean {
  const isTrustedStateRoot = trustedUserRoots.some(
    entry =>
      relative.startsWith(entry.relativePrefix) &&
      absolute.startsWith(join(deps.stateDirectory, entry.stateSubdir) + '/'),
  );
  const readEffect = evaluateRead(relative, absolute, {
    stateDirectory: isTrustedStateRoot ? undefined : deps.stateDirectory,
  }).effect;
  if (readEffect !== 'allow') return false;
  const rule = permissionRuleDecision(deps.getClient()?.permissionRules(), {tool: 'Read', target: relative});
  return rule !== 'ask' && rule !== 'deny';
}

function createMemorySubsystems(deps: WorkspaceCatalogsDeps, memoriesEnabled: boolean) {
  const resolvedUserHome = () => process.env.HOME || homedir();
  const memoryStateRoot = () => resolveUserStateRoot(deps.services.memoriesHome ?? resolvedUserHome());
  let lessonStore: FileLessons | undefined;
  const lessons = () =>
    (lessonStore ??= new FileLessons(
      memoryStateRoot(),
      deps.canonicalWorkspace,
      deps.appearanceStore.readLessonComplianceStreak(),
    ));
  const lessonsEnabled = () => {
    const client = deps.getClient();
    return (
      deps.toolsEnabled() &&
      memoriesEnabled &&
      client?.mode() === 'chat' &&
      client.permissionMode() !== 'plan' &&
      deps.appearanceStore.readPreferences().learnFromMistakes !== false
    );
  };
  let memoryStore: FileMemories | undefined;
  const memories = () =>
    (memoryStore ??= new FileMemories(
      memoryStateRoot(),
      deps.workspaceTree().root,
      text => terminalText(deps.redactor.text(text)),
      {maxUnusedDays: deps.hostLoadedNow.memoryMaxUnusedDays},
    ));
  const memoriesToolPort = memoriesEnabled
    ? {
        get directory() {
          return memories().directory;
        },
        list: () => memories().list(),
        read: (name: string) => memories().read(name),
        write: (entry: Parameters<FileMemories['write']>[0]) => memories().write(entry),
        delete: (name: string) => memories().delete(name),
        context: () => memories().context(),
      }
    : undefined;
  return {lessons, lessonsEnabled, memories, memoriesToolPort, hasMemoryStore: () => Boolean(memoryStore)};
}

function createCatalogLoaders(deps: WorkspaceCatalogsDeps) {
  const resolvedUserHome = () => process.env.HOME || homedir();
  const skillTrustedRoots = [
    {relativePrefix: '~/.cosmew/skills/', stateSubdir: 'skills'},
    {relativePrefix: '~/.cosmew/commands/', stateSubdir: 'commands'},
    {relativePrefix: 'plugin:', stateSubdir: 'plugins'},
  ];
  const agentTrustedRoots = [
    {relativePrefix: '~/.cosmew/agents/', stateSubdir: 'agents'},
    {relativePrefix: 'plugin:', stateSubdir: 'plugins'},
  ];

  let skillCatalog: SkillCatalog | undefined;
  const skills = () =>
    (skillCatalog ??= new SkillCatalog({
      workspace: deps.workspaceTree(),
      home: deps.services.skillsHome ?? resolvedUserHome(),
      overrides: () => deps.settings.read().projectSkillOverrides?.[deps.canonicalWorkspace] ?? {},
      extraSkillRoots: () => deps.pluginManager.activeSkillRoots(),
      extraCommandRoots: () => deps.pluginManager.activeCommandRoots(),
      canRead: (relative, absolute) => isCatalogPathReadable(deps, skillTrustedRoots, relative, absolute),
    }));

  let agentCatalog: AgentDefinitionCatalog | undefined;
  const agentDefinitions = () =>
    (agentCatalog ??= new AgentDefinitionCatalog({
      workspace: deps.workspaceTree(),
      home: deps.services.skillsHome ?? resolvedUserHome(),
      reserved: isBuiltinAgentName,
      extraRoots: () => deps.pluginManager.activeAgentRoots(),
      canRead: (relative, absolute) => isCatalogPathReadable(deps, agentTrustedRoots, relative, absolute),
    }));

  const reloadCatalogs = () => {
    skillCatalog?.reload();
    agentCatalog?.reload();
  };
  deps.pluginReloadListeners.add(reloadCatalogs);

  return {
    skills,
    hasSkillCatalog: () => Boolean(skillCatalog),
    agentDefinitions,
    hasAgentCatalog: () => Boolean(agentCatalog),
    reloadCatalogs,
  };
}

function createModelConfigHelpers(deps: WorkspaceCatalogsDeps) {
  const currentAgentsConfig = () => {
    const fresh = deps.hostConfig.load();
    return fresh.usable ? fresh.agents : deps.hostLoadedNow.agents;
  };
  const currentModelRouting = () => {
    const fresh = deps.hostConfig.load();
    return fresh.usable ? fresh.modelRouting : deps.hostLoadedNow.modelRouting;
  };
  const availableSubagentModels = (accountId: string): string[] => {
    try {
      const account = deps.accounts.get(accountId);
      const provider = deps.registry
        ? deps.registry.get(account.providerId)
        : deps.settings.read().providers.find(p => p.id === account.providerId);
      const includeConfigured = provider?.source === 'config';
      return deps
        .catalog(account)
        .cached(includeConfigured)
        .map(m => m.id);
    } catch {
      return [];
    }
  };
  return {currentAgentsConfig, currentModelRouting, availableSubagentModels};
}

export function createWorkspaceCatalogs(deps: WorkspaceCatalogsDeps) {
  const memoriesEnabled = process.env.COSMEW_MEMORY !== '0' && deps.hostLoadedNow.memoriesEnabled;
  const memoriesAutoExtract = memoriesEnabled && deps.hostLoadedNow.memoriesAutoExtract;
  const formatterConfig = () => ({
    enabled: deps.hostLoadedNow.formatterEnabled,
    overrides: deps.hostLoadedNow.formatterOverrides,
    autoFormat: () => deps.appearanceStore.readPreferences().autoFormat,
    commandPolicy: (target: string, segments: string[]) => {
      const rules = deps.getClient()?.permissionRules();
      const verdict = permissionRuleDecision(rules, {tool: 'Bash', target, segments});
      return verdict === 'deny' || verdict === 'ask'
        ? verdict
        : permissionRuleDecision(rules, {tool: 'Bash', target, segments: [target]});
    },
  });
  const resolveRootConversation = (): Conversation | undefined => {
    const activeTurn = deps.getCurrentTurnConversation();
    if (activeTurn) return activeTurn;
    const activeId = deps.getClient()?.activeSession()?.id;
    if (activeId && deps.activeConversations.has(activeId)) return deps.activeConversations.get(activeId);
    return (
      [...deps.activeConversations.values()].find(c => c.activeTurnId() !== undefined) ??
      [...deps.activeConversations.values()].at(-1)
    );
  };

  const memorySubsystems = createMemorySubsystems(deps, memoriesEnabled);
  const catalogLoaders = createCatalogLoaders(deps);
  const commandSubsystem = createWorkspaceCommandSubsystem(deps, catalogLoaders.skills, resolveRootConversation);
  const modelConfigHelpers = createModelConfigHelpers(deps);

  return {
    memoriesEnabled,
    memoriesAutoExtract,
    formatterConfig,
    ...memorySubsystems,
    ...catalogLoaders,
    resolveRootConversation,
    ...commandSubsystem,
    ...modelConfigHelpers,
  };
}

export type WorkspaceCatalogs = ReturnType<typeof createWorkspaceCatalogs>;
