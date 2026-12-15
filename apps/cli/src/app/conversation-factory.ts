import {FutrynError, GLOBAL_WORKSPACE_ID, type Account, type Message, type Selection} from '@cosmew/contracts';
import {Conversation, type CompactionModelTarget} from '@cosmew/core';
import {SqliteConversations} from '@cosmew/persistence';
import {redactModel, terminalText} from '@cosmew/security';
import {committedMessages} from '../runtime/ephemeral/committed-messages';
import {canonicalWorkspacePath} from '../runtime/session/workspace-catalogs';
import type {ConversationWiring} from '../runtime/subagent/types';
import type {AppProvidersContext, AppSecurityContext, AppStorageContext} from './types';

export interface ConversationFactoryDeps {
  storage: AppStorageContext;
  security: AppSecurityContext;
  providers: AppProvidersContext;
}

function readModelRouting(providers: AppProvidersContext) {
  const fresh = providers.hostConfig.load();
  return fresh.usable ? fresh.modelRouting : providers.hostSync.getHostLoaded().modelRouting;
}

function resolveCompactionModel(
  deps: ConversationFactoryDeps,
  baseSelection: Selection,
): CompactionModelTarget | undefined {
  const {providers, security} = deps;
  const routing = readModelRouting(providers);
  const ref = routing.compact ?? routing.smallModel;
  if (!ref) return undefined;
  const resolved = providers.providerRuntime.resolveSubagentModel(ref, baseSelection.accountId);
  if (!resolved) return undefined;
  if (
    resolved.selection.accountId === baseSelection.accountId &&
    resolved.selection.modelId === baseSelection.modelId
  ) {
    return undefined;
  }
  let targetAccount: Account;
  try {
    targetAccount = providers.accounts.get(resolved.selection.accountId);
  } catch {
    return undefined;
  }
  if (targetAccount.status === 'logged-out') return undefined;
  return {
    model: redactModel(
      providers.providerRuntime.modelPort(targetAccount, resolved.selection, resolved.model),
      security.redactor,
    ),
    selection: resolved.selection,
    info: resolved.model,
    providerId: targetAccount.providerId,
  };
}

function buildConversationForSelection(
  deps: ConversationFactoryDeps,
  selection: Selection,
  existingSession?: {id: string; messages: Message[]},
  wiring: ConversationWiring = {},
) {
  const {storage, security, providers} = deps;
  const {providerRuntime} = providers;
  const {account, info} = providerRuntime.requireSessionSelection(selection);
  const conversationTools = providerRuntime.modelTools(account, selection.modelId, wiring.tools);
  const hostLoaded = providers.hostSync.getHostLoaded();
  return new Conversation(
    selection,
    redactModel(
      providerRuntime.modelPort(account, selection, info, wiring.forkedPromptPrefix?.(), wiring.observeModelStream),
      security.redactor,
    ),
    wiring.historyWorkspace
      ? new SqliteConversations(storage.db, value => security.redactor.text(value), wiring.historyWorkspace)
      : storage.conversations,
    existingSession,
    conversationTools,
    () => providerRuntime.catalog(account).markToolsUnsupported(selection.modelId),
    wiring.projectContext,
    {
      cacheKey: wiring.cacheKey,
      forkedPromptPrefix: wiring.forkedPromptPrefix,
      workspaceRoot: wiring.workspaceRoot,
      skills: wiring.skills,
      memories: wiring.memories,
      lessons: wiring.lessons,
      contextNotes: wiring.contextNotes,
      additionalInstructions: wiring.modeInstructions,
      budget: wiring.budget ?? (() => undefined),
      parallelSlots: () => hostLoaded.agents.maxThreads + 1,
      analysisOnly: wiring.analysisOnly ?? (() => false),
      hooks: wiring.hooks,
      ...(wiring.sessionStartSource ? {sessionStartSource: wiring.sessionStartSource} : {}),
      ...(wiring.subagent ? {subagent: wiring.subagent} : {}),
      autoCompact: () => storage.appearanceStore.readPreferences().autoCompact,
      providerId: account.providerId,
      resolveCompactionModel: wiring.resolveCompactionModel ?? (() => resolveCompactionModel(deps, selection)),
      contextLimit: () => providerRuntime.cachedModel(account, selection.modelId)?.contextLimit ?? null,
      outputLimit: () => providerRuntime.cachedModel(account, selection.modelId)?.outputLimit ?? null,
      streamMaxRetries: () => providers.registry.get(account.providerId).streamMaxRetries,
    },
  );
}

function verifySessionWorkspace(deps: ConversationFactoryDeps, id: string, workspace: string): void {
  const owner = deps.storage.conversations.workspace(id);
  if (owner === undefined) throw new FutrynError('NOT_FOUND');
  if (owner === workspace || owner === GLOBAL_WORKSPACE_ID) return;
  const error = new FutrynError('POLICY');
  error.message =
    owner === null
      ? 'Session workspace is unknown. Start a new session in this project; legacy history cannot be safely resumed without verified workspace provenance.'
      : `Session belongs to another workspace. Open Cosmew from its original project directory to resume: ${terminalText(deps.security.redactor.text(owner)).slice(0, 2048)}`;
  throw error;
}

export function createConversationFactory(deps: ConversationFactoryDeps) {
  const currentModelRouting = () => readModelRouting(deps.providers);
  const resolveCompactionModelFor = (baseSelection: Selection) => resolveCompactionModel(deps, baseSelection);
  const createConversationForSelection = (
    selection: Selection,
    existingSession?: {id: string; messages: Message[]},
    wiring: ConversationWiring = {},
  ) => buildConversationForSelection(deps, selection, existingSession, wiring);
  const assertSessionWorkspace = (id: string, workspace: string) => verifySessionWorkspace(deps, id, workspace);

  const conversation = (project?: string) => {
    const workspace = canonicalWorkspacePath('.');
    const conv = createConversationForSelection(deps.providers.router.resolve(project), undefined, {
      historyWorkspace: workspace,
    });
    deps.storage.conversations.bindWorkspace(conv.id, workspace);
    return conv;
  };

  const resumeConversation = (id: string) => {
    const workspace = canonicalWorkspacePath('.');
    assertSessionWorkspace(id, workspace);
    const record = deps.storage.conversations.get(id);
    if (!record) throw new FutrynError('NOT_FOUND');
    return createConversationForSelection(
      record.selection,
      {id, messages: committedMessages(record)},
      {historyWorkspace: workspace},
    );
  };

  return {
    currentModelRouting,
    resolveCompactionModelFor,
    createConversationForSelection,
    assertSessionWorkspace,
    conversation,
    resumeConversation,
  };
}
