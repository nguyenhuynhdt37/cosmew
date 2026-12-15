import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {CosmewError, permissionRuleDecision, type Account} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
import type {Conversation} from '@cosmew/core';
import {isBuiltinAgentName} from '@cosmew/agents';
import type {AccountManager, ModelCatalog, ProviderRegistry} from '@cosmew/models';
import {
  FileLessons,
  FileMemories,
  SqliteBackgroundTaskHistory,
  SqliteConversations,
  type SqliteSettings,
  type openPrivateDatabase,
} from '@cosmew/persistence';
import type {CosmewClient} from '@cosmew/sdk';
import {evaluateRead, terminalText, type Redactor} from '@cosmew/security';
import {NativeCommandRuntime, UnsupportedRuntime, type CommandRuntime, type RuntimeAvailability} from '@cosmew/tools';
import {AgentDefinitionCatalog, SkillCatalog, type WorkspaceRoot} from '@cosmew/workspace';
import {createWorkspaceLanguageServers} from '../../bootstrap/dispatcher-factory';
import type {HostConfigStore} from '../../config/host-config-store';
import type {FileAppearanceStore} from '../../config/user-settings';
import {CommandRuntimes, createCommandRuntime} from '../../permissions/commands';
import type {PluginManager} from '../../plugins/manager/main';
import {BackgroundTasks} from '../background-tasks';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;

/** User memories live in `~/.cosmew`. Legacy directories are moved by state startup, not here. */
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

export function createWorkspaceCatalogs(deps: {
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
}) {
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

  let skillCatalog: SkillCatalog | undefined;
  const skills = () =>
    (skillCatalog ??= new SkillCatalog({
      workspace: deps.workspaceTree(),
      home: deps.services.skillsHome ?? resolvedUserHome(),
      overrides: () => deps.settings.read().projectSkillOverrides?.[deps.canonicalWorkspace] ?? {},
      extraSkillRoots: () => deps.pluginManager.activeSkillRoots(),
      extraCommandRoots: () => deps.pluginManager.activeCommandRoots(),
      canRead: (relative, absolute) =>
        evaluateRead(relative, absolute, {
          stateDirectory:
            (relative.startsWith('~/.cosmew/skills/') &&
              absolute.startsWith(join(deps.stateDirectory, 'skills') + '/')) ||
            (relative.startsWith('~/.cosmew/commands/') &&
              absolute.startsWith(join(deps.stateDirectory, 'commands') + '/')) ||
            (relative.startsWith('plugin:') && absolute.startsWith(join(deps.stateDirectory, 'plugins') + '/'))
              ? undefined
              : deps.stateDirectory,
        }).effect === 'allow' &&
        !['ask', 'deny'].includes(
          permissionRuleDecision(deps.getClient()?.permissionRules(), {tool: 'Read', target: relative}) ?? '',
        ),
    }));
  let agentCatalog: AgentDefinitionCatalog | undefined;
  const agentDefinitions = () =>
    (agentCatalog ??= new AgentDefinitionCatalog({
      workspace: deps.workspaceTree(),
      home: deps.services.skillsHome ?? resolvedUserHome(),
      reserved: isBuiltinAgentName,
      extraRoots: () => deps.pluginManager.activeAgentRoots(),
      canRead: (relative, absolute) =>
        evaluateRead(relative, absolute, {
          stateDirectory:
            (relative.startsWith('~/.cosmew/agents/') &&
              absolute.startsWith(join(deps.stateDirectory, 'agents') + '/')) ||
            (relative.startsWith('plugin:') && absolute.startsWith(join(deps.stateDirectory, 'plugins') + '/'))
              ? undefined
              : deps.stateDirectory,
        }).effect === 'allow' &&
        !['ask', 'deny'].includes(
          permissionRuleDecision(deps.getClient()?.permissionRules(), {tool: 'Read', target: relative}) ?? '',
        ),
    }));
  const reloadCatalogs = () => {
    skillCatalog?.reload();
    agentCatalog?.reload();
  };
  deps.pluginReloadListeners.add(reloadCatalogs);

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
  const backgroundTasks = new BackgroundTasks({
    history: new SqliteBackgroundTaskHistory(deps.db, text => terminalText(deps.redactor.text(text))),
    runtime: () => commands(),
    currentSession: () => deps.getClient()?.activeSession()?.id ?? resolveRootConversation()?.id,
    redact: text => terminalText(deps.redactor.text(text)),
    deliver: (parentSessionId, text) => {
      const outcome = deps.activeConversations.get(parentSessionId)?.steer(text, undefined, {preempt: false});
      if (outcome?.accepted) return 'steered';
      deps.conversations.enqueueNextTurn(parentSessionId, text);
      return 'queued';
    },
  });
  deps.backgroundTaskRegistries.add(backgroundTasks);

  let commandRuntime: CommandRuntime | undefined;
  const commands = () => {
    if (deps.commandRuntimes.closed) throw new CosmewError('CANCELLED');
    if (!commandRuntime) {
      commandRuntime = deps.services.commands
        ? deps.services.commands(deps.workspaceTree().root, deps.stateDirectory)
        : createCommandRuntime(deps.workspaceTree().root, deps.stateDirectory, process.env, {
            loadSkillDirectories: () => ({
              skillDirectories: skills().scriptDirectories(),
              readOnlySkillDirectories: skills().userDirectories(),
            }),
          });
      deps.commandRuntimes.add(commandRuntime);
      const observedRuntime = commandRuntime;
      commandRuntime.observeBackgroundTasks?.(event => backgroundTasks.accept(event, observedRuntime));
    }
    return commandRuntime;
  };
  let runtimeWarmup: Promise<void> | undefined;
  let runtimeReport: RuntimeAvailability | undefined;
  const warmCommandRuntime = () => {
    const signal = deps.runtimeWarmupAbort.signal;
    if (runtimeWarmup || signal.aborted) return;
    const task = Promise.resolve()
      .then(() => {
        if (signal.aborted || !deps.toolsEnabled()) return undefined;
        const runtime = commands();
        if (runtime instanceof NativeCommandRuntime) return runtime.warmAvailability(signal);
        if (runtime instanceof UnsupportedRuntime) return runtime.availability();
        return {ok: false, reason: 'Runtime details unavailable.'} satisfies RuntimeAvailability;
      })
      .catch((): RuntimeAvailability => ({ok: false, reason: 'Command runtime inspection failed.'}))
      .then(result => {
        deps.runtimeWarmups.delete(task);
        runtimeWarmup = undefined;
        if (!result || signal.aborted) return;
        runtimeReport = result;
        const client = deps.getClient();
        if (deps.toolsEnabled() && client)
          client.emitReactiveEvent(client.currentReactiveEvent().kind, 'state-changed');
      });
    runtimeWarmup = task;
    deps.runtimeWarmups.add(task);
  };

  let codeIntel: LspManager | undefined;
  const languageServers = () =>
    (codeIntel ??= createWorkspaceLanguageServers({
      workspace: deps.workspaceTree(),
      stateDirectory: deps.stateDirectory,
      lspServers: deps.hostLoadedNow.lspServers,
      permissionRules: () => deps.getClient()?.permissionRules(),
      runtimeProvider: commands,
      commandRuntimesClosed: () => deps.commandRuntimes.closed,
      trackManager: manager => deps.languageServerManagers.add(manager),
    }));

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

  return {
    memoriesEnabled,
    memoriesAutoExtract,
    formatterConfig,
    lessons,
    lessonsEnabled,
    memories,
    memoriesToolPort,
    hasMemoryStore: () => Boolean(memoryStore),
    skills,
    hasSkillCatalog: () => Boolean(skillCatalog),
    agentDefinitions,
    hasAgentCatalog: () => Boolean(agentCatalog),
    reloadCatalogs,
    resolveRootConversation,
    backgroundTasks,
    commands,
    warmCommandRuntime,
    getCommandRuntime: () => commandRuntime,
    getRuntimeReport: () => runtimeReport,
    languageServers,
    currentAgentsConfig,
    currentModelRouting,
    availableSubagentModels,
  };
}

export type WorkspaceCatalogs = ReturnType<typeof createWorkspaceCatalogs>;
