import {FutrynError, GLOBAL_WORKSPACE_ID, type Account, type Message, type Selection} from '@cosmew/contracts';
import {Conversation, type CompactionModelTarget} from '@cosmew/core';
import type {AccountManager, ModelRouter, ProviderRegistry} from '@cosmew/models';
import {SqliteConversations, type openPrivateDatabase} from '@cosmew/persistence';
import {redactModel, terminalText, type Redactor} from '@cosmew/security';
import type {HostConfigStore} from '../config/host-config-store';
import type {FileAppearanceStore} from '../config/user-settings';
import type {createProviderRuntime} from '../providers/main';
import {committedMessages} from '../runtime/ephemeral-tasks';
import {canonicalWorkspacePath} from '../runtime/session/workspace-catalogs';
import type {ConversationWiring} from '../runtime/subagent/types';

type PersistenceDb = ReturnType<typeof openPrivateDatabase>;
type ProviderRuntime = ReturnType<typeof createProviderRuntime>;

export interface ConversationFactoryDeps {
  db: PersistenceDb;
  conversations: SqliteConversations;
  appearanceStore: FileAppearanceStore;
  redactor: Redactor;
  registry: ProviderRegistry;
  hostConfig: HostConfigStore;
  accounts: AccountManager;
  router: ModelRouter;
  getHostLoaded: () => ReturnType<HostConfigStore['load']>;
  catalog: ProviderRuntime['catalog'];
  cachedModel: ProviderRuntime['cachedModel'];
  modelTools: ProviderRuntime['modelTools'];
  modelPort: ProviderRuntime['modelPort'];
  requireSessionSelection: ProviderRuntime['requireSessionSelection'];
  resolveSubagentModel: ProviderRuntime['resolveSubagentModel'];
}

export function createConversationFactory(deps: ConversationFactoryDeps) {
  const currentModelRouting = () => {
    const fresh = deps.hostConfig.load();
    return fresh.usable ? fresh.modelRouting : deps.getHostLoaded().modelRouting;
  };

  const resolveCompactionModelFor = (baseSelection: Selection): CompactionModelTarget | undefined => {
    const routing = currentModelRouting();
    const ref = routing.compact ?? routing.smallModel;
    if (!ref) return undefined;
    const resolved = deps.resolveSubagentModel(ref, baseSelection.accountId);
    if (!resolved) return undefined;
    if (
      resolved.selection.accountId === baseSelection.accountId &&
      resolved.selection.modelId === baseSelection.modelId
    ) {
      return undefined;
    }
    let targetAccount: Account;
    try {
      targetAccount = deps.accounts.get(resolved.selection.accountId);
    } catch {
      return undefined;
    }
    if (targetAccount.status === 'logged-out') return undefined;
    return {
      model: redactModel(deps.modelPort(targetAccount, resolved.selection, resolved.model), deps.redactor),
      selection: resolved.selection,
      info: resolved.model,
      providerId: targetAccount.providerId,
    };
  };

  const createConversationForSelection = (
    selection: Selection,
    existingSession?: {id: string; messages: Message[]},
    wiring: ConversationWiring = {},
  ) => {
    const {account, info} = deps.requireSessionSelection(selection);
    const conversationTools = deps.modelTools(account, selection.modelId, wiring.tools);
    const hostLoaded = deps.getHostLoaded();
    return new Conversation(
      selection,
      redactModel(
        deps.modelPort(account, selection, info, wiring.forkedPromptPrefix?.(), wiring.observeModelStream),
        deps.redactor,
      ),
      wiring.historyWorkspace
        ? new SqliteConversations(deps.db, value => deps.redactor.text(value), wiring.historyWorkspace)
        : deps.conversations,
      existingSession,
      conversationTools,
      () => deps.catalog(account).markToolsUnsupported(selection.modelId),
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
        autoCompact: () => deps.appearanceStore.readPreferences().autoCompact,
        providerId: account.providerId,
        resolveCompactionModel: wiring.resolveCompactionModel ?? (() => resolveCompactionModelFor(selection)),
        contextLimit: () => deps.cachedModel(account, selection.modelId)?.contextLimit ?? null,
        outputLimit: () => deps.cachedModel(account, selection.modelId)?.outputLimit ?? null,
        streamMaxRetries: () => deps.registry.get(account.providerId).streamMaxRetries,
      },
    );
  };

  const assertSessionWorkspace = (id: string, workspace: string) => {
    const owner = deps.conversations.workspace(id);
    if (owner === undefined) throw new FutrynError('NOT_FOUND');
    if (owner === workspace || owner === GLOBAL_WORKSPACE_ID) return;
    const error = new FutrynError('POLICY');
    error.message =
      owner === null
        ? 'Session workspace is unknown. Start a new session in this project; legacy history cannot be safely resumed without verified workspace provenance.'
        : `Session belongs to another workspace. Open Cosmew from its original project directory to resume: ${terminalText(deps.redactor.text(owner)).slice(0, 2048)}`;
    throw error;
  };

  const conversation = (project?: string) => {
    const workspace = canonicalWorkspacePath('.');
    const conv = createConversationForSelection(deps.router.resolve(project), undefined, {historyWorkspace: workspace});
    deps.conversations.bindWorkspace(conv.id, workspace);
    return conv;
  };

  const resumeConversation = (id: string) => {
    const workspace = canonicalWorkspacePath('.');
    assertSessionWorkspace(id, workspace);
    const record = deps.conversations.get(id);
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
