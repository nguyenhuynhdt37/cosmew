import {FutrynError} from '@cosmew/contracts';
import {runWithMcpClient} from '../../mcp/interactions-roots';
import {summarizeToolInput, truncateText} from './serializers';
import {MAX_TOOL_SUMMARY_CHARS, type ActiveTurn, type WebCompanionContext} from './types';

export interface RunPromptTurnOptions {
  readonly sessionId: string;
  readonly text: string;
  readonly turnSignal: AbortSignal;
  readonly turnEntry: ActiveTurn;
}

export async function runPromptTurn(ctx: WebCompanionContext, options: RunPromptTurnOptions): Promise<void> {
  const {sessionId: currentSessionId, text, turnSignal, turnEntry} = options;
  let textStream = ctx.app.redactor.stream();
  let reasoningStream = ctx.app.redactor.stream();
  let finishReason: string | undefined;
  let usage: unknown;
  let stopReason: 'end_turn' | 'cancelled' | 'error' = 'end_turn';
  let turnError: {code: string; message: string} | undefined;

  const flushStreams = () => {
    const textTail = textStream.finish();
    if (textTail) ctx.broadcast('textDelta', {sessionId: currentSessionId, text: textTail});
    const reasoningTail = reasoningStream.finish();
    if (reasoningTail) ctx.broadcast('reasoningDelta', {sessionId: currentSessionId, text: reasoningTail});
    textStream = ctx.app.redactor.stream();
    reasoningStream = ctx.app.redactor.stream();
  };

  try {
    await runWithMcpClient(ctx.client, async () => {
      for await (const event of ctx.client.sendMessage(text, {signal: turnSignal})) {
        switch (event.type) {
          case 'textDelta': {
            const safe = textStream.push(event.text);
            if (safe) ctx.broadcast('textDelta', {sessionId: currentSessionId, text: safe});
            break;
          }
          case 'reasoningDelta': {
            const safe = reasoningStream.push(event.text);
            if (safe) ctx.broadcast('reasoningDelta', {sessionId: currentSessionId, text: safe});
            break;
          }
          case 'responseDiscarded': {
            textStream = ctx.app.redactor.stream();
            reasoningStream = ctx.app.redactor.stream();
            ctx.broadcast('responseDiscarded', {
              sessionId: currentSessionId,
              reason: event.reason,
              ...(event.attempt !== undefined ? {attempt: event.attempt} : {}),
              ...(event.maxRetries !== undefined ? {maxRetries: event.maxRetries} : {}),
            });
            break;
          }
          case 'toolCallComplete': {
            flushStreams();
            ctx.broadcast('toolStart', {
              sessionId: currentSessionId,
              callId: event.call.id,
              name: event.call.name,
              inputPreview: summarizeToolInput(event.call.input),
            });
            break;
          }
          case 'toolResult': {
            flushStreams();
            ctx.broadcast('toolEnd', {
              sessionId: currentSessionId,
              callId: event.result.callId,
              name: event.result.name,
              status: event.result.status,
              summary: truncateText(event.result.content, MAX_TOOL_SUMMARY_CHARS),
            });
            break;
          }
          case 'completed': {
            flushStreams();
            finishReason = event.finishReason;
            usage = event.usage;
            break;
          }
        }
      }
    });
    if (turnSignal.aborted) stopReason = 'cancelled';
  } catch (error) {
    if (turnSignal.aborted || (error instanceof FutrynError && error.code === 'CANCELLED')) {
      stopReason = 'cancelled';
    } else {
      stopReason = 'error';
      turnError =
        error instanceof FutrynError
          ? {code: error.code, message: error.message}
          : {code: 'INTERNAL', message: 'Turn failed'};
      ctx.broadcast('error', turnError);
    }
  } finally {
    if (stopReason === 'end_turn') flushStreams();
    if (ctx.state.activeTurn === turnEntry) ctx.state.activeTurn = undefined;
    ctx.broadcast('turnEnd', {
      sessionId: currentSessionId,
      stopReason,
      ...(finishReason ? {finishReason} : {}),
      ...(usage ? {usage} : {}),
      ...(turnError ? {error: turnError} : {}),
    });
    ctx.broadcast('status', ctx.buildStatus());
  }
}
