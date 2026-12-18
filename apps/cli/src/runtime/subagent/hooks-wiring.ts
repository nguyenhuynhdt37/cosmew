import {basename, dirname, join} from 'node:path';
import {
  CosmewError,
  attributeUsage,
  permissionRuleDecision,
  type HookPort,
  type SubagentWorktreePort,
} from '@cosmew/contracts';
import {SubagentScheduler, type SubagentManager} from '@cosmew/agents';
import {terminalText} from '@cosmew/security';
import {HookExecutor} from '@cosmew/tools';
import {GitWorktrees, WorktreeError, type WorktreeInfo} from '@cosmew/workspace';
import {ProviderHookPromptEvaluator, SubagentHookAgentEvaluator} from '../../hooks/evaluators';
import type {HooksAndAutomationDeps} from './types';

function formatWorktreeAcquireFailure(error: unknown): {
  ok: false;
  code: 'EXECUTION_FAILED' | 'UNSUPPORTED';
  message: string;
} {
  const reason = error instanceof WorktreeError ? error.reason : 'create-failed';
  const messages: Record<string, string> = {
    'not-a-repository':
      'isolation "worktree" needs a Git repository; this workspace is not one. Run the subagent without isolation.',
    'git-unavailable': 'isolation "worktree" needs Git, which could not be started.',
    'no-commit': 'isolation "worktree" needs at least one commit in the repository.',
  };
  return {
    ok: false,
    code: reason === 'create-failed' ? 'EXECUTION_FAILED' : 'UNSUPPORTED',
    message: messages[reason] ?? 'The Git worktree could not be created.',
  };
}

export function createSubagentWorktreeRuntime(deps: HooksAndAutomationDeps) {
  const subagentScheduler = new SubagentScheduler(() => deps.currentAgentsConfig().maxThreads);
  const gitWorktrees = new GitWorktrees({
    workspaceRoot: deps.workspaceRoot,
    baseDirectory: join(dirname(deps.stateDirectory), `${basename(deps.stateDirectory)}-worktrees`),
  });
  const worktreeInfos = new Map<string, WorktreeInfo>();

  deps.subagentShutdowns.add(async () => {
    await subagentScheduler.shutdown();
    try {
      gitWorktrees.pruneOrphanWorktrees({activeAgentIds: new Set(worktreeInfos.keys())});
    } catch {
      /* dọn tiến trình mồ côi theo cơ chế best-effort khi tắt */
    }
  });

  const worktreePort: SubagentWorktreePort = {
    acquire: agentId => {
      if (deps.sandboxConfigNow().readOnly || deps.getPermissionMode() === 'plan') {
        return {
          ok: false,
          code: 'MODE_RESTRICTED',
          message: 'Plan mode does not allow creating worktrees. Nothing was executed.',
        };
      }
      try {
        let info = worktreeInfos.get(agentId);
        if (!info || !gitWorktrees.exists(info)) info = gitWorktrees.open(agentId) ?? gitWorktrees.create(agentId);
        worktreeInfos.set(agentId, info);
        return {ok: true, worktree: {path: info.path, branch: info.branch, gitCommonDir: info.gitCommonDir}};
      } catch (error) {
        return formatWorktreeAcquireFailure(error);
      }
    },
    finish: agentId => {
      let info = worktreeInfos.get(agentId);
      if (!info) {
        try {
          info = gitWorktrees.open(agentId);
        } catch {
          return undefined;
        }
        if (!info) return undefined;
        worktreeInfos.set(agentId, info);
      }
      const outcome = gitWorktrees.finish(info);
      if (outcome.removed) worktreeInfos.delete(agentId);
      return {
        changed: outcome.changed,
        worktree: {path: info.path, branch: info.branch, gitCommonDir: info.gitCommonDir},
      };
    },
  };

  return {subagentScheduler, gitWorktrees, worktreeInfos, worktreePort};
}

function createHookPromptEvaluator(deps: HooksAndAutomationDeps): ProviderHookPromptEvaluator {
  const resolveBaseContext = () => {
    const session = deps.activeSession();
    const rootConv = deps.resolveRootConversation();
    const baseSelection =
      session?.selection ??
      (rootConv ? deps.conversations.get(rootConv.id)?.selection : undefined) ??
      deps.router.resolve(deps.workspaceRoot);
    return {baseSelection, usageSessionId: session?.id ?? rootConv?.id};
  };

  const buildTarget = (targetSelection: {accountId: string; modelId: string}, usageSessionId: string | undefined) => {
    const {account, info} = deps.requireSessionSelection(targetSelection);
    return {
      model: deps.modelPort(account, targetSelection, info),
      modelId: targetSelection.modelId,
      info,
      recordUsage: (usage: Parameters<typeof attributeUsage>[0]) => {
        if (!usageSessionId) return;
        deps.conversations.addUsage(
          usageSessionId,
          attributeUsage(usage, {
            sessionId: usageSessionId,
            accountId: account.id,
            providerId: account.providerId,
            modelId: info.id,
          }),
        );
      },
    };
  };

  return new ProviderHookPromptEvaluator({
    redact: text => terminalText(deps.redactor.text(text)),
    resolveModel: requestedModel => {
      const {baseSelection, usageSessionId} = resolveBaseContext();
      const resolvedOverride = requestedModel
        ? deps.resolveSubagentModel(requestedModel, baseSelection.accountId)
        : undefined;
      const targetSelection = resolvedOverride?.selection ?? baseSelection;
      return buildTarget(targetSelection, usageSessionId);
    },
    resolveRoutedModel: () => {
      const smallModelRef = deps.currentModelRouting?.().smallModel;
      if (!smallModelRef) return undefined;
      const {baseSelection, usageSessionId} = resolveBaseContext();
      const resolved = deps.resolveSubagentModel(smallModelRef, baseSelection.accountId);
      if (
        !resolved ||
        (resolved.selection.accountId === baseSelection.accountId &&
          resolved.selection.modelId === baseSelection.modelId)
      ) {
        return undefined;
      }
      try {
        return buildTarget(resolved.selection, usageSessionId);
      } catch {
        return undefined;
      }
    },
  });
}

function createHookAgentEvaluator(
  deps: HooksAndAutomationDeps,
  hookPromptEvaluator: ProviderHookPromptEvaluator,
  getHookAgentSubagents: () => SubagentManager | undefined,
): SubagentHookAgentEvaluator {
  return new SubagentHookAgentEvaluator({
    fallbackPromptEvaluator: hookPromptEvaluator,
    redact: text => terminalText(deps.redactor.text(text)),
    runExplore: async (agentPrompt, requestedModel, agentSignal) => {
      const hookAgentSubagents = getHookAgentSubagents();
      if (!hookAgentSubagents) throw new CosmewError('RUNTIME_UNAVAILABLE');
      const outcome = await hookAgentSubagents.run(
        crypto.randomUUID(),
        {
          agent_type: 'explore',
          description: 'Evaluate read-only hook policy',
          prompt: agentPrompt,
          ...(requestedModel ? {model: requestedModel} : {}),
        },
        agentSignal,
      );
      if (outcome.status !== 'ok') {
        const error = new CosmewError('EXECUTION_FAILED' as never);
        error.message = outcome.content || 'Read-only hook evaluation subagent failed.';
        throw error;
      }
      return outcome.content;
    },
  });
}

function createHookMcpBridge(deps: HooksAndAutomationDeps) {
  return {
    callTool: async (server: string, tool: string, input: Record<string, unknown>, signal?: AbortSignal) => {
      if (!deps.toolsEnabled()) {
        const err = new CosmewError('POLICY');
        err.message = 'Workspace tools are disabled.';
        throw err;
      }
      const qualified = `mcp__${server}__${tool}`;
      if (permissionRuleDecision(deps.getPermissionRules(), {tool: 'Tool', target: qualified}) === 'deny') {
        const err = new CosmewError('POLICY');
        err.message = 'MCP hook tool is denied by permission rules.';
        throw err;
      }
      const raw = await deps.userMcp.call(qualified, input, signal);
      if (typeof raw === 'string') return {text: raw};
      return {
        text: raw.text,
        ...(raw.isError ? {isError: true} : {}),
      };
    },
  };
}

export function createHookRuntime(
  deps: HooksAndAutomationDeps,
  getHookAgentSubagents: () => SubagentManager | undefined,
) {
  const hookPromptEvaluator = createHookPromptEvaluator(deps);
  const hookAgentEvaluator = createHookAgentEvaluator(deps, hookPromptEvaluator, getHookAgentSubagents);

  const hookExecutor = new HookExecutor({
    workspace: deps.canonicalWorkspace,
    stateDirectory: deps.directory,
    getSettings: () => deps.permissionSettings.snapshot(),
    getPermissionMode: () => (['plan', 'review'].includes(deps.getMode()) ? 'plan' : deps.getPermissionMode()),
    redact: text => terminalText(deps.redactor.text(text)),
    commands: () => (deps.commandRuntimesClosed() ? undefined : deps.commands()),
    getSandboxConfig: deps.sandboxConfigNow,
    beforeCommand: deps.untrackedEffect,
    extraHooks: deps.extraHooks,
    extraUntrustedHooksCount: deps.extraUntrustedHooksCount,
    extraInstalledHooksByEvent: deps.extraInstalledHooksByEvent,
    extraDiagnostics: deps.extraHookDiagnostics,
    isMcpToolDenied: qualified =>
      permissionRuleDecision(deps.getPermissionRules(), {tool: 'Tool', target: qualified}) === 'deny',
    promptEvaluator: hookPromptEvaluator,
    agentEvaluator: hookAgentEvaluator,
    mcp: createHookMcpBridge(deps),
  });

  const activeHooks: HookPort = {
    snapshot: () => hookExecutor.snapshot(),
    run: (input, signal) =>
      deps.toolsEnabled() ? hookExecutor.run(input, signal) : Promise.resolve({action: 'continue', events: []}),
    shutdown: () => hookExecutor.shutdown(),
  };
  deps.activeHooksRef.current = activeHooks;

  deps.sessionHookShutdowns.add(async () => {
    const rootConvs = [...deps.activeConversations.values()].filter(conv => !deps.subagentConversationIds.has(conv.id));
    if (deps.toolsEnabled() && rootConvs.length > 0) {
      await Promise.allSettled(rootConvs.map(conv => conv.endSession('exit')));
    }
    await hookExecutor.shutdown();
  });

  return {hookExecutor, activeHooks};
}
