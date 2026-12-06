import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  CosmewError,
  GOAL_LIMITS,
  goalStartSpecSchema,
  permissionRuleDecision,
  readOptimizationFlags,
  type Account,
  type CommandOutputChunk,
  type GoalView,
  type HookPort,
  type HookSessionStartSource,
  type Message,
  type ModelInfo,
  type PermissionMode,
  type PermissionSettingsPort,
  type PlanState,
  type ProjectContextOptions,
  type Selection,
  type SessionRecord,
  type SubagentEvent,
  type SubagentNotice,
  type ToolPort,
  type TurnBudget,
  type VerificationSnapshot,
} from '@cosmew/contracts';
import {buildServerSpecs, type LspManager} from '@cosmew/code-intel';
import {Conversation, GoalRunner, SessionScheduler, estimateInitialContext, learnFromUserShell} from '@cosmew/core';
import {BatchRunner, SubagentManager, isBuiltinAgentName} from '@cosmew/agents';
import type {McpHub} from '@cosmew/mcp';
import {
  AccountManager,
  IntegrationRegistry,
  ModelCatalog,
  ModelRouter,
  ProviderRegistry,
  providerPresets,
  type HostProviderEntry,
} from '@cosmew/models';
import {
  FileCustomThemeStore,
  FileLessons,
  FileMemories,
  SqliteAccountVerifications,
  SqliteBackgroundTaskHistory,
  SqliteConversations,
  type CheckpointStore,
  type SqliteSettings,
  type openPrivateDatabase,
} from '@cosmew/persistence';
import type {AccountVerificationFailure, CosmewBackendPorts, CosmewClient, FetchCustomModelsInput} from '@cosmew/sdk';
import {
  OpenRouterPKCE,
  evaluateRead,
  terminalText,
  validateEndpoint,
  type Redactor,
  type SessionGrants,
} from '@cosmew/security';
import {
  NativeCommandRuntime,
  UnsupportedRuntime,
  sandboxDependencies,
  validateImageAttachment,
  type CommandRuntime,
  type HookExecutor,
  type RuntimeAvailability,
  type SandboxConfig,
  type ToolDispatcher,
} from '@cosmew/tools';
import {AgentDefinitionCatalog, SkillCatalog, createWorkspaceFingerprint, type WorkspaceRoot} from '@cosmew/workspace';
import {ChatGPTOAuth, openExternalURL} from '../subscriptions/chatgpt-oauth';
import {grantLabel} from './approvals';
import {BackgroundTasks} from './background-tasks';
import {CommandRuntimes, createCommandRuntime} from './commands';
import {createWorkspaceLanguageServers} from './dispatcher-factory';
import type {HostConfigStore} from './host-config';
import type {McpManager} from './mcp-manager';
import type {FilePermissionSettings} from './permission-settings';
import type {PluginManager} from './plugin-manager';
import {committedMessages} from './ephemeral-tasks';
import type {createProjectInstructionsRuntime} from './project-instructions';
import type {createHistoryController, createWorkspaceDiffTracker} from './rewind-and-diff';
import type {ConversationWiring} from './subagent-runtime';
import type {FileAppearanceStore} from './user-settings';
import {runUserShellCommand} from './user-shell';
import {sessionVerification} from './verification-session';
import {scanWorkspaceFiles} from './workspace-info';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
type ProjectInstructionsRuntime = ReturnType<typeof createProjectInstructionsRuntime>;
type WorkspaceDiffTracker = ReturnType<typeof createWorkspaceDiffTracker>;
type HistoryController = ReturnType<typeof createHistoryController>;
export type WorkspaceCatalogs = ReturnType<typeof createWorkspaceCatalogs>;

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

  let fingerprint: ReturnType<typeof createWorkspaceFingerprint> | undefined;
  const workspaceFingerprint = () => (fingerprint ??= createWorkspaceFingerprint(deps.workspaceTree().root));

  const currentAgentsConfig = () => {
    const fresh = deps.hostConfig.load();
    return fresh.usable ? fresh.agents : deps.hostLoadedNow.agents;
  };
  const availableSubagentModels = (accountId: string): string[] => {
    try {
      return deps
        .catalog(deps.accounts.get(accountId))
        .cached()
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
    workspaceFingerprint,
    currentAgentsConfig,
    availableSubagentModels,
  };
}

export function buildTerminalRuntimeReport(deps: {
  sandboxConfig: SandboxConfig;
  runtime: CommandRuntime | undefined;
  runtimeReport: RuntimeAvailability | undefined;
  warmCommandRuntime: () => void;
}) {
  const {sandboxConfig: config, runtime, runtimeReport} = deps;
  const availability =
    runtime instanceof NativeCommandRuntime
      ? (runtime.knownAvailability() ?? runtimeReport)
      : runtime instanceof UnsupportedRuntime
        ? runtime.availability()
        : runtimeReport;
  if (!availability) deps.warmCommandRuntime();
  return {
    label: runtime?.label ?? 'Command runtime',
    available: availability?.ok ?? false,
    ...(!availability?.ok ? {reason: availability?.reason ?? 'Checking command runtime…'} : {}),
    sandbox:
      availability?.ok === false
        ? ('unavailable' as const)
        : config.enabled
          ? ('enabled' as const)
          : ('disabled' as const),
    unsandboxedAllowed: config.allowUnsandboxed,
    limitations: [
      ...(!config.enabled ? ['sandbox.enabled is false: commands run WITHOUT the OS sandbox and with network.'] : []),
      ...(runtime?.id.startsWith('native-macos')
        ? [
            'Detached setsid descendants may survive; termination can be unconfirmed.',
            'Secret files inside the project are readable unless COSMEW_SANDBOX_HIDE_SECRETS=1.',
          ]
        : runtime?.id.startsWith('native-linux')
          ? [
              'Linux bubblewrap has not received live platform acceptance.',
              'On Linux sandboxed commands have no network (no bridge to the proxy yet).',
            ]
          : []),
    ],
  };
}

export function buildRuntimeDiagnostics(deps: {
  permissionSettings: FilePermissionSettings;
  permissionMode: PermissionMode;
  hookExecutor: HookExecutor;
  pluginManager: PluginManager;
  lspServers: Parameters<typeof buildServerSpecs>[0];
  mcpHub: McpHub;
}): string[] {
  const permSnap = deps.permissionSettings.snapshot();
  const hooksSnap = deps.hookExecutor.snapshot();
  const untrustedHooks = hooksSnap.untrustedPendingCount ?? permSnap.untrustedHooksCount ?? 0;
  const permWarnings: string[] = [];
  if (permSnap.pendingTrust.length > 0) permWarnings.push(`${permSnap.pendingTrust.length} pending trust`);
  if (untrustedHooks > 0) permWarnings.push(`${untrustedHooks} untrusted hook(s)`);
  const sandboxLine = `Sandbox & permissions: mode=${deps.permissionMode}, sandbox=${permSnap.sandbox.enabled ? 'enabled' : 'disabled'}, additionalDirectories=${permSnap.additionalDirectories.length}${permWarnings.length ? ` (warning: ${permWarnings.join(', ')})` : ''}`;

  const pluginSnap = deps.pluginManager.snapshot();
  const installedPlugins = pluginSnap.plugins.length;
  const enabledPlugins = pluginSnap.plugins.filter(plugin => plugin.enabled).length;
  const lspCount = buildServerSpecs(deps.lspServers).length;
  const extensionsLine = `Extensions: plugins=${installedPlugins} installed (${enabledPlugins} enabled, ${pluginSnap.untrustedCount} awaiting trust), hooks=${hooksSnap.hooks.length} active${hooksSnap.enabled === false ? ' (disabled in plan mode)' : ''}, LSP=${lspCount} configured`;

  const mcpSnap = deps.mcpHub.snapshot();
  const stateCounts = new Map<string, number>();
  for (const server of mcpSnap.servers) {
    stateCounts.set(server.state, (stateCounts.get(server.state) ?? 0) + 1);
  }
  const summary =
    stateCounts.size > 0 ? [...stateCounts.entries()].map(([state, count]) => `${count} ${state}`).join(', ') : 'none';
  const problemsNote = mcpSnap.problems.length ? `; problems: ${mcpSnap.problems.join('; ')}` : '';
  const mcpLine = `MCP: ${mcpSnap.servers.length} server(s) (${summary})${problemsNote}`;

  return [sandboxLine, extensionsLine, mcpLine];
}

export function createSessionLifecycleHelpers(deps: {
  db: PersistenceDb;
  canonicalWorkspace: string;
  conversations: SqliteConversations;
  checkpointStore: CheckpointStore;
  redactor: Redactor;
  toolPort: ToolPort;
  activeConversations: Map<string, Conversation>;
  workspaceTurns: Map<string, number>;
  historyTransitions: Set<string>;
  toolsEnabled: () => boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  getDispatcher: () => ToolDispatcher | undefined;
  getCurrentTurnConversation: () => Conversation | undefined;
  setCurrentTurnConversation: (conv: Conversation | undefined) => void;
  setActiveCheckpoint: (id: string | undefined) => void;
  markDiscoveryReady: () => void;
  activeSessionId: () => string | undefined;
  assertSessionWorkspace: (id: string) => void;
  captureSessionSnapshot: (sessionId: string) => void;
  ensureTurnSnapshot: (sessionId: string, stored: SessionRecord | undefined) => void;
  persistTurnSnapshot: (checkpoint: string, sessionId: string) => void;
  restoreSavedSnapshot: (sessionId: string) => void;
  createConversationForSelection: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
  wiring: ConversationWiring;
}) {
  const openConversation = (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    sessionStartSource?: HookSessionStartSource,
  ) => {
    const conv = deps.createConversationForSelection(selection, existing, {
      ...deps.wiring,
      ...(sessionStartSource ? {sessionStartSource} : {}),
    });
    if (!existing) {
      deps.conversations.bindWorkspace(conv.id, deps.canonicalWorkspace);
      deps.captureSessionSnapshot(conv.id);
    } else {
      deps.restoreSavedSnapshot(conv.id);
    }
    const dispatcher = deps.getDispatcher();
    if (dispatcher && !deps.getCurrentTurnConversation()) {
      dispatcher.hydrateSessionMessages(existing?.messages ?? [], {clear: true});
    }
    deps.activeConversations.delete(conv.id);
    deps.activeConversations.set(conv.id, conv);
    if (deps.activeConversations.size > 8) {
      const currentSessionId = deps.activeSessionId();
      for (const [candidateId, candidate] of deps.activeConversations) {
        if (deps.activeConversations.size <= 8) break;
        if (candidateId !== conv.id && candidateId !== currentSessionId && !candidate.activeTurnId()) {
          deps.activeConversations.delete(candidateId);
        }
      }
    }
    return conv;
  };

  const openStoredConversation = (id: string) => {
    deps.assertSessionWorkspace(id);
    const record = deps.conversations.get(id);
    if (!record) throw new CosmewError('NOT_FOUND');
    const messages = committedMessages(record);
    return {conv: openConversation(record.selection, {id: record.id, messages}), record, messages};
  };

  const runShellCommand: NonNullable<CosmewBackendPorts['runShellCommand']> = async (
    command: string,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    context?: {sessionId: string; callId: string},
  ) => {
    if (!context) throw new CosmewError('INVALID_INPUT');
    if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
    deps.checkpointStore.assertNoLiveRestore(deps.canonicalWorkspace);
    deps.assertSessionWorkspace(context.sessionId);
    const stored = deps.conversations.get(context.sessionId);
    if (!stored) throw new CosmewError('NOT_FOUND');
    try {
      const store = new SqliteConversations(deps.db, value => deps.redactor.text(value), deps.canonicalWorkspace);
      const result = await runUserShellCommand({
        store,
        sessionId: stored.id,
        selection: stored.selection,
        callId: context.callId,
        command,
        signal,
        onOutput,
        invoke: (call, commandSignal, output) => deps.toolPort.invoke(call, commandSignal, output),
      });
      try {
        if (deps.lessonsEnabled()) {
          const learnedLesson = learnFromUserShell(deps.lessons(), stored.id, store.recover(stored.id));
          if (learnedLesson) return {...result, learnedLesson};
        }
      } catch {
        // The shell result is independently committed and remains authoritative.
      }
      return result;
    } finally {
      deps.activeConversations.delete(stored.id);
    }
  };

  const sendTurn: CosmewBackendPorts['sendTurn'] = async function* (
    sessionId,
    content,
    signal,
    maxOutputTokens,
    maxEstimatedCostUSD,
    reasoningEffort,
    queuedInputId,
    attachments,
    fastMode,
  ) {
    if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
    deps.markDiscoveryReady();
    const previousTurnConversation = deps.getCurrentTurnConversation();
    deps.workspaceTurns.set(deps.canonicalWorkspace, (deps.workspaceTurns.get(deps.canonicalWorkspace) ?? 0) + 1);
    try {
      deps.checkpointStore.clearRedo(deps.canonicalWorkspace);
      const stored = deps.conversations.get(sessionId);
      const conv = deps.activeConversations.get(sessionId) ?? openStoredConversation(sessionId).conv;
      deps.ensureTurnSnapshot(sessionId, stored);
      const checkpoint = deps.checkpointStore.begin(
        sessionId,
        deps.canonicalWorkspace,
        content,
        stored ? committedMessages(stored) : [],
        stored?.revision ?? 0,
      );
      deps.setActiveCheckpoint(checkpoint);
      deps.persistTurnSnapshot(checkpoint, sessionId);
      deps.setCurrentTurnConversation(conv);
      for await (const event of conv.send(
        content,
        signal,
        maxOutputTokens,
        maxEstimatedCostUSD,
        reasoningEffort,
        queuedInputId,
        attachments,
        fastMode,
      )) {
        if (event.type === 'completed') {
          try {
            deps.checkpointStore.complete(checkpoint);
          } catch {
            // The committed journal receipt independently proves completion after a storage failure.
          }
        }
        yield event;
      }
    } finally {
      const remaining = (deps.workspaceTurns.get(deps.canonicalWorkspace) ?? 1) - 1;
      if (remaining) deps.workspaceTurns.set(deps.canonicalWorkspace, remaining);
      else deps.workspaceTurns.delete(deps.canonicalWorkspace);
      deps.setActiveCheckpoint(undefined);
      deps.setCurrentTurnConversation(previousTurnConversation);
    }
  };

  return {openConversation, openStoredConversation, runShellCommand, sendTurn};
}

export function createConversationWiring(deps: {
  canonicalWorkspace: string;
  workspaceRoot: string;
  toolPort: ToolPort;
  skillPort: ProjectInstructionsRuntime['skillPort'];
  projectContext: ProjectInstructionsRuntime['projectContext'];
  memoriesEnabled: boolean;
  lessons: () => FileLessons;
  lessonsEnabled: () => boolean;
  memories: () => FileMemories;
  toolsEnabled: () => boolean;
  redactor: Redactor;
  rootSubagents: SubagentManager;
  activeHooks: HookPort;
  appearanceStore: FileAppearanceStore;
  getClient: () => CosmewClient | undefined;
  execOptions?: {onFirstModelFailure: (failure: AccountVerificationFailure) => CosmewError | undefined};
  setFirstExecModelError: (error: CosmewError | undefined) => void;
  getFirstExecModelError: () => CosmewError | undefined;
}): ConversationWiring {
  let modelStreamOpened = false;
  return {
    observeModelStream:
      deps.execOptions &&
      (() => {
        const currentError = deps.getFirstExecModelError();
        if (currentError) throw currentError;
        if (modelStreamOpened) return;
        modelStreamOpened = true;
        return failure => {
          deps.setFirstExecModelError(deps.execOptions!.onFirstModelFailure(failure));
        };
      }),
    historyWorkspace: deps.canonicalWorkspace,
    tools: deps.toolPort,
    skills: deps.skillPort,
    lessons: deps.memoriesEnabled ? () => (deps.lessonsEnabled() ? deps.lessons() : undefined) : undefined,
    memories: deps.memoriesEnabled
      ? {
          context: () => {
            if (!deps.toolsEnabled()) return '';
            try {
              return deps.memories().context();
            } catch {
              return 'Memories (untrusted project context): storage unavailable; no memories loaded.';
            }
          },
        }
      : undefined,
    workspaceRoot: resolve(deps.workspaceRoot),
    projectContext: deps.projectContext,
    contextNotes: () => {
      if (!deps.toolsEnabled()) return [];
      const notes: string[] = [];
      const catalogNote = deps.rootSubagents.catalogInstructions();
      if (catalogNote) notes.push(catalogNote);
      const client = deps.getClient();
      const proposal = client?.planProposal();
      if (
        client?.mode() === 'chat' &&
        client?.permissionMode() !== 'plan' &&
        proposal?.source === 'user' &&
        proposal.status === 'draft'
      ) {
        notes.push(
          `User-authored session plan (.md${proposal.path ? `, ${proposal.path}` : ''}; follow unless the user overrides it):\n` +
            deps.redactor.text(proposal.plan.slice(0, 8000)),
        );
      }
      return notes;
    },
    budget: () => deps.getClient()?.turnBudget(),
    verification: () => {
      const vSettings = deps.appearanceStore.readVerification();
      const snapshot = deps.getClient()?.verification();
      const maxCorrectionRounds = snapshot ? snapshot.options?.maxCorrectionRounds : vSettings.maxCorrectionRounds;
      return {
        mode: snapshot?.mode ?? vSettings.mode,
        ...(vSettings.budget ? {budget: vSettings.budget} : {}),
        ...(maxCorrectionRounds !== undefined ? {maxCorrectionRounds} : {}),
        qaSubagent: 'off',
        exploratory: false,
        independentReview: false,
      };
    },
    analysisOnly: () => ['plan', 'review'].includes(deps.getClient()?.mode() ?? 'chat'),
    hooks: deps.activeHooks,
    modeInstructions: () => {
      const client = deps.getClient();
      const inPlan = client?.mode() === 'plan' || (client?.permissionMode() === 'plan' && client?.mode() !== 'review');
      const modePrompt = inPlan
        ? 'Current session mode: PLAN. Inspect relevant files using read/search/code-intel tools without modifying the workspace. Draft or update the Markdown plan with write_plan when helpful, and when proposing an implementation plan in an interactive session call exit_plan_mode with a complete Markdown plan (objective, affected files, ordered steps, verification, and risks) so the user can review and approve it. For pure questions or non-interactive runs, return the structured plan directly.'
        : client?.mode() === 'review'
          ? 'Current session mode: REVIEW. Inspect the supplied repository diff and relevant files using read/search tools only. Do not execute commands or modify files. Report concrete correctness, security and regression findings with severity, file and line references, evidence and impact. Separate uncertainty from verified findings. If no actionable issues are supported by evidence, say so and list verification limits.'
          : '';
      const extra = client?.additionalInstructions() ?? '';
      return [modePrompt, extra].filter(Boolean).join('\n\n');
    },
  };
}

export function buildWorkspaceClientPorts(deps: {
  getClient: () => CosmewClient | undefined;
  workspaceRoot: string;
  canonicalWorkspace: string;
  redactor: Redactor;
  settings: SqliteSettings;
  appearanceStore: FileAppearanceStore;
  customThemes: FileCustomThemeStore;
  conversations: SqliteConversations;
  checkpointStore: CheckpointStore;
  accountVerifications: SqliteAccountVerifications;
  accounts: AccountManager;
  registry: ProviderRegistry;
  integrations: IntegrationRegistry;
  router: ModelRouter;
  oauth: OpenRouterPKCE;
  chatgpt: ChatGPTOAuth;
  grants: SessionGrants;
  workspaceTree: () => WorkspaceRoot;
  permissionSettings: FilePermissionSettings;
  syncMcpRoots: () => void;
  launchPermissionMode?: PermissionMode;
  skipAdvisoryMetadataOnSend: boolean;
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
    generateSessionTitle: NonNullable<CosmewBackendPorts['generateSessionTitle']>;
  };
  history: HistoryController;
  sessionHelpers: ReturnType<typeof createSessionLifecycleHelpers>;
  verificationSession: {
    checkFreshness: NonNullable<CosmewBackendPorts['checkVerificationFreshness']>;
    recheck: NonNullable<CosmewBackendPorts['recheckVerification']>;
  };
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
  activeConversations: Map<string, Conversation>;
  getCurrentTurnConversation: () => Conversation | undefined;
  historyTransitions: Set<string>;
  untrackedEffect: () => void;
  mcpHub: McpHub;
  mcpManager: McpManager;
  webSearch: {status: NonNullable<CosmewBackendPorts['searchMcpStatus']>};
  pluginManager: PluginManager;
  plans: Map<string, PlanState | null>;
  sandboxConfigNow: () => SandboxConfig;
  subagentNoticeListeners: Set<(notice: SubagentNotice) => void>;
  subagentEventListeners: Set<(notice: {parentSessionId: string; event: SubagentEvent}) => void>;
  withSession: <T>(id: string, action: () => T) => T;
  assertSessionWorkspace: (id: string) => void;
  assertSubagentWorkspace: (agentId: string) => void;
  catalog: (account: Account) => ModelCatalog;
  cachedModels: (account: Account) => ModelInfo[];
  cachedModel: (account: Account, modelId: string) => ModelInfo | undefined;
  modelTools: (account: Account, modelId: string, tools: ToolPort | undefined) => ToolPort | undefined;
  validateAccount: CosmewBackendPorts['validateAccount'];
  discoverModels: CosmewBackendPorts['discoverModels'];
  refreshModelMetadata: CosmewBackendPorts['refreshModelMetadata'];
  fetchAccountLimits: CosmewBackendPorts['fetchAccountLimits'];
  fetchCustomModels: (input: FetchCustomModelsInput, signal?: AbortSignal) => Promise<ModelInfo[]>;
  quickConnectProvider: CosmewBackendPorts['quickConnectProvider'];
  validateHostProvider: CosmewBackendPorts['validateHostProvider'];
  addHostProvider: (entry: HostProviderEntry) => import('@cosmew/contracts').Provider;
  updateHostProvider: (previousId: string, entry: HostProviderEntry) => import('@cosmew/contracts').Provider;
  removeProvider: (id: string) => void;
  getHostLoaded: () => ReturnType<HostConfigStore['load']>;
  createConversationForSelection: (
    selection: Selection,
    existing?: {id: string; messages: Message[]},
    wiring?: ConversationWiring,
  ) => Conversation;
}): CosmewBackendPorts {
  let discoveryTask: Promise<void> | undefined;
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
    pluginManager: deps.pluginManager,
    reloadCatalogs: deps.catalogs.reloadCatalogs,
    rootSubagents: deps.automation.rootSubagents,
    assertSubagentWorkspace: deps.assertSubagentWorkspace,
    toolPort: deps.toolPort,
    subagentNoticeListeners: deps.subagentNoticeListeners,
    subagentEventListeners: deps.subagentEventListeners,
  });

  return {
    mechanicalVerificationOnly: true,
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
    hooks: () => deps.automation.hookExecutor.snapshot(),
    onNotificationHook: event => {
      if (!deps.toolsEnabled()) return;
      void deps.automation.hookExecutor
        .run({
          event: 'Notification',
          sessionId: event.sessionId || deps.getClient()?.activeSession()?.id,
          turnId: deps.getClient()?.currentTurnId(),
          notificationType: event.notificationType,
          notificationTitle: event.title,
          notificationMessage: event.message,
        })
        .catch(() => undefined);
    },
    plugins: () => deps.pluginManager.snapshot(),
    ...automationAndMcp,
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
    listIntegrations: () => deps.integrations.list(),
    beginProviderAuth: async (providerId, _methodId, signal) => {
      const integration = deps.integrations.get(providerId);
      if (integration?.provider.auth === 'oauth') return deps.chatgpt.begin(signal);
      if (!integration?.methods.some(m => m.id === 'openrouter-oauth')) throw new CosmewError('UNSUPPORTED');
      return deps.oauth.begin();
    },
    completeProviderAuth: async (providerId, challengeId, code, signal) => {
      const integration = deps.integrations.get(providerId);
      if (!integration?.methods.some(m => m.id === 'openrouter-oauth')) throw new CosmewError('UNSUPPORTED');
      return deps.oauth.complete(challengeId, code, signal);
    },
    providerAuthProgress: id => {
      if (!deps.chatgpt.has(id)) throw new CosmewError('NOT_FOUND');
      return deps.chatgpt.progress(id);
    },
    completeOAuthSignIn: (_providerId, id, signal) => deps.chatgpt.complete(id, signal),
    cancelProviderAuth: async id => {
      deps.oauth.cancel(id);
      deps.chatgpt.cancel(id);
    },
    listProviders: () => deps.registry.list(),
    listProviderPresets: () => [...providerPresets],
    addProvider: p => {
      const provider = {...p, baseURL: validateEndpoint(p.baseURL)};
      return provider.source !== 'config' ? deps.registry.add(provider) : deps.addHostProvider({provider});
    },
    updateProvider: (previousId, p) =>
      deps.updateHostProvider(previousId, {
        provider: {...p, source: 'config' as const, baseURL: validateEndpoint(p.baseURL)},
      }),
    removeProvider: deps.removeProvider,
    fetchCustomModels: (input: FetchCustomModelsInput, signal?: AbortSignal) => deps.fetchCustomModels(input, signal),
    quickConnectProvider: deps.quickConnectProvider,
    validateHostProvider: deps.validateHostProvider,
    hostConfigDiagnostics: () =>
      deps.getHostLoaded().diagnostics.map(d => (d.providerId ? `${d.providerId}: ` : '') + d.message),
    runtimeDiagnostics: () =>
      buildRuntimeDiagnostics({
        permissionSettings: deps.permissionSettings,
        permissionMode: deps.getClient()?.permissionMode() ?? 'default',
        hookExecutor: deps.automation.hookExecutor,
        pluginManager: deps.pluginManager,
        lspServers: deps.getHostLoaded().lspServers,
        mcpHub: deps.mcpHub,
      }),
    listAccounts: () => deps.settings.read().accounts,
    getAccount: idOrAlias => deps.accounts.get(idOrAlias),
    addAccount: (providerId, alias, credential, secret) => {
      if (secret?.trim()) deps.redactor.register(secret.trim());
      return deps.accounts.add(providerId, alias, credential, secret);
    },
    reauthenticateAccount: (id, credential, secret) => {
      if (secret?.trim()) deps.redactor.register(secret.trim());
      return deps.accounts.reauthenticate(id, credential, secret);
    },
    useAccount: idOrAlias => deps.accounts.use(idOrAlias),
    renameAccount: (idOrAlias, newAlias) => {
      const target = deps.accounts.get(idOrAlias);
      deps.accounts.rename(target.id, newAlias);
      return deps.accounts.get(target.id);
    },
    logoutAccount: async (idOrAlias, remove) => {
      await deps.accounts.logout(deps.accounts.get(idOrAlias).id, remove);
    },
    validateAccount: deps.validateAccount,
    hasRecentAccountVerification: key => {
      try {
        return deps.accountVerifications.isFresh(key);
      } catch {
        return false;
      }
    },
    listQuotaSources: () => deps.conversations.listQuotaSources(deps.canonicalWorkspace),
    fetchAccountLimits: deps.fetchAccountLimits,
    discoverModels: deps.discoverModels,
    refreshModelMetadata: deps.refreshModelMetadata,
    skipAdvisoryMetadataOnSend: deps.skipAdvisoryMetadataOnSend,
    cachedModels: deps.cachedModels,
    addManualModel: (account, modelId) => deps.catalog(account).manual(modelId),
    selectModel: (account, model, project) => {
      if (deps.registry.get(account.providerId).models?.includes(model.id))
        deps.catalog(account).cacheConfiguredModels();
      return deps.router.select(account, model, project);
    },
    resolveSelection: project => {
      try {
        return deps.router.resolve(project);
      } catch {
        return null;
      }
    },
    listSessions: () =>
      readOptimizationFlags().runtime
        ? deps.conversations.listWithVerification(deps.canonicalWorkspace)
        : deps.conversations.list(deps.canonicalWorkspace).map(summary => {
            try {
              const verification = sessionVerification(deps.conversations.recover(summary.id));
              return verification ? {...summary, verification} : summary;
            } catch {
              return summary;
            }
          }),
    checkVerificationFreshness: deps.verificationSession.checkFreshness,
    recheckVerification: (input, signal) =>
      deps.withSession(input.sessionId, async () => {
        const result = await deps.verificationSession.recheck(input, signal);
        const verdictChanged =
          result.ran > 0 ||
          result.verdict.status !== input.verdict.status ||
          result.verdict.stopReason !== input.verdict.stopReason ||
          result.verdict.workspaceDigest !== input.verdict.workspaceDigest ||
          result.verdict.criteria.some((criterion, index) => {
            const prior = input.verdict.criteria[index];
            return (
              criterion.status !== prior?.status ||
              criterion.reason !== prior.reason ||
              criterion.oracles.some((oracle, oracleIndex) => oracle.status !== prior.oracles[oracleIndex]?.status)
            );
          });
        if (!signal?.aborted && verdictChanged) {
          try {
            deps.conversations.recordVerification(input.sessionId, result.verdict.turnId, result.verdict);
          } catch (error) {
            if (!(error instanceof CosmewError) || !['POLICY', 'NOT_FOUND'].includes(error.code)) throw error;
          }
        }
        return result;
      }),
    renameSession: (id, title) => {
      deps.assertSessionWorkspace(id);
      return deps.conversations.rename(id, title);
    },
    generateSessionTitle: deps.ephemeralTasks.generateSessionTitle,
    createCommandFile: (filename, content, signal) => {
      if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
      const body = content
        .replace(/\r\n/g, '\n')
        .replace(/\n$/, '')
        .split('\n')
        .map(line => `+${line}`)
        .join('\n');
      return deps.toolPort.invoke(
        {
          id: crypto.randomUUID(),
          name: 'apply_patch',
          input: {
            patch: `*** Begin Patch\n*** Add File: ${filename}\n${body}\n*** End Patch`,
            expected_files: {[filename]: null},
          },
        },
        signal,
      );
    },
    promptHistory: input => {
      if (input.scope === 'session' && input.sessionId) deps.assertSessionWorkspace(input.sessionId);
      return deps.conversations.promptHistory({...input, workspace: deps.canonicalWorkspace});
    },
    getSession: id => {
      if (deps.conversations.getSubagentSession(id)) deps.assertSubagentWorkspace(id);
      else if (deps.conversations.workspace(id) !== undefined) deps.assertSessionWorkspace(id);
      const record = deps.conversations.get(id);
      const verification = sessionVerification(record?.recovery);
      return record && verification ? {...record, verification} : record;
    },
    deleteSession: id => {
      if (deps.conversations.workspace(id) !== undefined) deps.assertSessionWorkspace(id);
      const existingConv = deps.activeConversations.get(id);
      if (existingConv && deps.toolsEnabled()) {
        void existingConv.endSession('close').catch(() => undefined);
      }
      deps.activeConversations.delete(id);
      deps.diffTracker.deleteSessionDiff(id);
      deps.projectInstructions.clearSessionState(id);
      return deps.conversations.delete(id);
    },
    forkSession: (id, selection) => {
      deps.assertSessionWorkspace(id);
      // Validate the target account/model before creating any durable copy.
      deps.createConversationForSelection(selection, {id, messages: []});
      const record = deps.conversations.fork(id, selection);
      deps.conversations.bindWorkspace(record.id, deps.canonicalWorkspace);
      const messages = committedMessages(record);
      const conv = deps.sessionHelpers.openConversation(selection, {id: record.id, messages}, 'fork');
      return {id: conv.id, selection, messages};
    },
    setSessionSelection: (id, selection) => {
      deps.assertSessionWorkspace(id);
      if (deps.getCurrentTurnConversation()?.id === id) throw new CosmewError('POLICY');
      const existing = deps.conversations.get(id);
      if (!existing) throw new CosmewError('NOT_FOUND');
      const account = deps.accounts.get(selection.accountId);
      if (account.status === 'logged-out') throw new CosmewError('AUTH');
      if (!deps.cachedModel(account, selection.modelId)) throw new CosmewError('NOT_FOUND');
      deps.conversations.updateSelection(id, selection);
      const record = deps.conversations.get(id)!;
      const messages = committedMessages(record);
      const conv = deps.sessionHelpers.openConversation(selection, {id: record.id, messages});
      return {id: conv.id, selection, messages};
    },
    startSession: (project, selection) => {
      const chosen = selection ?? deps.router.resolve(project);
      const conv = deps.sessionHelpers.openConversation(chosen);
      return {id: conv.id, selection: chosen, messages: []};
    },
    resumeSession: id => {
      const {conv, record, messages} = deps.sessionHelpers.openStoredConversation(id);
      return {id: conv.id, selection: record.selection, messages};
    },
    sendTurn: deps.sessionHelpers.sendTurn,
    checkpoints: sessionId =>
      deps.withSession(sessionId, () => deps.checkpointStore.list(sessionId, deps.canonicalWorkspace)),
    previewUndo: sessionId => deps.history.oneStep.preview(sessionId),
    undoLast: (sessionId, input, signal) =>
      deps.history.historyTransition(() => deps.history.oneStep.undo(sessionId, input, signal)),
    redo: (sessionId, signal) => deps.history.historyTransition(() => deps.history.oneStep.redo(sessionId, signal)),
    rewindCheckpoint: deps.history.rewindCheckpoint,
    compactSession: (sessionId, instructions, signal) =>
      (deps.activeConversations.get(sessionId) ?? deps.sessionHelpers.openStoredConversation(sessionId).conv).compact(
        instructions,
        signal,
      ),
    supersedeRequirement: (sessionId, id, byId) =>
      deps.withSession(sessionId, () => deps.conversations.supersedeRequirement(sessionId, id, byId)),
    steerTurn: (sessionId, content, expectedTurnId) =>
      deps.activeConversations.get(sessionId)?.steer(content, expectedTurnId) ?? {
        accepted: false,
        reason: 'no_active_turn',
      },
    queueSteeringForNextTurn: sessionId => {
      deps.assertSessionWorkspace(sessionId);
      const conv = deps.activeConversations.get(sessionId);
      if (conv) conv.queueSteeringForNextTurn();
      else deps.conversations.moveQueuedInputToInbox(sessionId, []);
    },
    retractQueuedInput: sessionId =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.retractQueuedInput() ??
          deps.conversations
            .retractQueuedInput(sessionId)
            .map(p => p.content)
            .join('\n'),
      ),
    retractQueuedEntries: (sessionId, options) =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.retractQueuedEntries(options) ??
          deps.conversations.retractQueuedInput(sessionId, [], options).map(p => ({
            id: p.steerId,
            type: p.content.startsWith('!') ? ('shell' as const) : ('text' as const),
            content: p.content,
          })),
      ),
    enqueueNextTurn: (sessionId, content) =>
      deps.withSession(sessionId, () => deps.conversations.enqueueNextTurn(sessionId, content)),
    listNextTurn: sessionId => deps.withSession(sessionId, () => deps.conversations.listNextTurn(sessionId)),
    queuedInput: sessionId =>
      deps.withSession(
        sessionId,
        () =>
          deps.activeConversations.get(sessionId)?.queuedInput() ??
          (deps.conversations.recover(sessionId).pendingInput ?? []).map(p => ({
            steerId: p.steerId,
            content: p.message.content,
          })),
      ),
    appearanceStore: deps.appearanceStore,
    userPreferencesStore: deps.appearanceStore,
    loadCustomThemes: () => deps.customThemes.loadAll(),
    saveCustomTheme: manifest => deps.customThemes.save(manifest),
    removeCustomTheme: id => deps.customThemes.remove(id),
  };
}

export function buildAutomationAndMcpPorts(deps: {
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
}) {
  return {
    managePlugin: async (action: import('@cosmew/contracts').PluginManagementAction, signal?: AbortSignal) => {
      const result = await deps.pluginManager.manageAsync(action, signal);
      if (result.ok && ['install', 'update', 'uninstall', 'enable', 'disable', 'reload'].includes(action.type)) {
        deps.reloadCatalogs();
      }
      if (['trust', 'revoke', 'enable', 'disable', 'uninstall', 'update', 'reload'].includes(action.type)) {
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
    startScheduledJob: (sessionId: string, spec: import('@cosmew/contracts').ScheduledJobSpec) =>
      deps.sessionScheduler.start(sessionId, spec),
    stopScheduledJob: (idOrAll: string, sessionId?: string, reason?: string) =>
      deps.sessionScheduler.stop(idOrAll, sessionId, reason),
    observeScheduledJobs: (listener: (event: import('@cosmew/contracts').ScheduledJobEvent) => void) =>
      deps.sessionScheduler.observe(listener),
    notifyScheduledIdle: (sessionId: string) => deps.sessionScheduler.notifyIdle(sessionId),
    goal: (sessionId?: string) =>
      sessionId ? deps.withSession(sessionId, () => deps.runnerFor(sessionId).get(sessionId)) : null,
    startGoal: (sessionId: string, spec: import('@cosmew/contracts').GoalStartSpec) =>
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
    observeGoal: (listener: (event: import('@cosmew/contracts').GoalEvent) => void) =>
      deps.goalRunner.observe(listener),
    runBatch: (
      request: import('@cosmew/contracts').BatchRunRequest,
      options?: {
        signal?: AbortSignal;
        onProgress?: (items: readonly import('@cosmew/contracts').BatchTaskItemView[]) => void;
      },
    ) => {
      if (deps.historyTransitions.has(deps.canonicalWorkspace)) throw new CosmewError('POLICY');
      deps.untrackedEffect();
      return deps.batchRunner.run(request, options);
    },
    mcpStatus: () => deps.mcpHub.snapshot(),
    mcpManagerSnapshot: () => deps.mcpManager.snapshot(),
    manageMcp: (action: import('@cosmew/contracts').McpManagementAction, signal?: AbortSignal) =>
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

function requireGoalStartSpec(spec: import('@cosmew/contracts').GoalStartSpec, redactor: Redactor) {
  const parsed = goalStartSpecSchema.safeParse(spec);
  if (!parsed.success) throw new CosmewError('INVALID_INPUT');
  const objective = redactor.text(parsed.data.objective).slice(0, GOAL_LIMITS.maxObjectiveChars);
  return {...parsed.data, objective};
}

export type {Account, ModelInfo, TurnBudget, VerificationSnapshot, ToolPort, HookExecutor, ProjectContextOptions};
