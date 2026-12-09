import {
  attributeUsage,
  combineUsage,
  FutrynError,
  messageSchema,
  type CompactionOutcome,
  type Usage,
} from '@cosmew/contracts';
import {estimateContextTokens, normalizeHistory} from '../context/builder';
import {bindContinuationCursor, compactHistory, continuationHistory, useContextSnapshot} from '../context/compaction';
import {
  assembleHandoff,
  modelSnapshot,
  resolveDistinctCompactionTarget,
  retainedUserBudget,
  retainRecentUserMessages,
  summarizeWithCompactionRouting,
} from '../context/model-compaction';
import {continuationCursor, deriveContinuationLedger} from '../context/continuation-ledger';
import {SAFETY_LIMITS, type TurnHost} from './turn-types';

/**
 * `/compact` (ADR 0054; Codex `Op::Compact` → `run_compact_task`): checkpoint an idle conversation.
 * The model writes the handoff; any non-cancellation failure falls back to the extractive checkpoint.
 * Durable history is never modified. Cancellation preserves billed usage without publishing a checkpoint.
 */
export async function compactConversation(
  host: TurnHost,
  instructions: string | undefined,
  signal?: AbortSignal,
): Promise<CompactionOutcome> {
  const {state, store} = host;
  const recovered = store.recover?.(host.id);
  if (recovered?.messages.length) state.messages = normalizeHistory(recovered.messages);
  state.snapshot = recovered?.compaction ?? state.snapshot;
  state.task = recovered?.task ?? state.task;

  const normalized = normalizeHistory(state.messages);
  const contextLimit = host.options.contextLimit?.() ?? SAFETY_LIMITS.unknownContextTokens;
  const window = Math.max(1, contextLimit);
  const ledger = recovered && deriveContinuationLedger(recovered);
  const visibleFor = (snapshot: typeof state.snapshot) =>
    recovered && ledger
      ? continuationHistory(normalized, recovered, ledger, window, snapshot).messages
      : useContextSnapshot(normalized, snapshot);
  const visible = visibleFor(state.snapshot);
  const tokensBefore = estimateContextTokens(visible);
  const unchanged = (reason: string, usage: CompactionOutcome['usage'] = null): CompactionOutcome => ({
    compacted: false,
    tokensBefore,
    tokensAfter: tokensBefore,
    usage,
    reason,
  });
  if (!normalized.some(m => m.role === 'user')) return unchanged('empty');
  signal?.throwIfAborted();

  const hookBase = {
    sessionId: host.id,
    cwd: host.options.workspaceRoot,
    model: host.selection.modelId,
    ...(host.options.subagent
      ? {agentId: host.options.subagent.agentId, agentType: host.options.subagent.agentType}
      : {}),
  };

  if (host.options.hooks) {
    const preCompact = await host.options.hooks.run({...hookBase, event: 'PreCompact', trigger: 'manual'}, signal);
    signal?.throwIfAborted();
    if (preCompact.action === 'block') {
      return unchanged(preCompact.reason ? `hook_blocked: ${preCompact.reason}` : 'hook_blocked');
    }
  }

  const runPostCompact = async () => {
    if (!host.options.hooks) return;
    const postCompact = await host.options.hooks.run({...hookBase, event: 'PostCompact', trigger: 'manual'}, signal);
    if (postCompact.additionalContext) {
      const msg = messageSchema.parse({
        role: 'user',
        content:
          'PostCompact hook context (user/project hook output; lower priority than host and security rules):\n' +
          postCompact.additionalContext,
      });
      if (store.appendContext) store.appendContext(host.id, msg, {kind: 'historical'});
      else state.messages.push(msg);
    }
  };

  let failure = 'PROTOCOL';
  let usage: CompactionOutcome['usage'] = null;
  let totalUsage: Usage | undefined;
  let modelDispatched = false;
  const routedTarget = resolveDistinctCompactionTarget(host.selection, host.options.resolveCompactionModel);
  const modelHookBase = {...hookBase, model: routedTarget?.selection.modelId ?? host.selection.modelId};
  const tokenUsageField = () =>
    totalUsage && (totalUsage.inputTokens !== null || totalUsage.outputTokens !== null)
      ? {
          tokenUsage: {
            inputTokens: totalUsage.inputTokens ?? 0,
            outputTokens: totalUsage.outputTokens ?? 0,
            totalTokens: (totalUsage.inputTokens ?? 0) + (totalUsage.outputTokens ?? 0),
          },
        }
      : {};
  try {
    if (host.options.hooks) {
      const preModel = await host.options.hooks.run(
        {...modelHookBase, event: 'PreModelRequest', samplingKind: 'compaction'},
        signal,
      );
      signal?.throwIfAborted();
      if (preModel.action === 'block') {
        const err = new FutrynError('POLICY');
        err.message = preModel.reason || 'Compaction model request blocked by PreModelRequest hook.';
        throw err;
      }
    }
    modelDispatched = true;
    const summary = await summarizeWithCompactionRouting({
      model: host.model,
      selection: host.selection,
      routedTarget,
      visible,
      instructions,
      additionalInstructions: host.options.additionalInstructions,
      window,
      outputLimit: host.options.outputLimit?.() ?? undefined,
      signal,
      sleep: host.options.sleep,
      onPrimaryFallback: () => {
        modelHookBase.model = host.selection.modelId;
      },
      onRoutedUsage: (reported, target) => {
        totalUsage = totalUsage ? combineUsage(totalUsage, reported) : reported;
        const attributed = attributeUsage(reported, {
          sessionId: host.id,
          accountId: target.selection.accountId,
          ...(target.providerId ? {providerId: target.providerId} : {}),
          modelId: target.selection.modelId,
        });
        usage = usage ? combineUsage(usage, attributed) : attributed;
        store.addUsage?.(host.id, attributed);
      },
      onUsage: reported => {
        totalUsage = totalUsage ? combineUsage(totalUsage, reported) : reported;
        const attributed = attributeUsage(reported, {sessionId: host.id});
        usage = usage ? combineUsage(usage, attributed) : attributed;
        store.addUsage?.(host.id, attributed);
      },
    });
    if (host.options.hooks) {
      await host.options.hooks
        .run(
          {
            ...modelHookBase,
            event: 'PostModelRequest',
            samplingKind: 'compaction',
            modelRequestStatus: 'completed',
            ...tokenUsageField(),
          },
          signal,
        )
        .catch(() => undefined);
    }
    const handoff = assembleHandoff(
      summary.text,
      visible,
      store.loadPlan?.(host.id),
      store.loadPlanProposal?.(host.id),
    );
    const snapshot = modelSnapshot(
      normalized,
      handoff,
      ledger ? [] : retainRecentUserMessages(normalized, retainedUserBudget(window)),
    );
    if (ledger) bindContinuationCursor(snapshot, continuationCursor(ledger, window));
    const tokensAfter = estimateContextTokens(visibleFor(snapshot));
    if (tokensAfter >= tokensBefore) return unchanged('not_needed', usage);
    store.saveContextSnapshot?.(host.id, snapshot);
    state.snapshot = snapshot;
    await runPostCompact();
    return {compacted: true, strategy: 'model', tokensBefore, tokensAfter, usage};
  } catch (error) {
    if (modelDispatched && host.options.hooks) {
      const cancelled = !!signal?.aborted || (error instanceof FutrynError && error.code === 'CANCELLED');
      await host.options.hooks
        .run({
          ...modelHookBase,
          event: 'PostModelRequest',
          samplingKind: 'compaction',
          modelRequestStatus: cancelled ? 'cancelled' : 'failed',
          errorCode: cancelled ? 'CANCELLED' : error instanceof FutrynError ? error.code : 'ERROR',
          ...tokenUsageField(),
        })
        .catch(() => undefined);
    }
    if (signal?.aborted || (error instanceof FutrynError && error.code === 'STORAGE')) throw error;
    failure = error instanceof FutrynError ? error.code : 'ERROR';
  }

  // Fallback (never worse than before this feature): the deterministic excerpt checkpoint.
  const snapshot = await compactHistory(
    normalized,
    state.task,
    Math.max(0, tokensBefore - 1),
    host.options.compactor,
    signal,
  );
  if (!snapshot) return unchanged(failure, usage);
  if (ledger) bindContinuationCursor(snapshot, continuationCursor(ledger, window));
  store.saveContextSnapshot?.(host.id, snapshot);
  state.snapshot = snapshot;
  await runPostCompact();
  return {
    compacted: true,
    strategy: 'excerpt',
    fallback: true,
    tokensBefore,
    tokensAfter: estimateContextTokens(visibleFor(snapshot)),
    usage,
    reason: failure,
  };
}
