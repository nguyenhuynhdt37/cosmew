import {CosmewError, attributeUsage, knownCostUSD, type GoalView} from '@cosmew/contracts';
import {BatchRunner, type SubagentManager, type SubagentScheduler} from '@cosmew/agents';
import {GoalRunner, SessionScheduler} from '@cosmew/core';
import {terminalText} from '@cosmew/security';
import {ProviderGoalEvaluator} from '../goal-evaluator';
import {createHookRuntime, createSubagentWorktreeRuntime} from './hooks-wiring';
import {createSubagentManagerFactory} from './runner-factory';
import type {ConversationWiring, HooksAndAutomationDeps, SubagentManagerFactoryOptions} from './types';

export type {ConversationWiring, HooksAndAutomationDeps};

function createGoalEvaluator(deps: HooksAndAutomationDeps): ProviderGoalEvaluator {
  const buildTarget = (sessionId: string, selection: {accountId: string; modelId: string}) => {
    const {account, info} = deps.requireSessionSelection(selection);
    return {
      model: deps.modelPort(account, selection, info),
      modelId: selection.modelId,
      info,
      recordUsage: (usage: Parameters<typeof attributeUsage>[0]) =>
        deps.conversations.addUsage(
          sessionId,
          attributeUsage(usage, {
            sessionId,
            accountId: account.id,
            providerId: account.providerId,
            modelId: info.id,
          }),
        ),
    };
  };

  return new ProviderGoalEvaluator({
    redact: text => deps.redactor.text(text),
    resolveModel: () => {
      const session = deps.activeSession();
      if (!session) throw new CosmewError('AUTH');
      return buildTarget(session.id, session.selection);
    },
    resolveRoutedModel: () => {
      const routing = deps.currentModelRouting?.();
      const routedRef = routing?.goalEvaluator ?? routing?.smallModel;
      if (!routedRef) return undefined;
      const session = deps.activeSession();
      if (!session) return undefined;
      const resolved = deps.resolveSubagentModel(routedRef, session.selection.accountId);
      if (
        !resolved ||
        (resolved.selection.accountId === session.selection.accountId &&
          resolved.selection.modelId === session.selection.modelId)
      ) {
        return undefined;
      }
      try {
        return buildTarget(session.id, resolved.selection);
      } catch {
        return undefined;
      }
    },
  });
}

function createSessionSchedulerRuntime(
  deps: HooksAndAutomationDeps,
  sessionBusy: (sessionId: string) => boolean,
  isGoalRunning: (sessionId: string) => boolean,
): SessionScheduler {
  const sessionScheduler = new SessionScheduler({
    isBusy: sessionId =>
      sessionBusy(sessionId) ||
      deps.runningScheduledSessions.has(sessionId) ||
      isGoalRunning(sessionId) ||
      deps.activeGoalRunners.has(sessionId),
    execute: async (job, iteration, signal) => {
      deps.runningScheduledSessions.add(job.sessionId);
      try {
        return await deps.executeScheduledTurn(job, iteration, signal);
      } finally {
        deps.runningScheduledSessions.delete(job.sessionId);
      }
    },
    getSessionCostUSD: deps.sessionCostUSD,
  });
  deps.subagentShutdowns.add(() => {
    sessionScheduler.shutdown();
    return Promise.resolve();
  });
  return sessionScheduler;
}

function createGoalAutomation(
  deps: HooksAndAutomationDeps,
  sessionScheduler: SessionScheduler,
  sessionBusy: (sessionId: string) => boolean,
) {
  const goalBusy = (sessionId: string) =>
    sessionBusy(sessionId) ||
    deps.runningScheduledSessions.has(sessionId) ||
    sessionScheduler.list(sessionId).some(job => job.status === 'running');

  const goalRunner = new GoalRunner({
    store: deps.goalStore,
    isBusy: goalBusy,
    executeTurn: async (sessionId, prompt, context, signal) => {
      if (deps.activeSession()?.id !== sessionId) throw new CosmewError('POLICY');
      const result = await deps.executeGoalTurn(prompt, context, signal);
      const firstError = deps.getFirstExecModelError();
      if (firstError) throw firstError;
      return result;
    },
    evaluator: createGoalEvaluator(deps),
    getSessionCostUSD: sessionId => {
      const session = deps.conversations.get(sessionId);
      return (
        knownCostUSD(session?.additionalUsage) +
        (session?.turns ?? []).reduce((sum, turn) => sum + knownCostUSD(turn.usage), 0)
      );
    },
  });

  const runnerFor = (sessionId: string) => deps.activeGoalRunners.get(sessionId) ?? goalRunner;
  const launchGoal = (sessionId: string, run: () => Promise<GoalView>): GoalView => {
    const {promise, resolve, reject} = Promise.withResolvers<GoalView>();
    deps.activeGoalRuns.set(sessionId, promise);
    deps.activeGoalRunners.set(sessionId, goalRunner);
    void promise.catch(() => {});
    void run()
      .finally(() => {
        deps.activeGoalRuns.delete(sessionId);
        deps.activeGoalRunners.delete(sessionId);
        sessionScheduler.notifyIdle(sessionId);
      })
      .then(resolve, reject);
    if (!goalRunner.isRunning(sessionId)) throw new CosmewError('STORAGE');
    const view = goalRunner.get(sessionId);
    if (!view) throw new CosmewError('STORAGE');
    return view;
  };
  const assertGoalIdle = (sessionId: string) => {
    if (deps.activeGoalRunners.has(sessionId) || goalBusy(sessionId)) throw new CosmewError('POLICY');
  };
  deps.subagentShutdowns.add(async () => {
    goalRunner.close();
    await Promise.allSettled(
      [...deps.activeGoalRuns].filter(([id]) => deps.activeGoalRunners.get(id) === goalRunner).map(([, run]) => run),
    );
  });

  return {goalRunner, runnerFor, launchGoal, assertGoalIdle};
}

function createRootSubagentRunners(params: {
  deps: HooksAndAutomationDeps;
  createSubagentManager: (options: SubagentManagerFactoryOptions) => SubagentManager;
  subagentScheduler: SubagentScheduler;
  activeHooks: ReturnType<typeof createHookRuntime>['activeHooks'];
}) {
  const {deps, createSubagentManager, subagentScheduler, activeHooks} = params;
  const rootParentSessionId = () => deps.activeSession()?.id ?? deps.resolveRootConversation()?.id ?? '';
  const rootParentSelection = () =>
    deps.activeSession()?.selection ??
    (deps.resolveRootConversation()
      ? deps.conversations.get(deps.resolveRootConversation()!.id)?.selection
      : undefined) ??
    deps.router.resolve(deps.workspaceRoot);

  const hookAgentSubagents = createSubagentManager({
    depth: 0,
    getParentConversation: deps.resolveRootConversation,
    getParentSessionId: rootParentSessionId,
    getParentSelection: rootParentSelection,
    getParentReasoningEffort: () => 'low',
    getParentAnalysisOnly: () => true,
    hooks: undefined,
  });

  const rootSubagents = createSubagentManager({
    depth: 0,
    getParentConversation: deps.resolveRootConversation,
    getParentSessionId: rootParentSessionId,
    getParentSelection: rootParentSelection,
    getParentReasoningEffort: deps.statusReasoningEffort,
    getParentAnalysisOnly: () => ['plan', 'review'].includes(deps.getMode()),
    hooks: activeHooks,
  });

  const batchRunner = new BatchRunner({
    subagents: rootSubagents,
    maxThreads: () => subagentScheduler.maxThreads(),
    isAnalysisOnly: () => ['plan', 'review'].includes(deps.getMode()),
    redact: text => terminalText(deps.redactor.text(text)),
  });

  return {hookAgentSubagents, rootSubagents, batchRunner};
}

export function createHooksAndAutomationRuntime(deps: HooksAndAutomationDeps) {
  const {subagentScheduler, gitWorktrees, worktreeInfos, worktreePort} = createSubagentWorktreeRuntime(deps);

  let hookAgentSubagents: SubagentManager | undefined;
  const {hookExecutor, activeHooks} = createHookRuntime(deps, () => hookAgentSubagents);
  const createSubagentManager = createSubagentManagerFactory({
    deps,
    subagentScheduler,
    gitWorktrees,
    worktreeInfos,
    worktreePort,
    activeHooks,
  });
  const runners = createRootSubagentRunners({deps, createSubagentManager, subagentScheduler, activeHooks});
  hookAgentSubagents = runners.hookAgentSubagents;

  const sessionBusy = (sessionId: string) =>
    Boolean(
      deps.isClientSending() ||
      deps.pendingPermissionsCount() ||
      deps.pendingQuestionsCount() ||
      deps.activeConversations.get(sessionId)?.activeTurnId(),
    );

  let goalRunner!: GoalRunner;
  const sessionScheduler = createSessionSchedulerRuntime(deps, sessionBusy, id => goalRunner.isRunning(id));
  const goalAutomation = createGoalAutomation(deps, sessionScheduler, sessionBusy);
  goalRunner = goalAutomation.goalRunner;

  return {
    hookExecutor,
    activeHooks,
    rootSubagents: runners.rootSubagents,
    batchRunner: runners.batchRunner,
    sessionScheduler,
    ...goalAutomation,
  };
}
