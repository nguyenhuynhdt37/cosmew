import {CosmewError} from '@cosmew/contracts';
import type {LspManager} from '@cosmew/code-intel';
import type {Conversation} from '@cosmew/core';
import {SqliteBackgroundTaskHistory, SqliteConversations, type openPrivateDatabase} from '@cosmew/persistence';
import type {CosmewClient} from '@cosmew/sdk';
import {terminalText, type Redactor} from '@cosmew/security';
import {NativeCommandRuntime, UnsupportedRuntime, type CommandRuntime, type RuntimeAvailability} from '@cosmew/tools';
import type {SkillCatalog, WorkspaceRoot} from '@cosmew/workspace';
import {createWorkspaceLanguageServers} from '../../bootstrap/dispatcher-factory';
import type {HostConfigStore} from '../../config/host-config-store';
import {CommandRuntimes, createCommandRuntime} from '../../permissions/commands';
import {BackgroundTasks} from '../background-tasks';

export interface WorkspaceCommandSubsystemDeps {
  db: ReturnType<typeof openPrivateDatabase>;
  hostLoadedNow: ReturnType<HostConfigStore['load']>;
  stateDirectory: string;
  workspaceTree: () => WorkspaceRoot;
  redactor: Redactor;
  toolsEnabled: () => boolean;
  getClient: () => CosmewClient | undefined;
  activeConversations: Map<string, Conversation>;
  conversations: SqliteConversations;
  backgroundTaskRegistries: Set<BackgroundTasks>;
  commandRuntimes: CommandRuntimes;
  runtimeWarmupAbort: AbortController;
  runtimeWarmups: Set<Promise<void>>;
  languageServerManagers: Set<LspManager>;
  services: {
    commands?: (workspaceRoot: string, stateDirectory: string) => CommandRuntime;
  };
}

function createWorkspaceBackgroundTasks(
  deps: WorkspaceCommandSubsystemDeps,
  getCommands: () => CommandRuntime,
  resolveRootConversation: () => Conversation | undefined,
): BackgroundTasks {
  const backgroundTasks = new BackgroundTasks({
    history: new SqliteBackgroundTaskHistory(deps.db, text => terminalText(deps.redactor.text(text))),
    runtime: getCommands,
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
  return backgroundTasks;
}

function inspectRuntimeAvailability(
  runtime: CommandRuntime,
  signal: AbortSignal,
): Promise<RuntimeAvailability> | RuntimeAvailability {
  if (runtime instanceof NativeCommandRuntime) return runtime.warmAvailability(signal);
  if (runtime instanceof UnsupportedRuntime) return runtime.availability();
  return {ok: false, reason: 'Runtime details unavailable.'};
}

function createCommandRuntimeManager(
  deps: WorkspaceCommandSubsystemDeps,
  skills: () => SkillCatalog,
  backgroundTasks: BackgroundTasks,
) {
  let commandRuntime: CommandRuntime | undefined;
  let runtimeWarmup: Promise<void> | undefined;
  let runtimeReport: RuntimeAvailability | undefined;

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

  const warmCommandRuntime = () => {
    const signal = deps.runtimeWarmupAbort.signal;
    if (runtimeWarmup || signal.aborted) return;
    const task = Promise.resolve()
      .then(() => (signal.aborted || !deps.toolsEnabled() ? undefined : inspectRuntimeAvailability(commands(), signal)))
      .catch((): RuntimeAvailability => ({ok: false, reason: 'Command runtime inspection failed.'}))
      .then(result => {
        deps.runtimeWarmups.delete(task);
        runtimeWarmup = undefined;
        if (!result || signal.aborted) return;
        runtimeReport = result;
        const client = deps.getClient();
        if (deps.toolsEnabled() && client) {
          client.emitReactiveEvent(client.currentReactiveEvent().kind, 'state-changed');
        }
      });
    runtimeWarmup = task;
    deps.runtimeWarmups.add(task);
  };

  return {
    commands,
    warmCommandRuntime,
    getCommandRuntime: () => commandRuntime,
    getRuntimeReport: () => runtimeReport,
  };
}

export function createWorkspaceCommandSubsystem(
  deps: WorkspaceCommandSubsystemDeps,
  skills: () => SkillCatalog,
  resolveRootConversation: () => Conversation | undefined,
) {
  let commandsRef: (() => CommandRuntime) | undefined;
  const backgroundTasks = createWorkspaceBackgroundTasks(deps, () => commandsRef!(), resolveRootConversation);
  const runtimeManager = createCommandRuntimeManager(deps, skills, backgroundTasks);
  commandsRef = runtimeManager.commands;

  let codeIntel: LspManager | undefined;
  const languageServers = () =>
    (codeIntel ??= createWorkspaceLanguageServers({
      workspace: deps.workspaceTree(),
      stateDirectory: deps.stateDirectory,
      lspServers: deps.hostLoadedNow.lspServers,
      permissionRules: () => deps.getClient()?.permissionRules(),
      runtimeProvider: runtimeManager.commands,
      commandRuntimesClosed: () => deps.commandRuntimes.closed,
      trackManager: manager => deps.languageServerManagers.add(manager),
    }));

  return {
    backgroundTasks,
    ...runtimeManager,
    languageServers,
  };
}
