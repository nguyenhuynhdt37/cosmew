import {BYPASS_PERMISSIONS_WARNING, FutrynError, type HeadlessEvent} from '@cosmew/contracts';
import type {CompiledOutputSchema} from '@cosmew/models';
import type {Application} from '../bootstrap/startup';
import {writeMcpNotices} from '../mcp/user-mcp';
import type {ExecTimings} from '../shared/exec-timings';
import {headlessSelectionFailure, verifyHeadlessSelection, waitForHeadlessMetadata} from '../shared/headless';
import {redactJsonValue} from '../shared/redact-json';
import {resumeAndConfigureClient, validateGoalAndSchema, type ExecGoalSpec} from './client-config';
import {applyExecModelPreferences} from './fallback';
import type {ExecClient, ExecEmit, ExecFailed, ExecFallbackState, ExecOptions} from './types';

export type {ExecGoalSpec};
export type FirstModelFailure = ReturnType<typeof headlessSelectionFailure>;

export interface PreparedExecContext {
  client: ExecClient;
  goal?: ExecGoalSpec;
  compiledSchema?: CompiledOutputSchema;
  fallbackState: ExecFallbackState;
  getFirstModelFailure: () => FirstModelFailure | undefined;
  redact: (text: string) => string;
  writeStdout: (text: string) => void;
  emit: ExecEmit;
  failed: ExecFailed;
}

export type PrepareExecResult = {ok: true; ctx: PreparedExecContext} | {ok: false; exitCode: number};

interface PrepareExecInput {
  app: Application;
  options: ExecOptions;
  runSignal: AbortSignal;
  epipe: {readonly broken: boolean};
  interactive: boolean;
  timings?: ExecTimings;
}

function createExecEmitters(app: Application, options: ExecOptions, epipe: {readonly broken: boolean}) {
  let seq = 0;
  const contractVersion: HeadlessEvent['contractVersion'] = options.goal === undefined ? '1.85' : '1.90';
  const redact = (text: string) => app.redactor.text(text);
  const writeStdout = (text: string) => {
    if (!epipe.broken) process.stdout.write(text);
  };
  const emit: ExecEmit = event => {
    if (options.json) {
      writeStdout(JSON.stringify(redactJsonValue({...event, contractVersion, seq: ++seq}, redact)) + '\n');
    }
  };
  const failed: ExecFailed = error => {
    emit({type: 'turn.failed', error: {code: error.code, message: error.message}});
    if (!options.json && !epipe.broken) process.stderr.write(JSON.stringify(redactJsonValue(error, redact)) + '\n');
  };
  return {redact, writeStdout, emit, failed};
}

async function verifyAndApplyPreferences(
  client: ExecClient,
  input: PrepareExecInput,
  failed: ExecFailed,
  isGoal: boolean,
  onVerified: (cached: boolean) => void,
): Promise<number | undefined> {
  const {options, runSignal, epipe, timings} = input;
  timings?.mark('verifyStartedMs');
  const forceVerification = options.verifyAccount || process.env.COSMEW_EXEC_VERIFY_ACCOUNT === 'always';
  const verified = await verifyHeadlessSelection(client, runSignal, !forceVerification);
  timings?.mark('verifyFinishedMs');
  if (!verified.ok) {
    if (epipe.broken) return 0;
    failed(verified.error);
    return isGoal ? 1 : verified.exitCode;
  }
  onVerified(verified.cached === true);
  try {
    // Chỉ chờ metadata effort còn thiếu nếu nó có thể ảnh hưởng tới yêu cầu. Các mức đã cache hoặc việc đã biết
    // không hỗ trợ reasoning là đủ. Khi không chọn tùy chọn, có thể dùng mặc định của provider.
    if (options.effort === undefined || options.effort === 'default')
      await waitForHeadlessMetadata(client.refreshModelMetadata({effortOnly: true}), runSignal);
    if (runSignal.aborted) throw new FutrynError('CANCELLED');
    if (options.effort !== undefined || options.fast) await applyExecModelPreferences(client, options, runSignal);
  } catch (error) {
    if (epipe.broken) return 0;
    failed(error instanceof FutrynError ? error : new FutrynError('INVALID_INPUT'));
    return runSignal.aborted ? 1 : 64;
  }
  return undefined;
}

async function configureRuntimeAndMcp(
  client: ExecClient,
  input: PrepareExecInput,
  failed: ExecFailed,
  isGoal: boolean,
): Promise<number | undefined> {
  const {app, options, runSignal, epipe, interactive, timings} = input;
  client.setToolsEnabled(true);
  client.setUserInputAvailable(false);
  // Lần chạy headless không bao giờ hỏi về settings của repository: tệp chưa tin cậy chỉ được siết chặt quyền.
  client.setSettingsTrustPrompts(false);
  client.setPromptsAvailable(interactive);
  const launchMode = options.permissions?.mode;
  if (launchMode) client.setPermissionMode(launchMode);
  // Cảnh báo đi ra stderr: stdout chỉ dành cho câu trả lời của model (hoặc luồng sự kiện JSON).
  if (client.permissionMode() === 'bypassPermissions') process.stderr.write(`${BYPASS_PERMISSIONS_WARNING}\n`);
  for (const pending of client.permissionSettings().pendingTrust) {
    process.stderr.write(
      `Notice: ignoring the loosening parts of ${pending.path} (untrusted repository settings: ${pending.grants.join('; ')}). Approve it once in the TUI to use them.\n`,
    );
  }
  if (!client.status().toolsEnabled) {
    failed(new FutrynError('AUTH'));
    return isGoal ? 1 : 2;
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
  return undefined;
}

/** Kiểm tra đầu vào exec, mở và cấu hình SDK client, xác minh tài khoản và kết nối MCP người dùng. */
export async function prepareExecSession(input: PrepareExecInput): Promise<PrepareExecResult> {
  const emitters = createExecEmitters(input.app, input.options, input.epipe);
  const validated = validateGoalAndSchema(input.options, emitters.failed);
  if (!validated.ok) return validated;

  let reusedVerification = false;
  const fallbackState: ExecFallbackState = {used: false};
  let firstModelFailure: FirstModelFailure | undefined;
  const client = input.app.createFutrynClient(
    input.options.workspace!,
    {},
    {
      exec: {
        onFirstModelFailure: failure => {
          if (!reusedVerification) return;
          // Cho phép các lỗi mạng có thể thử lại fallback gọn gàng trước khi chốt lỗi nghiêm trọng của model đầu tiên.
          if (failure.reason === 'network' && input.options.fallbackModel && !fallbackState.used) return;
          firstModelFailure = headlessSelectionFailure(failure);
          return firstModelFailure.error;
        },
      },
    },
  );

  const isGoal = Boolean(validated.goal);
  const configError = resumeAndConfigureClient(
    client,
    input.options,
    validated.goal,
    validated.compiledSchema,
    emitters.failed,
  );
  if (configError !== undefined) return {ok: false, exitCode: configError};

  const verifyError = await verifyAndApplyPreferences(client, input, emitters.failed, isGoal, cached => {
    reusedVerification = cached;
  });
  if (verifyError !== undefined) return {ok: false, exitCode: verifyError};

  const runtimeError = await configureRuntimeAndMcp(client, input, emitters.failed, isGoal);
  if (runtimeError !== undefined) return {ok: false, exitCode: runtimeError};

  return {
    ok: true,
    ctx: {
      client,
      goal: validated.goal,
      compiledSchema: validated.compiledSchema,
      fallbackState,
      getFirstModelFailure: () => firstModelFailure,
      ...emitters,
    },
  };
}
