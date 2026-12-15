import {
  BYPASS_PERMISSIONS_WARNING,
  FutrynError,
  GOAL_LIMITS,
  goalStartSpecSchema,
  type HeadlessEvent,
} from '@cosmew/contracts';
import {compileOutputJsonSchema, type CompiledOutputSchema} from '@cosmew/models';
import type {Application} from '../../bootstrap/startup';
import {runWithMcpClient} from '../../mcp/interactions-roots';
import {writeMcpNotices} from '../../mcp/user-mcp';
import type {ExecTimings} from '../../shared/exec-timings';
import {
  headlessSelectionFailure,
  redactJsonValue,
  verifyHeadlessSelection,
  waitForHeadlessMetadata,
} from '../../shared/headless';
import {ChatInput} from '../../shared/input';
import {installStdoutEpipeGuard, isBrokenPipeError} from '../../shared/startup-error';
import {applyExecModelPreferences, applyExecSelection, switchToFallbackModel} from './fallback';
import {formatExecPermissionPrompt, writeLastMessage} from './format';
import {runPromptTurnLoop} from './turn-loop';
import type {ExecFallbackState, ExecOptions, WithoutEnvelope} from './types';

/** Runs the SDK agent loop; filesystem/process/network tools remain owned by ToolDispatcher. */
export async function runExec(
  app: Application,
  options: ExecOptions,
  signal?: AbortSignal,
  interactive = false,
  timings?: ExecTimings,
): Promise<number> {
  const epipeController = new AbortController();
  const epipe = installStdoutEpipeGuard(epipeController);
  try {
    const runSignal = signal ? AbortSignal.any([signal, epipeController.signal]) : epipeController.signal;
    let seq = 0;
    const contractVersion: HeadlessEvent['contractVersion'] = options.goal === undefined ? '1.85' : '1.90';
    const redact = (text: string) => app.redactor.text(text);
    const writeStdout = (text: string) => {
      if (!epipe.broken) process.stdout.write(text);
    };
    const emit = (event: WithoutEnvelope<HeadlessEvent>) => {
      if (options.json)
        writeStdout(JSON.stringify(redactJsonValue({...event, contractVersion, seq: ++seq}, redact)) + '\n');
    };
    const failed = (error: FutrynError) => {
      emit({type: 'turn.failed', error: {code: error.code, message: error.message}});
      if (!options.json && !epipe.broken) process.stderr.write(JSON.stringify(redactJsonValue(error, redact)) + '\n');
    };
    const goal =
      options.goal === undefined
        ? undefined
        : goalStartSpecSchema.safeParse({
            objective: options.goal,
            ...(options.maxTurns !== undefined ? {maxTurns: Math.min(options.maxTurns, GOAL_LIMITS.maxTurnsCap)} : {}),
            ...(options.maxBudgetUsd !== undefined ? {maxEstimatedCostUSD: options.maxBudgetUsd} : {}),
            ...(options.maxTimeMs !== undefined ? {maxDurationMs: options.maxTimeMs} : {}),
          });
    if (goal && (!goal.success || options.prompt !== undefined)) {
      failed(new FutrynError('INVALID_INPUT'));
      return 64;
    }
    let compiledSchema: CompiledOutputSchema | undefined;
    if (options.jsonSchema !== undefined) {
      try {
        compiledSchema = compileOutputJsonSchema(options.jsonSchema);
      } catch {
        failed(new FutrynError('INVALID_INPUT'));
        return 64;
      }
    }
    if (!options.workspace) {
      failed(new FutrynError('POLICY'));
      return goal ? 1 : 2;
    }
    let reusedVerification = false;
    const fallbackState: ExecFallbackState = {used: false};
    let firstModelFailure: ReturnType<typeof headlessSelectionFailure> | undefined;
    const client = app.createFutrynClient(
      options.workspace,
      {},
      {
        exec: {
          onFirstModelFailure: failure => {
            if (!reusedVerification) return;
            // Allow retryable network errors to fall back cleanly before latching a fatal first-model failure.
            if (failure.reason === 'network' && options.fallbackModel && !fallbackState.used) return;
            firstModelFailure = headlessSelectionFailure(failure);
            return firstModelFailure.error;
          },
        },
      },
    );
    try {
      if (options.resume) {
        client.resumeSession(options.resume);
      } else if (options.continueLatest) {
        const latest = client.listSessions()[0];
        if (latest) client.resumeSession(latest.id);
      }
    } catch (error) {
      const resolved = error instanceof FutrynError ? error : new FutrynError('NOT_FOUND');
      failed(resolved);
      if (resolved.code === 'INVALID_INPUT') return 64;
      if (resolved.code === 'STORAGE') return 1;
      return goal ? 1 : 2;
    }
    try {
      applyExecSelection(client, options);
    } catch (error) {
      const resolved = error instanceof FutrynError ? error : new FutrynError('AUTH');
      failed(resolved);
      if (resolved.code === 'INVALID_INPUT') return 64;
      if (resolved.code === 'STORAGE') return 1;
      return goal ? 1 : 2;
    }
    if (options.addDirs?.length) {
      try {
        for (const dir of options.addDirs) client.addAdditionalDirectory(dir, {persist: false});
      } catch (error) {
        failed(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT'));
        return error instanceof FutrynError && error.code === 'POLICY' ? (goal ? 1 : 2) : 64;
      }
    }
    if (!goal && (options.maxTurns !== undefined || options.maxBudgetUsd !== undefined)) {
      try {
        client.setTurnBudget({
          ...(options.maxTurns !== undefined ? {maxSteps: options.maxTurns} : {}),
          ...(options.maxBudgetUsd !== undefined ? {maxCostUSD: options.maxBudgetUsd} : {}),
        });
      } catch {
        failed(new FutrynError('INVALID_INPUT'));
        return 64;
      }
    }
    const extraInstructionParts = [
      options.systemPrompt?.trim(),
      options.appendSystemPrompt?.trim(),
      compiledSchema
        ? `Output format requirement: your final answer MUST be a single raw JSON value (no prose, no markdown fences) strictly conforming to this JSON Schema:\n${JSON.stringify(compiledSchema.schema)}`
        : undefined,
    ].filter((part): part is string => !!part);
    if (extraInstructionParts.length) {
      try {
        client.setAdditionalInstructions(extraInstructionParts.join('\n\n'));
      } catch {
        failed(new FutrynError('INVALID_INPUT'));
        return 64;
      }
    }
    timings?.mark('verifyStartedMs');
    const forceVerification = options.verifyAccount || process.env.COSMEW_EXEC_VERIFY_ACCOUNT === 'always';
    const verified = await verifyHeadlessSelection(client, runSignal, !forceVerification);
    timings?.mark('verifyFinishedMs');
    if (!verified.ok) {
      if (epipe.broken) return 0;
      failed(verified.error);
      return goal ? 1 : verified.exitCode;
    }
    reusedVerification = verified.cached === true;
    try {
      // Await missing effort metadata only if it can affect the request. Cached levels or known
      // lack of reasoning support suffice. With no preference, the provider default is usable.
      // The exec client skips advisory enrichment on send so the resolved effort stays stable.
      if (options.effort === undefined || options.effort === 'default')
        await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), runSignal);
      if (runSignal.aborted) throw new FutrynError('CANCELLED');
      if (options.effort !== undefined || options.fast) await applyExecModelPreferences(client, options, runSignal);
    } catch (error) {
      if (epipe.broken) return 0;
      failed(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT'));
      return runSignal.aborted ? 1 : 64;
    }
    client.setToolsEnabled(true);
    client.setUserInputAvailable(false);
    // A headless run never asks about repository settings: untrusted ones stay tightening-only.
    client.setSettingsTrustPrompts(false);
    client.setPromptsAvailable(interactive);
    const launchMode = options.permissions?.mode;
    if (launchMode) client.setPermissionMode(launchMode);
    // Warnings go to stderr: stdout stays the model's answer (or the JSON event stream).
    if (client.permissionMode() === 'bypassPermissions') process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
    for (const pending of client.permissionSettings().pendingTrust)
      process.stderr.write(
        `Notice: ignoring the loosening parts of ${pending.path} (untrusted repository settings: ${pending.grants.join('; ')}). Approve it once in the TUI to use them.\n`,
      );
    if (!client.status().toolsEnabled) {
      failed(new FutrynError('AUTH'));
      return goal ? 1 : 2;
    }
    timings?.mark('mcpStartedMs');
    try {
      writeMcpNotices(await app.connectMcp(runSignal));
    } catch (error) {
      if (epipe.broken) return 0;
      if (runSignal.aborted) {
        failed(error instanceof FutrynError ? error : new FutrynError('CANCELLED'));
        return 1;
      }
      process.stderr.write('Notice: MCP servers were not started.\n');
    } finally {
      timings?.mark('mcpSettledMs');
    }
    let input: ChatInput | undefined;
    let approvals = Promise.resolve();
    const unsubscribe = client.onInteractionEvent(event => {
      emit(event);
      if (event.type !== 'permission.requested') return;
      const request = event.request;
      approvals = approvals.then(async () => {
        let decision: 'once' | 'deny' = 'deny';
        if (interactive && !runSignal.aborted) {
          input ??= new ChatInput(runSignal);
          try {
            const answer = await input.ask(formatExecPermissionPrompt(request, redact));
            if (/^y(?:es)?$/i.test(answer) && !runSignal.aborted) decision = 'once';
          } catch {
            // EOF/cancellation refuses the operation.
          }
        }
        try {
          client.resolvePermission(request.approvalId, request.scopeHash, decision);
        } catch {
          // Abort/expiry may already have settled it.
        }
      });
    });

    try {
      if (goal?.success) {
        const stopGoalEvents = client.observeGoal(event => emit({type: 'goal', event}));
        if (options.fallbackModel) {
          const goalExecutor: NonNullable<Parameters<typeof client.setGoalTurnExecutor>[0]> = async (
            prompt,
            context,
            turnSignal,
          ) => {
            const runDefault = async () => {
              client.setGoalTurnExecutor(undefined);
              try {
                return await client.executeGoalTurn(prompt, context, turnSignal);
              } finally {
                client.setGoalTurnExecutor(goalExecutor);
              }
            };
            const sessionId = client.activeSession()?.id;
            const beforeRecord = sessionId ? client.getSession(sessionId) : undefined;
            const beforeRecoveryTurns = beforeRecord?.recovery?.turns.length ?? 0;
            const beforeMessages = beforeRecord?.messages.length ?? 0;
            const result = await runDefault();
            const retryableForFallback = result.errorCode === 'RATE_LIMIT' || result.errorCode === 'TRANSPORT';
            if (retryableForFallback && !fallbackState.used && !turnSignal.aborted && !runSignal.aborted) {
              const afterRecord = sessionId ? client.getSession(sessionId) : undefined;
              const newRecoveryToolActivity = (afterRecord?.recovery?.turns ?? [])
                .slice(beforeRecoveryTurns)
                .some(turn => turn.events.some(e => e.data.type === 'tool.call' || e.data.type === 'tool.result'));
              const newToolMessages = (afterRecord?.messages ?? [])
                .slice(beforeMessages)
                .some(message => message.role === 'tool');
              const hadEvidenceTools =
                (result.evidence?.modifiedFiles.length ?? 0) > 0 || (result.evidence?.openFailedChecks.length ?? 0) > 0;
              if (!newRecoveryToolActivity && !newToolMessages && !hadEvidenceTools) {
                if (switchToFallbackModel(client, options.fallbackModel, result.errorCode!, redact)) {
                  fallbackState.used = true;
                  return await runDefault();
                }
              }
            }
            return result;
          };
          client.setGoalTurnExecutor(goalExecutor);
        }
        try {
          if (runSignal.aborted) throw new FutrynError('CANCELLED');
          timings?.mark('turnSubmittedMs');
          client.startGoal(goal.data);
          const final = await runWithMcpClient(client, () => client.waitForGoal(runSignal));
          if (epipe.broken) return 0;
          if (!runSignal.aborted && firstModelFailure) {
            failed(firstModelFailure.error);
            return 1;
          }
          const summary = redact(final?.stopReason ?? final?.lastVerdict?.summary ?? 'Goal result unavailable.');
          if (options.outputLastMessage) writeLastMessage(options.outputLastMessage, summary);
          else if (!options.json) writeStdout(summary + '\n');
          if (runSignal.aborted) return 1;
          if (final?.status === 'completed') return 0;
          if (final?.status === 'blocked' || final?.status === 'budget_limited') return 4;
          return 1;
        } finally {
          if (options.fallbackModel) client.setGoalTurnExecutor(undefined);
          stopGoalEvents();
        }
      }
      return await runPromptTurnLoop({
        client,
        options,
        compiledSchema,
        runSignal,
        epipe,
        timings,
        fallbackState,
        redact,
        writeStdout,
        emit,
        failed,
      });
    } catch (error) {
      if (epipe.broken || isBrokenPipeError(error)) return 0;
      if (!runSignal.aborted && firstModelFailure) {
        failed(firstModelFailure.error);
        return firstModelFailure.exitCode;
      }
      failed(
        runSignal.aborted
          ? new FutrynError('CANCELLED')
          : error instanceof FutrynError
            ? error
            : new FutrynError('STORAGE'),
      );
      if (!runSignal.aborted && error instanceof FutrynError && error.code === 'BUDGET') return 4;
      return goal && !runSignal.aborted && error instanceof FutrynError && error.code === 'INVALID_INPUT' ? 64 : 1;
    } finally {
      unsubscribe();
      input?.close();
      await approvals;
    }
  } finally {
    epipe.dispose();
  }
}
