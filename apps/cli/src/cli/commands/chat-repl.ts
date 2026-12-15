import {resolve} from 'node:path';
import {FutrynError} from '@cosmew/contracts';
import {isSlashCommandInput, parseSlashCommand} from '@cosmew/sdk';
import {terminalText} from '@cosmew/security';
import type {Application} from '../../bootstrap/startup';
import {runWithMcpClient} from '../../mcp/interactions-roots';
import {ChatInput} from '../../shared/input';
import {readBoundedStdin} from '../exec/format';
import {handleChatSlashCommand} from './chat-slash';
import {connectUserMcp, fail, numberOption, output, str, writeStdout, type CliOptions} from './main-options';

export async function runChatRepl(
  app: Application,
  options: CliOptions,
  signal: AbortSignal,
  single = false,
): Promise<void> {
  await connectUserMcp(app, signal);
  // Absent: the model's own output limit (Codex sends no cap).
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
  const project = options.project ? resolve('.') : undefined;
  const requestedAccount = str(options, 'account');
  const requestedModel = str(options, 'model');
  if (requestedAccount || requestedModel) {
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
  if (resumeId) {
    resetConversation(resumeId);
  } else if (options.continue === true) {
    const latest = app.createFutrynClient(resolve('.')).listSessions()[0];
    resetConversation(latest?.id);
  } else {
    resetConversation();
  }
  const send = async (message: string) => {
    if (!message.trim()) return;
    if (!conversation) {
      output(app, 'Chưa có tài khoản/model đang dùng. Gõ /login để bắt đầu.');
      return;
    }
    let text = '';
    let responseStart = 0;
    let final: unknown;
    const streamRedactor = app.redactor.stream();
    const client = telemetryClient();
    const {reasoningEffort, fastModeSupported} = client.status();
    const runStream = async () => {
      const events = conversation!.send(
        message,
        signal,
        maxOutput,
        estimatedBudget,
        reasoningEffort ?? undefined,
        undefined,
        undefined,
        fastMode && fastModeSupported ? true : undefined,
      );
      for await (const event of events) {
        if (event.type === 'started') responseStart = text.length;
        if (event.type === 'textDelta') {
          text += event.text;
          if (!options.json) writeStdout(terminalText(streamRedactor.push(event.text)));
        }
        // Printed text cannot be unprinted: mark it void so it is never read as part of the answer (ADR 0033).
        if (event.type === 'responseDiscarded') {
          text = text.slice(0, responseStart);
          if (!options.json)
            writeStdout(
              terminalText(streamRedactor.finish()) +
                `\n[${event.reason === 'retry' ? `Reconnecting... ${event.attempt ?? 1}/${event.maxRetries ?? '?'}; partial output above discarded` : 'preempted; partial output above discarded'}]\n`,
            );
        }
        if (event.type === 'inputDeferred' && process.stderr.isTTY)
          process.stderr.write(
            `[${event.steerIds.length} accepted instruction(s) deferred to the next turn: ${event.reason}]\n`,
          );
        if (event.type === 'completed') final = event;
      }
    };
    await runWithMcpClient(client, runStream);
    if (options.json) output(app, {conversationId: conversation.id, text, result: final}, true);
    else {
      writeStdout(terminalText(streamRedactor.finish()) + '\n');
      if (process.stderr.isTTY) process.stderr.write(JSON.stringify(final) + '\n');
    }
  };
  if (single) {
    const message = await readBoundedStdin(process.stdin, signal);
    if (!message.trim()) fail();
    await send(message.trim());
    return;
  }
  output(app, 'Cosmew · /login /logout /model /fast /theme /status /goal /clear /exit. Ctrl-C cancels and exits.');
  if (!conversation) output(app, 'Chưa đăng nhập hoặc chưa chọn model. Gõ /login để bắt đầu.');
  const input = new ChatInput(signal);
  const slashCtx = {
    app,
    options,
    project,
    signal,
    input,
    telemetryClient,
    getConversation: () => conversation,
    getConversationAccountId: () => conversationAccountId,
    setConversation: (
      nextConversation: ReturnType<Application['conversation']> | undefined,
      accountId: string | undefined,
    ) => {
      conversation = nextConversation;
      conversationAccountId = accountId;
    },
    getFastMode: () => fastMode,
    setFastMode: (enabled: boolean) => {
      fastMode = enabled;
    },
    clearConversation,
    resetConversation,
  };
  try {
    while (true) {
      const line = await input.line('cosmew> ');
      if (signal.aborted) throw new FutrynError('CANCELLED');
      if (line === undefined) break;
      const parsedCommand = isSlashCommandInput(line) ? parseSlashCommand(line) : null;
      // Legacy scripted /connect provider alias ENV model remains supported.
      const legacyConnect = line.trim().startsWith('/connect ');
      if (parsedCommand?.error && !legacyConnect) {
        output(app, parsedCommand.error);
        continue;
      }
      const text = legacyConnect ? line.trim() : (parsedCommand?.input ?? line.trim());
      if (text === '/exit' || text === '/quit') break;
      try {
        const handled = await handleChatSlashCommand(slashCtx, line, text, parsedCommand);
        if (!handled) await send(line);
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
