import {resolve} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {isSlashCommandInput, parseSlashCommand} from '@cosmew/sdk';
import {terminalText} from '@cosmew/security';
import type {Application} from '../../bootstrap/startup';
import {readBoundedStdin} from '../../exec/format';
import {runWithMcpClient} from '../../mcp/interactions/roots';
import {ChatInput} from '../../shared/input';
import {connectUserMcp, fail, numberOption, output, str, writeStdout, type CliOptions} from '../main-options';
import {handleChatSlashCommand, type ChatSlashContext} from './slash';

interface ReplLimits {
  maxOutput: number | undefined;
  estimatedBudget: number | undefined;
}

function parseReplLimits(options: CliOptions): ReplLimits {
  // Bỏ trống: dùng giới hạn đầu ra gốc của model (Codex không gửi giới hạn).
  const maxOutput =
    str(options, 'max-output-tokens') === undefined ? undefined : numberOption(options, 'max-output-tokens', 0);
  if (maxOutput !== undefined && maxOutput < 1) fail();
  const budgetInput = str(options, 'max-estimated-cost-usd');
  const estimatedBudget = budgetInput === undefined ? undefined : Number(budgetInput);
  if (
    estimatedBudget !== undefined &&
    (!Number.isFinite(estimatedBudget) || estimatedBudget <= 0 || estimatedBudget > 1000)
  ) {
    fail();
  }
  return {maxOutput, estimatedBudget};
}

function applyInitialChatSelection(app: Application, options: CliOptions, project: string | undefined): void {
  const requestedAccount = str(options, 'account');
  const requestedModel = str(options, 'model');
  if (!requestedAccount && !requestedModel) return;
  const setupClient = app.createFutrynClient(resolve('.'));
  if (requestedAccount) setupClient.useAccount(requestedAccount);
  if (requestedModel) {
    const targetAccount = requestedAccount ? app.resolveAccount(requestedAccount) : app.resolveAccount(undefined);
    const model =
      app
        .catalog(targetAccount)
        .cached()
        .find(m => m.id === requestedModel) ?? app.catalog(targetAccount).manual(requestedModel);
    app.router.select(targetAccount, model, project);
  }
}

function createReplSessionState(app: Application, options: CliOptions, project: string | undefined, single: boolean) {
  const requestedAccount = str(options, 'account');
  const requestedModel = str(options, 'model');
  let conversation: ReturnType<Application['conversation']> | undefined;
  let conversationAccountId: string | undefined;
  let fastMode = false;
  let sessionClient: ReturnType<Application['createFutrynClient']> | undefined;

  const telemetryClient = () => {
    if (!sessionClient || sessionClient.activeSession()?.id !== conversation?.id) {
      sessionClient = app.createFutrynClient(resolve('.'));
      if (conversation) sessionClient.resumeSession(conversation.id);
    }
    return sessionClient;
  };
  const clearConversation = () => {
    sessionClient = undefined;
    conversation = undefined;
    conversationAccountId = undefined;
    fastMode = false;
  };
  const resetConversation = (resumeTarget?: string) => {
    clearConversation();
    if (resumeTarget) {
      if (requestedAccount || requestedModel) {
        const nextSelection = app.router.resolve(project);
        app.resumeConversation(resumeTarget);
        app.conversations.updateSelection(resumeTarget, nextSelection);
      }
      conversation = app.resumeConversation(resumeTarget);
      conversationAccountId = app.conversations.get(resumeTarget)?.selection.accountId;
      return;
    }
    try {
      const selection = app.router.resolve(project);
      conversation = app.conversation(project);
      conversationAccountId = selection.accountId;
    } catch (e) {
      if (single || !(e instanceof FutrynError) || !['AUTH', 'POLICY', 'NOT_FOUND'].includes(e.code)) throw e;
    }
  };

  const resumeId = str(options, 'resume');
  if (resumeId) resetConversation(resumeId);
  else if (options.continue === true) resetConversation(app.createFutrynClient(resolve('.')).listSessions()[0]?.id);
  else resetConversation();

  return {
    telemetryClient,
    getConversation: () => conversation,
    getConversationAccountId: () => conversationAccountId,
    setConversation: (next: ReturnType<Application['conversation']> | undefined, accountId: string | undefined) => {
      conversation = next;
      conversationAccountId = accountId;
    },
    getFastMode: () => fastMode,
    setFastMode: (enabled: boolean) => {
      fastMode = enabled;
    },
    clearConversation,
    resetConversation,
  };
}

async function sendReplMessage(
  app: Application,
  state: ReturnType<typeof createReplSessionState>,
  options: CliOptions,
  signal: AbortSignal,
  limits: ReplLimits,
  message: string,
): Promise<void> {
  if (!message.trim()) return;
  const conversation = state.getConversation();
  if (!conversation) return output(app, 'Chưa có tài khoản/model đang dùng. Gõ /login để bắt đầu.');

  let text = '';
  let responseStart = 0;
  let final: unknown;
  const streamRedactor = app.redactor.stream();
  const client = state.telemetryClient();
  const {reasoningEffort, fastModeSupported} = client.status();
  await runWithMcpClient(client, async () => {
    const events = conversation.send(
      message,
      signal,
      limits.maxOutput,
      limits.estimatedBudget,
      reasoningEffort ?? undefined,
      undefined,
      undefined,
      state.getFastMode() && fastModeSupported ? true : undefined,
    );
    for await (const event of events) {
      if (event.type === 'started') responseStart = text.length;
      if (event.type === 'textDelta') {
        text += event.text;
        if (!options.json) writeStdout(terminalText(streamRedactor.push(event.text)));
      }
      // Văn bản đã in không thể thu hồi: đánh dấu vô hiệu để không bao giờ bị đọc như một phần câu trả lời (ADR 0033).
      if (event.type === 'responseDiscarded') {
        text = text.slice(0, responseStart);
        if (!options.json) {
          writeStdout(
            terminalText(streamRedactor.finish()) +
              `\n[${event.reason === 'retry' ? `Reconnecting... ${event.attempt ?? 1}/${event.maxRetries ?? '?'}; partial output above discarded` : 'preempted; partial output above discarded'}]\n`,
          );
        }
      }
      if (event.type === 'inputDeferred' && process.stderr.isTTY) {
        process.stderr.write(
          `[${event.steerIds.length} accepted instruction(s) deferred to the next turn: ${event.reason}]\n`,
        );
      }
      if (event.type === 'completed') final = event;
    }
  });
  if (options.json) output(app, {conversationId: conversation.id, text, result: final}, true);
  else {
    writeStdout(terminalText(streamRedactor.finish()) + '\n');
    if (process.stderr.isTTY) process.stderr.write(JSON.stringify(final) + '\n');
  }
}

export async function runChatRepl(
  app: Application,
  options: CliOptions,
  signal: AbortSignal,
  single = false,
): Promise<void> {
  await connectUserMcp(app, signal);
  const limits = parseReplLimits(options);
  const project = options.project ? resolve('.') : undefined;
  applyInitialChatSelection(app, options, project);
  const state = createReplSessionState(app, options, project, single);

  if (single) {
    const message = await readBoundedStdin(process.stdin, signal);
    if (!message.trim()) fail();
    await sendReplMessage(app, state, options, signal, limits, message.trim());
    return;
  }
  output(app, 'Cosmew · /login /logout /model /fast /theme /status /goal /clear /exit. Ctrl-C cancels and exits.');
  if (!state.getConversation()) output(app, 'Chưa đăng nhập hoặc chưa chọn model. Gõ /login để bắt đầu.');

  const input = new ChatInput(signal);
  const slashCtx: ChatSlashContext = {app, options, project, signal, input, ...state};
  try {
    while (true) {
      const line = await input.line('cosmew> ');
      if (signal.aborted) throw new FutrynError('CANCELLED');
      if (line === undefined) break;
      const parsedCommand = isSlashCommandInput(line) ? parseSlashCommand(line) : null;
      // Vẫn duy trì hỗ trợ cú pháp script cũ /connect provider alias ENV model.
      const legacyConnect = line.trim().startsWith('/connect ');
      if (parsedCommand?.error && !legacyConnect) {
        output(app, parsedCommand.error);
        continue;
      }
      const text = legacyConnect ? line.trim() : (parsedCommand?.input ?? line.trim());
      if (text === '/exit' || text === '/quit') break;
      try {
        const handled = await handleChatSlashCommand(slashCtx, line, text, parsedCommand);
        if (!handled) await sendReplMessage(app, state, options, signal, limits, line);
      } catch (e) {
        if (signal.aborted) throw e;
        const safe = e instanceof FutrynError ? e : new FutrynError('INVALID_INPUT');
        if (safe.code === 'CANCELLED') output(app, 'Đã hủy. Bạn vẫn ở trong Cosmew; gõ /login để thử lại.');
        else process.stderr.write(JSON.stringify(safe) + '\n');
      }
    }
  } finally {
    input.close();
  }
}
