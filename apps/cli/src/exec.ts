import {closeSync, constants, openSync, readFileSync, realpathSync, statSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {
  BYPASS_PERMISSIONS_WARNING,
  FutrynError,
  formatResumeVerificationNotice,
  projectVerificationCheckStatus,
  isBlockingVerificationQaFailure,
  GOAL_LIMITS,
  goalStartSpecSchema,
  parseDurationMs,
  verificationModeSchema,
  verificationQaModeSchema,
  verificationQaModelSchema,
  type HeadlessEvent,
  type VerificationMode,
  type VerificationQaMode,
  type VerificationQaModel,
  type VerificationVerdict,
} from '@cosmew/contracts';
import {compileOutputJsonSchema, extractStructuredJson, type CompiledOutputSchema} from '@cosmew/models';
import {
  PERMISSION_CLI_OPTIONS,
  resolvePermissionFlags,
  startup,
  type Application,
  type LaunchPermissionFlags,
} from './bootstrap/startup';
import {
  headlessSelectionFailure,
  redactJsonValue,
  verifyHeadlessSelection,
  waitForHeadlessMetadata,
} from './bootstrap/headless';
import {writeMcpNotices} from './bootstrap/mcp';
import {ExecTimings} from './exec-timings';
import {ChatInput} from './input';

export {redactJsonValue} from './bootstrap/headless';

type WithoutEnvelope<T> = T extends unknown ? Omit<T, 'seq' | 'contractVersion'> : never;

export interface ExecOptions {
  prompt?: string;
  goal?: string;
  maxTimeMs?: number;
  workspace?: string;
  /** Claude Code launch flags (`--permission-mode`, `--dangerously-skip-permissions`, `--allowedTools`, `--disallowedTools`). */
  permissions?: LaunchPermissionFlags;
  json: boolean;
  verify?: VerificationMode;
  verifyQa?: VerificationQaMode;
  verifyQaModel?: VerificationQaModel;
  verifyAccount?: boolean;
  account?: string;
  model?: string;
  effort?: string;
  fast?: boolean;
  /** Optional fallback model ID used once if the primary model fails with RATE_LIMIT/TRANSPORT before any tool executes. */
  fallbackModel?: string;
  outputLastMessage?: string;
  /** Raw JSON Schema string (or `@path/to/schema.json` resolved by CLI) enforced on the final answer (ADR 0124). */
  jsonSchema?: string;
  /** Maximum model/tool steps (`TurnBudget.maxSteps`). */
  maxTurns?: number;
  /** Maximum estimated/reported spend in USD (`TurnBudget.maxCostUSD` & pre-flight cap). */
  maxBudgetUsd?: number;
  /** Additional task-specific system guidance for CI/CD runs (stays below host/security rules). */
  systemPrompt?: string;
  /** Appended task-specific system guidance for CI/CD runs (stays below host/security rules). */
  appendSystemPrompt?: string;
  /** Additional working directories granted for this headless session. */
  addDirs?: string[];
  /** Resume a specific workspace session ID before sending the prompt. */
  resume?: string;
  /** Resume the most recent workspace session before sending the prompt. */
  continueLatest?: boolean;
}

const HELP = `cosmew exec <prompt|-|--goal <objective>> [--cd|-C <dir>] [--json]
  [--permission-mode default|acceptEdits|plan|bypassPermissions] [--dangerously-skip-permissions]
  [--allowedTools <rules>] [--disallowedTools <rules>]
  [--output-last-message|-o <file>] [--account <id-or-alias>] [--model <id>] [--fallback-model <id>]
  [--effort <level|default>] [--fast]
  [--verify-account] [--verify off|light|strict|adaptive] [--verify-qa off|readonly|interactive] [--verify-qa-model <modelId>]
  [--json-schema <json-or-@file>] [--max-turns <1..200>] [--max-budget-usd <usd>]
  [--max-time <1m..8h> (with --goal)]
  [--system-prompt <text>] [--append-system-prompt <text>]
  [--add-dir <dir>]... [--resume <session-id> | --continue]
Explicit --cd grants folder consent. Like \`claude -p\`, there is no one to ask without a TTY: anything that would
prompt is denied (file edits in default mode, commands outside the sandbox, new network domains). --allowedTools /
--disallowedTools take comma or space separated rules such as "Bash(npm test:*) Edit". --dangerously-skip-permissions
(bypassPermissions) approves everything without asking; the OS sandbox and deny rules still apply. Settings come from
~/.cosmew/settings.json and the project's .cosmew/settings.json / settings.local.json; repository settings that loosen
anything are ignored here unless approved earlier in the TUI.
--verify-account or COSMEW_EXEC_VERIFY_ACCOUNT=always checks provider access before the turn, even with a recent verification.
Exit: 0 complete, 1 turn failure/cancelled/provider authentication, 2 no account or model selection/consent, 3 Strict/Adaptive verification criteria unmet or provider billing, 4 goal blocked or budget limited, 64 invalid arguments.
`;

function loadJsonSchemaArg(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new FutrynError('INVALID_INPUT');
  if (!trimmed.startsWith('@')) return trimmed;
  const filePath = resolve(trimmed.slice(1));
  const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const content = readFileSync(fd, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > 256 * 1024) throw new FutrynError('INVALID_INPUT');
    return content;
  } finally {
    closeSync(fd);
  }
}

/** Model IDs preserve provider spelling, including case, slash, and colon; `accountId:modelId` splits only for configured account IDs. */
export function parseQaModelId(raw: string, accountIds: readonly string[] = []): VerificationQaModel {
  if (!raw || /[\s\p{Cc}\p{Cf}]/u.test(raw) || raw.startsWith('-')) throw new FutrynError('INVALID_INPUT');
  const colon = raw.indexOf(':');
  const accountId = colon > 0 ? raw.slice(0, colon) : undefined;
  const candidate =
    accountId !== undefined && accountIds.includes(accountId)
      ? {accountId, modelId: raw.slice(colon + 1)}
      : {modelId: raw};
  const parsed = verificationQaModelSchema.safeParse(candidate);
  if (!parsed.success) throw new FutrynError('INVALID_INPUT');
  return parsed.data;
}

/** Own lifecycle so invalid exec arguments never open state or enter an interactive command. */
export async function execCli(args: string[]): Promise<number> {
  let options: ExecOptions;
  let rawVerifyQaModel: string | undefined;
  try {
    const {values, positionals} = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        cd: {type: 'string', short: 'C'},
        ...PERMISSION_CLI_OPTIONS,
        json: {type: 'boolean'},
        goal: {type: 'string'},
        'max-time': {type: 'string'},
        verify: {type: 'string'},
        'verify-account': {type: 'boolean'},
        'verify-qa': {type: 'string'},
        'verify-qa-model': {type: 'string'},
        'output-last-message': {type: 'string', short: 'o'},
        account: {type: 'string'},
        model: {type: 'string'},
        effort: {type: 'string'},
        fast: {type: 'boolean'},
        'fallback-model': {type: 'string'},
        'json-schema': {type: 'string'},
        'max-turns': {type: 'string'},
        'max-budget-usd': {type: 'string'},
        'system-prompt': {type: 'string'},
        'append-system-prompt': {type: 'string'},
        'add-dir': {type: 'string', multiple: true},
        resume: {type: 'string'},
        continue: {type: 'boolean'},
        help: {type: 'boolean', short: 'h'},
      },
    });
    if (values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    if (values.goal === undefined) {
      if (positionals.length !== 1 || !positionals[0]?.trim()) throw new FutrynError('INVALID_INPUT');
    } else if (positionals.length || !goalStartSpecSchema.safeParse({objective: values.goal}).success) {
      throw new FutrynError('INVALID_INPUT');
    }
    let maxTimeMs: number | undefined;
    if (values['max-time'] !== undefined) {
      maxTimeMs = parseDurationMs(values['max-time'], {
        minIntervalMs: GOAL_LIMITS.minDurationMs,
        maxIntervalMs: GOAL_LIMITS.maxDurationMs,
      });
      if (values.goal === undefined || maxTimeMs === undefined) throw new FutrynError('INVALID_INPUT');
    }
    if (values.resume && values.continue) throw new FutrynError('INVALID_INPUT');
    const permissionFlags = resolvePermissionFlags(values);
    const workspace = values.cd === undefined ? undefined : realpathSync(resolve(values.cd));
    if (workspace && !statSync(workspace).isDirectory()) throw new FutrynError('INVALID_INPUT');
    for (const value of [
      values.cd,
      values.account,
      values.model,
      values.effort,
      values['fallback-model'],
      values['output-last-message'],
      values['system-prompt'],
      values['append-system-prompt'],
      values.resume,
    ])
      if (value !== undefined && !value.trim()) throw new FutrynError('INVALID_INPUT');
    const addDirs = values['add-dir']?.map(dir => dir.trim());
    if (addDirs?.some(dir => !dir)) throw new FutrynError('INVALID_INPUT');
    let maxTurns: number | undefined;
    if (values['max-turns'] !== undefined) {
      if (!/^\d+$/.test(values['max-turns'].trim())) throw new FutrynError('INVALID_INPUT');
      maxTurns = Number(values['max-turns'].trim());
      if (!Number.isSafeInteger(maxTurns) || maxTurns < 1 || maxTurns > 200) throw new FutrynError('INVALID_INPUT');
    }
    let maxBudgetUsd: number | undefined;
    if (values['max-budget-usd'] !== undefined) {
      maxBudgetUsd = Number(values['max-budget-usd'].trim());
      if (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 1000)
        throw new FutrynError('INVALID_INPUT');
    }
    const jsonSchema = values['json-schema'] !== undefined ? loadJsonSchemaArg(values['json-schema']) : undefined;
    if (jsonSchema !== undefined) compileOutputJsonSchema(jsonSchema);
    rawVerifyQaModel = values['verify-qa-model'];
    options = {
      prompt: positionals[0],
      goal: values.goal,
      maxTimeMs,
      workspace,
      permissions: permissionFlags,
      json: values.json ?? false,
      verify: values.verify === undefined ? undefined : verificationModeSchema.parse(values.verify),
      verifyQa: verificationQaModeSchema.optional().parse(values['verify-qa']),
      verifyQaModel: rawVerifyQaModel === undefined ? undefined : parseQaModelId(rawVerifyQaModel),
      account: values.account,
      model: values.model,
      effort: values.effort,
      fast: values.fast,
      verifyAccount: values['verify-account'],
      fallbackModel: values['fallback-model'],
      outputLastMessage: values['output-last-message'],
      jsonSchema,
      maxTurns,
      maxBudgetUsd,
      systemPrompt: values['system-prompt'],
      appendSystemPrompt: values['append-system-prompt'],
      addDirs,
      resume: values.resume,
      continueLatest: values.continue ?? false,
    };
  } catch {
    process.stderr.write(HELP);
    return 64;
  }
  const timings = options.json && process.env.COSMEW_EXEC_TIMINGS === '1' ? new ExecTimings() : undefined;
  timings?.mark('cliParsedMs');
  const interactive = !!process.stdin.isTTY && options.prompt !== '-';
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort();
    if (options.prompt === '-') process.stdin.destroy();
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let app: Application | undefined;
  try {
    if (options.prompt === '-') {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of process.stdin) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 1_048_576) throw new FutrynError('INVALID_INPUT');
        chunks.push(Buffer.from(chunk));
      }
      if (controller.signal.aborted) throw new FutrynError('CANCELLED');
      options.prompt = Buffer.concat(chunks).toString('utf8');
      if (!options.prompt.trim()) return 64;
    }
    timings?.mark('startupStartedMs');
    app = startup(undefined, {permissions: options.permissions ?? {}, execTimings: timings});
    timings?.mark('applicationReadyMs');
    for (const notice of app.takeStartupNotices()) process.stderr.write(`Notice: ${notice}\n`);
    await app.migrationCleanup;
    if (rawVerifyQaModel !== undefined) {
      options.verifyQaModel = parseQaModelId(
        rawVerifyQaModel,
        app.accounts.list().map(account => account.id),
      );
    }
    return await runExec(app, options, controller.signal, interactive, timings);
  } catch (error) {
    const safe = controller.signal.aborted
      ? new FutrynError('CANCELLED')
      : error instanceof FutrynError
        ? error
        : new FutrynError('STORAGE');
    process.stderr.write(JSON.stringify(safe) + '\n');
    return safe.code === 'INVALID_INPUT' ? 64 : 1;
  } finally {
    timings?.finishTurn();
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    try {
      try {
        await app?.shutdownCommands();
      } finally {
        app?.db.close();
      }
      if (app) timings?.mark('shutdownFinishedMs');
    } finally {
      if (timings) process.stdout.write(JSON.stringify(timings.record()) + '\n');
    }
  }
}

function writeLastMessage(path: string, text: string): void {
  // User-chosen path relative to the caller's cwd (as `codex exec -o`). A repository-planted
  // symlink must not redirect this host-side write, so the final component is never followed.
  const fd = openSync(
    resolve(path),
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, text + '\n');
  } finally {
    closeSync(fd);
  }
}

/** Resolve preferences through the selected model's SDK capabilities, with no persisted preference writes. */
export async function applyExecModelPreferences(
  client: Pick<
    ReturnType<Application['createFutrynClient']>,
    'refreshModelMetadata' | 'setReasoningEffort' | 'setFastMode'
  >,
  options: Pick<ExecOptions, 'effort' | 'fast'>,
  signal?: AbortSignal,
): Promise<void> {
  // Explicit levels need the model's supported effort list. The SDK refreshes only when
  // that list could be missing from the local catalog.
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  if (options.effort !== undefined && options.effort !== 'default')
    await waitForHeadlessMetadata(client.refreshModelMetadata(), signal);
  if (signal?.aborted) throw new FutrynError('CANCELLED');
  if (options.effort !== undefined) client.setReasoningEffort(options.effort, {scope: 'session'});
  if (options.fast) client.setFastMode(true);
}

/** Runs the SDK agent loop; filesystem/process/network tools remain owned by ToolDispatcher. */
export async function runExec(
  app: Application,
  options: ExecOptions,
  signal?: AbortSignal,
  interactive = false,
  timings?: ExecTimings,
): Promise<number> {
  let seq = 0;
  // Off retains the existing JSONL envelope for chat and goal execution.
  let contractVersion: HeadlessEvent['contractVersion'] = options.goal === undefined ? '1.85' : '1.90';
  const redact = (text: string) => app.redactor.text(text);
  const emit = (event: WithoutEnvelope<HeadlessEvent>) => {
    if (options.json)
      process.stdout.write(JSON.stringify(redactJsonValue({...event, contractVersion, seq: ++seq}, redact)) + '\n');
  };
  const failed = (error: FutrynError) => {
    emit({type: 'turn.failed', error: {code: error.code, message: error.message}});
    if (!options.json) process.stderr.write(JSON.stringify(redactJsonValue(error, redact)) + '\n');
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
  let firstModelFailure: ReturnType<typeof headlessSelectionFailure> | undefined;
  const client = app.createFutrynClient(
    options.workspace,
    {},
    {
      exec: {
        onFirstModelFailure: failure => {
          if (!reusedVerification) return;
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
  } catch {
    failed(new FutrynError('NOT_FOUND'));
    return goal ? 1 : 2;
  }
  try {
    if (options.account) client.useAccount(options.account);
    if (options.model) client.selectModel(options.model);
    if (options.verify !== undefined) client.setVerificationMode(options.verify, 'run');
    else if (options.verifyQa && options.verifyQa !== 'off' && client.verification().mode === 'off')
      client.setVerificationMode('adaptive', 'run');
    if (client.verification().mode !== 'off') contractVersion = '1.98';
  } catch {
    failed(new FutrynError('AUTH'));
    return goal ? 1 : 2;
  }
  if (options.verifyQa !== undefined || options.verifyQaModel !== undefined) {
    try {
      const qaModel =
        options.verifyQaModel &&
        options.verifyQaModel.accountId === undefined &&
        options.verifyQaModel.modelId.includes(':')
          ? parseQaModelId(
              options.verifyQaModel.modelId,
              client.listAccounts().map(account => account.id),
            )
          : options.verifyQaModel;
      await client.setVerificationOptions({
        ...(options.verifyQa === undefined ? {} : {qaSubagent: options.verifyQa}),
        ...(qaModel ? {qaModel} : {}),
      });
    } catch {
      failed(new FutrynError('INVALID_INPUT'));
      return 64;
    }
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
  const verified = await verifyHeadlessSelection(client, signal, !forceVerification);
  timings?.mark('verifyFinishedMs');
  if (!verified.ok) {
    failed(verified.error);
    return goal ? 1 : verified.exitCode;
  }
  reusedVerification = verified.cached === true;
  try {
    // Await missing effort metadata only if it can affect the request. Cached levels or known
    // lack of reasoning support suffice. With no preference, the provider default is usable.
    // The exec client skips advisory enrichment on send so the resolved effort stays stable.
    if (options.effort === undefined || options.effort === 'default')
      await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), signal);
    if (signal?.aborted) throw new FutrynError('CANCELLED');
    if (options.effort !== undefined || options.fast) await applyExecModelPreferences(client, options, signal);
  } catch (error) {
    failed(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT'));
    return signal?.aborted ? 1 : 64;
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
    writeMcpNotices(await app.connectMcp(signal));
  } catch (error) {
    if (signal?.aborted) {
      failed(error instanceof FutrynError ? error : new FutrynError('CANCELLED'));
      return 1;
    }
    process.stderr.write('Notice: MCP servers were not started.\n');
  } finally {
    timings?.mark('mcpSettledMs');
  }
  if (client.verification().mode !== 'off' && (options.resume || options.continueLatest) && client.activeSession()) {
    const recovered = await client.checkVerificationFreshness();
    if (recovered.verdict) {
      if (options.json)
        emit({
          type: 'verification',
          phase: 'restored',
          verdict: recovered.verdict,
          freshness: recovered.freshness,
        });
      else {
        const notice = formatResumeVerificationNotice(recovered);
        if (notice) process.stderr.write(redact(notice) + '\n');
      }
    }
  }
  let input: ChatInput | undefined;
  let approvals = Promise.resolve();
  const unsubscribe = client.onInteractionEvent(event => {
    emit(event);
    if (event.type !== 'permission.requested') return;
    const request = event.request;
    approvals = approvals.then(async () => {
      let decision: 'once' | 'deny' = 'deny';
      if (interactive && !signal?.aborted) {
        input ??= new ChatInput(signal);
        try {
          const prefix = request.subagent
            ? `[Subagent ${request.subagent.agentType} (${request.subagent.description})] `
            : '';
          const answer = await input.ask(
            app.redactor.text(`${prefix}${request.action} → ${request.target}. Allow once? [y/N]`),
          );
          if (/^y(?:es)?$/i.test(answer) && !signal?.aborted) decision = 'once';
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
  let fallbackUsed = false;
  try {
    if (goal?.success) {
      const stopGoalEvents = client.observeGoal(event => emit({type: 'goal', event}));
      try {
        if (signal?.aborted) throw new FutrynError('CANCELLED');
        timings?.mark('turnSubmittedMs');
        client.startGoal(goal.data);
        const final = await client.waitForGoal(signal);
        if (!signal?.aborted && firstModelFailure) {
          failed(firstModelFailure.error);
          return 1;
        }
        const summary = redact(final?.stopReason ?? final?.lastVerdict?.summary ?? 'Goal result unavailable.');
        if (options.outputLastMessage) writeLastMessage(options.outputLastMessage, summary);
        else if (!options.json) process.stdout.write(summary + '\n');
        if (signal?.aborted) return 1;
        if (final?.status === 'completed') return 0;
        if (final?.status === 'blocked' || final?.status === 'budget_limited') return 4;
        return 1;
      } finally {
        stopGoalEvents();
      }
    }
    let gatingVerdict: VerificationVerdict | undefined;
    let latestVerdict: VerificationVerdict | undefined;
    const runTurn = async (message: string) => {
      let sawToolActivity = false;
      const execute = async () => {
        let text = '';
        let roundStart = 0;
        let roundHadTools = false;
        let provisionalText = '';
        timings?.mark('turnSubmittedMs');
        for await (const event of client.sendMessage(message, {
          signal,
          ...(options.maxBudgetUsd !== undefined ? {maxEstimatedCostUSD: options.maxBudgetUsd} : {}),
        })) {
          if (event.type === 'started') {
            // Text-only continuations extend the answer, including splits inside a JSON value.
            // A tool round is commentary leading into a fresh answer.
            if (roundHadTools) text = '';
            roundStart = text.length;
            roundHadTools = false;
          }
          if (event.type === 'verification.updated' && event.continuing) {
            if (!compiledSchema && text) provisionalText += text + '\n\n';
            text = '';
          }
          if (event.type === 'responseDiscarded') text = text.slice(0, roundStart);
          if (event.type === 'toolCallComplete' || event.type === 'toolResult') {
            roundHadTools = true;
            sawToolActivity = true;
          }
          if (event.type === 'textDelta') {
            if (compiledSchema && event.source !== undefined) {
              if (event.source !== 'host-verification')
                process.stderr.write(app.redactor.text(event.text.trim()) + '\n');
            } else text += event.text;
          }
          if (event.type === 'lesson.learned' && !options.json) process.stderr.write(event.message + '\n');
          if (event.type === 'context.compacted' && !options.json)
            process.stderr.write(
              `[context compacted (${event.strategy}): ~${event.tokensBefore} -> ~${event.tokensAfter} tokens]\n`,
            );
          if (event.type === 'verification.started')
            emit({type: 'verification', phase: 'started', verdict: event.verdict});
          else if (event.type === 'verification.updated') {
            if (!options.json && event.verdict.qaActivity) {
              const check = projectVerificationCheckStatus({
                mode: event.verdict.mode,
                settingsMode: event.verdict.mode,
                verdict: event.verdict,
              });
              process.stderr.write(redact(check.shortLabel) + '\n');
            }
            emit({
              type: 'verification',
              phase: 'updated',
              verdict: event.verdict,
              ...(event.continuing ? {continuing: true} : {}),
            });
          } else if (event.type === 'verification.completed') {
            const {verdict} = event;
            latestVerdict = verdict;
            if (
              (verdict.status === 'fail' && isBlockingVerificationQaFailure(verdict.exploratory)) ||
              (verdict.mode === 'strict' && verdict.passed < verdict.required) ||
              (verdict.mode === 'adaptive' &&
                verdict.criteria.some(
                  criterion => criterion.binding && criterion.requiresFreshEvidence && criterion.status !== 'pass',
                ))
            )
              gatingVerdict ??= verdict;
            emit({type: 'verification', phase: 'completed', verdict});
          } else emit(event);
        }
        return provisionalText + text;
      };
      try {
        return await execute();
      } catch (error) {
        const retryableForFallback =
          error instanceof FutrynError && (error.code === 'RATE_LIMIT' || error.code === 'TRANSPORT');
        if (
          options.fallbackModel &&
          !fallbackUsed &&
          !sawToolActivity &&
          !signal?.aborted &&
          retryableForFallback &&
          options.fallbackModel !== client.status().selection?.modelId
        ) {
          fallbackUsed = true;
          process.stderr.write(
            `Notice: primary model failed (${error.code}); retrying once with fallback model ${app.redactor.text(options.fallbackModel)}.\n`,
          );
          client.selectModel(options.fallbackModel);
          return await execute();
        }
        throw error;
      }
    };
    const drainBackgroundTasks = async (finalText: string) => {
      let noticed = false;
      let wake: (() => void) | undefined;
      const notice = () => {
        noticed = true;
        wake?.();
      };
      const stopNotices = client.onSubagentNotice(notice);
      const stopTaskNotices = client.onBackgroundTaskEvent(event => {
        if (event.type === 'task.finished') notice();
      });
      const abortWake = () => wake?.();
      signal?.addEventListener('abort', abortWake);
      try {
        while (!signal?.aborted) {
          let queued = client.takeQueuedMessage();
          if (queued === undefined) {
            const running = client.backgroundTasks().filter(task => task.status === 'running');
            if (!running.length) break;
            if (running.every(task => task.kind === 'shell' && task.tty)) {
              // With only interactive terminals left, no one in exec can supply their input.
              await Promise.all(running.map(task => client.stopBackgroundTask(task.id, {notifyParent: false})));
              if (signal?.aborted) break;
              // A terminal could have exited naturally before its stop took effect.
              queued = client.takeQueuedMessage();
              if (queued === undefined) break;
            }
          }
          if (queued !== undefined) {
            finalText = await runTurn(queued);
            continue;
          }
          // Pipe shells and background subagents still deliver through the durable inbox.
          await new Promise<void>(resolve => {
            wake = resolve;
            const timer = setTimeout(resolve, 500);
            if (noticed) resolve();
            void Promise.resolve().then(() => timer.unref?.());
          });
          wake = undefined;
          noticed = false;
        }
      } finally {
        stopNotices();
        stopTaskNotices();
        signal?.removeEventListener('abort', abortWake);
      }
      if (signal?.aborted) throw new FutrynError('CANCELLED');
      return finalText;
    };
    let finalText = await drainBackgroundTasks(await runTurn(options.prompt!));
    const verdict = gatingVerdict ?? latestVerdict;
    if (contractVersion !== '1.85' && verdict && (!options.json || compiledSchema)) {
      const check = projectVerificationCheckStatus({
        mode: verdict.mode,
        settingsMode: client.verification().settingsMode,
        verdict,
      });
      process.stderr.write(redact(`Verification (${verdict.mode}) ${check.shortLabel}. ${check.detail}`) + '\n');
    }
    if (compiledSchema) {
      const checkOutput = () => {
        const extracted = extractStructuredJson(finalText);
        if (!extracted.ok) return {ok: false as const, reason: extracted.reason};
        const valid = compiledSchema.validate(extracted.value);
        if (!valid.ok) return {ok: false as const, reason: valid.summary};
        return {ok: true as const, canonicalText: extracted.canonicalText};
      };
      let checked = checkOutput();
      if (!checked.ok && !signal?.aborted) {
        const mode = client.verification().mode;
        if (mode !== 'off') client.setVerificationMode('off', 'run');
        try {
          finalText = await drainBackgroundTasks(
            await runTurn(
              `Your previous answer did not satisfy the required JSON Schema (${checked.reason}). Return ONLY a valid raw JSON value matching the schema, with no prose or markdown fences.`,
            ),
          );
        } finally {
          if (mode !== 'off') client.setVerificationMode(mode, 'run');
        }
        checked = checkOutput();
      }
      if (!checked.ok) {
        const err = new FutrynError('PROTOCOL');
        err.message = `Structured output failed JSON Schema validation: ${checked.reason}`;
        throw err;
      }
      finalText = checked.canonicalText;
    }
    const text = app.redactor.text(finalText);
    if (options.outputLastMessage) writeLastMessage(options.outputLastMessage, text);
    if (!options.json) process.stdout.write(text + '\n');
    emit({type: 'turn.completed'});
    return gatingVerdict ? 3 : 0;
  } catch (error) {
    if (!signal?.aborted && firstModelFailure) {
      failed(firstModelFailure.error);
      return firstModelFailure.exitCode;
    }
    failed(
      signal?.aborted
        ? new FutrynError('CANCELLED')
        : error instanceof FutrynError
          ? error
          : new FutrynError('STORAGE'),
    );
    return goal && !signal?.aborted && error instanceof FutrynError && error.code === 'INVALID_INPUT' ? 64 : 1;
  } finally {
    unsubscribe();
    input?.close();
    await approvals;
  }
}
