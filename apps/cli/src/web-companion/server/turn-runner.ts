import {FutrynError} from '@cosmew/contracts';
import type {FutrynClient} from '@cosmew/sdk';
import {runWithMcpClient} from '../../mcp/interactions/roots';
import {summarizeToolInput, truncateText} from './serializers';
import {MAX_TOOL_SUMMARY_CHARS, type ActiveTurn, type WebCompanionContext} from './types';

type TurnStreamEvent = ReturnType<FutrynClient['sendMessage']> extends AsyncIterable<infer Event> ? Event : never;

export interface RunPromptTurnOptions {
  readonly sessionId: string;
  readonly text: string;
  readonly turnSignal: AbortSignal;
  readonly turnEntry: ActiveTurn;
}

interface TurnStreamState {
  textStream: ReturnType<WebCompanionContext['app']['redactor']['stream']>;
  reasoningStream: ReturnType<WebCompanionContext['app']['redactor']['stream']>;
  finishReason: string | undefined;
  usage: unknown;
}

function flushRedactedStreams(ctx: WebCompanionContext, sessionId: string, streams: TurnStreamState): void {
  const textTail = streams.textStream.finish();
  if (textTail) ctx.broadcast('textDelta', {sessionId, text: textTail});
  const reasoningTail = streams.reasoningStream.finish();
  if (reasoningTail) ctx.broadcast('reasoningDelta', {sessionId, text: reasoningTail});
  streams.textStream = ctx.app.redactor.stream();
  streams.reasoningStream = ctx.app.redactor.stream();
}

function forwardTurnEvent(
  ctx: WebCompanionContext,
  sessionId: string,
  streams: TurnStreamState,
  event: TurnStreamEvent,
): void {
  switch (event.type) {
    case 'textDelta': {
      const safe = streams.textStream.push(event.text);
      if (safe) ctx.broadcast('textDelta', {sessionId, text: safe});
      return;
    }
    case 'reasoningDelta': {
      const safe = streams.reasoningStream.push(event.text);
      if (safe) ctx.broadcast('reasoningDelta', {sessionId, text: safe});
      return;
    }
    case 'responseDiscarded': {
      streams.textStream = ctx.app.redactor.stream();
      streams.reasoningStream = ctx.app.redactor.stream();
      ctx.broadcast('responseDiscarded', {
        sessionId,
        reason: event.reason,
        ...(event.attempt !== undefined ? {attempt: event.attempt} : {}),
        ...(event.maxRetries !== undefined ? {maxRetries: event.maxRetries} : {}),
      });
      return;
    }
    case 'toolCallComplete': {
      flushRedactedStreams(ctx, sessionId, streams);
      ctx.broadcast('toolStart', {
        sessionId,
        callId: event.call.id,
        name: event.call.name,
        inputPreview: summarizeToolInput(event.call.input),
      });
      return;
    }
    case 'toolResult': {
      flushRedactedStreams(ctx, sessionId, streams);
      ctx.broadcast('toolEnd', {
        sessionId,
        callId: event.result.callId,
        name: event.result.name,
        status: event.result.status,
        summary: truncateText(event.result.content, MAX_TOOL_SUMMARY_CHARS),
      });
      return;
    }
    case 'completed': {
      flushRedactedStreams(ctx, sessionId, streams);
      streams.finishReason = event.finishReason;
      streams.usage = event.usage;
    }
  }
}

export async function runPromptTurn(ctx: WebCompanionContext, options: RunPromptTurnOptions): Promise<void> {
  const {sessionId, text, turnSignal, turnEntry} = options;
  const streams: TurnStreamState = {
    textStream: ctx.app.redactor.stream(),
    reasoningStream: ctx.app.redactor.stream(),
    finishReason: undefined,
    usage: undefined,
  };
  let stopReason: 'end_turn' | 'cancelled' | 'error' = 'end_turn';
  let turnError: {code: string; message: string} | undefined;

  try {
    await runWithMcpClient(ctx.client, async () => {
      for await (const event of ctx.client.sendMessage(text, {signal: turnSignal})) {
        forwardTurnEvent(ctx, sessionId, streams, event);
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
    if (stopReason === 'end_turn') flushRedactedStreams(ctx, sessionId, streams);
    if (ctx.state.activeTurn === turnEntry) ctx.state.activeTurn = undefined;
    ctx.broadcast('turnEnd', {
      sessionId,
      stopReason,
      ...(streams.finishReason ? {finishReason: streams.finishReason} : {}),
      ...(streams.usage ? {usage: streams.usage} : {}),
      ...(turnError ? {error: turnError} : {}),
    });
    ctx.broadcast('status', ctx.buildStatus());
  }
}
