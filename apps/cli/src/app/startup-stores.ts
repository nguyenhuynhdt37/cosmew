import type {LspManager} from '@cosmew/code-intel';
import type {GoalView} from '@cosmew/contracts';
import type {GoalRunner} from '@cosmew/core';
import {
  CheckpointStore,
  FileCustomThemeStore,
  SqliteAccountVerifications,
  SqliteConversations,
  SqliteGoalStore,
  SqliteSettings,
  SqliteToolOutputArchive,
  ToolAuditStore,
  importLegacyAppearance,
  openPrivateDatabase,
} from '@cosmew/persistence';
import type {Redactor} from '@cosmew/security';
import {FileAppearanceStore} from '../config/user-settings';
import {CommandRuntimes} from '../permissions/commands';
import type {BackgroundTasks} from '../runtime/background-tasks';
import type {AppRuntimeStateContext, AppStorageContext} from './types';

export function createStartupRuntimeState(): AppRuntimeStateContext {
  return {
    commandRuntimes: new CommandRuntimes(),
    runtimeWarmupAbort: new AbortController(),
    runtimeWarmups: new Set<Promise<void>>(),
    backgroundTaskRegistries: new Set<BackgroundTasks>(),
    languageServerManagers: new Set<LspManager>(),
    subagentShutdowns: new Set<() => Promise<void>>(),
    sessionHookShutdowns: new Set<() => Promise<void>>(),
    activeGoalRuns: new Map<string, Promise<GoalView>>(),
    activeGoalRunners: new Map<string, GoalRunner>(),
    runningScheduledSessions: new Set<string>(),
    historyTransitions: new Set<string>(),
    workspaceTurns: new Map<string, number>(),
  };
}

function ensureChatGPTHostId(db: ReturnType<typeof openPrivateDatabase>, settings: SqliteSettings): void {
  if (settings.read().chatgptHostID) return;
  try {
    settings.update(state => {
      state.chatgptHostID ??= crypto.randomUUID();
    });
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createStartupStorage(directory: string, redactor: Redactor): AppStorageContext {
  process.umask(0o077);
  const db = openPrivateDatabase(directory);
  const settings = new SqliteSettings(db);
  const accountVerifications = new SqliteAccountVerifications(db);
  ensureChatGPTHostId(db, settings);

  const appearanceStore = new FileAppearanceStore({
    stateDirectory: directory,
    importLegacy: () => importLegacyAppearance(settings),
  });
  const redactText = (value: string) => redactor.text(value);

  return {
    db,
    settings,
    accountVerifications,
    appearanceStore,
    customThemes: new FileCustomThemeStore(directory),
    conversations: new SqliteConversations(db, redactText),
    goalStore: new SqliteGoalStore(db),
    checkpointStore: new CheckpointStore(db, redactText),
    toolAudit: new ToolAuditStore(db),
    outputArchive: new SqliteToolOutputArchive(db),
  };
}
