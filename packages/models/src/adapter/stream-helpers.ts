import {InvalidToolInputError, JSONParseError, NoSuchToolError} from 'ai';
import {
  FutrynError,
  idSchema,
  type ModelEvent,
  type ProviderReplay,
  type ToolCall,
  type Usage,
} from '@cosmew/contracts';

export type GenerateOutput = {
  text: string;
  calls: ToolCall[];
  usage: Usage;
  finishReason: string;
  providerReplay?: ProviderReplay;
};

export type StreamToolCallPart = {
  toolCallId: string;
  toolName: string;
  input: unknown;
  invalid?: boolean;
  providerExecuted?: boolean;
  error?: unknown;
};

export type ClassifiedStreamToolCall =
  {kind: 'held'; recoverable: boolean; name: string; input: unknown} | {kind: 'emit'; unknown: boolean};

const MAX_EARLY_PLAN_ARGS_CHARS = 131_072;

/**
 * Trích phát sớm lời gọi `update_plan` từ chuỗi `tool-input-start` / `tool-input-delta` trên các
 * giao thức gom `tool-call` đến cuối luồng (`/chat/completions`), giúp UI cập nhật checklist theo
 * thời gian thực ngay khi model chuyển sang stream tham số của phần tử kế tiếp.
 */
export class EarlyPlanCallTracker {
  private active: {id: string; args: string; overflowed: boolean} | undefined;
  private readonly emittedIds = new Set<string>();

  constructor(private readonly enabled: boolean) {}

  wasEmitted(toolCallId: string): boolean {
    return this.emittedIds.has(toolCallId);
  }

  onInputStart(id: string, toolName: string | undefined): {id: string; name: string; input: unknown} | undefined {
    const flushed = this.active && this.active.id !== id ? this.flushActive() : undefined;
    if (this.enabled && toolName === 'update_plan' && !this.emittedIds.has(id)) {
      this.active = {id, args: '', overflowed: false};
    }
    return flushed;
  }

  onInputDelta(id: string, delta: string): {id: string; name: string; input: unknown} | undefined {
    if (!this.active) return undefined;
    if (this.active.id !== id) return this.flushActive();
    if (this.active.overflowed) return undefined;
    if (this.active.args.length + delta.length > MAX_EARLY_PLAN_ARGS_CHARS) {
      this.active.overflowed = true;
      this.active.args = '';
      return undefined;
    }
    this.active.args += delta;
    return undefined;
  }

  onInputEnd(id: string): {id: string; name: string; input: unknown} | undefined {
    if (!this.active || this.active.id !== id) return undefined;
    return this.flushActive();
  }

  onNonToolBoundary(): {id: string; name: string; input: unknown} | undefined {
    return this.active ? this.flushActive() : undefined;
  }

  markObservedToolCall(id: string): void {
    if (this.active?.id === id) this.active = undefined;
  }

  private flushActive(): {id: string; name: string; input: unknown} | undefined {
    const candidate = this.active;
    this.active = undefined;
    if (!candidate || candidate.overflowed || this.emittedIds.has(candidate.id)) return undefined;
    const raw = candidate.args.trim();
    if (!raw.startsWith('{') || !raw.endsWith('}')) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        !Array.isArray((parsed as {plan?: unknown}).plan)
      ) {
        return undefined;
      }
      this.emittedIds.add(candidate.id);
      return {id: candidate.id, name: 'update_plan', input: parsed};
    } catch {
      return undefined;
    }
  }

  consumeStreamPart(
    part: {type: string; id?: string; toolName?: string; delta?: string; toolCallId?: string},
    state: {
      calls: Set<string>;
      pending: Set<string>;
      emittedCallIds: string[];
      invalidToolError: boolean;
      normalize: (id: string, name: string, input: unknown) => ToolCall;
    },
  ): {earlyCall?: ToolCall; skipToolCall?: boolean} {
    let early: {id: string; name: string; input: unknown} | undefined;
    if (part.type === 'tool-input-start' && part.id) {
      early = this.onInputStart(part.id, part.toolName);
      state.pending.add(part.id);
    } else if (part.type === 'tool-input-delta' && part.id && typeof part.delta === 'string') {
      early = this.onInputDelta(part.id, part.delta);
    } else if (part.type === 'tool-input-end' && part.id) {
      early = this.onInputEnd(part.id);
    } else if (part.type === 'reasoning-delta' || part.type === 'text-delta') {
      early = this.onNonToolBoundary();
    } else if (part.type === 'tool-call' && part.toolCallId) {
      this.markObservedToolCall(part.toolCallId);
      if (this.wasEmitted(part.toolCallId)) {
        state.pending.delete(part.toolCallId);
        return {skipToolCall: true};
      }
      early = this.onNonToolBoundary();
    }
    if (!early || state.invalidToolError || state.calls.has(early.id)) return {};
    state.calls.add(early.id);
    state.pending.delete(early.id);
    const call = state.normalize(early.id, early.name, early.input);
    state.emittedCallIds.push(call.id);
    return {earlyCall: call};
  }
}

export function classifyStreamToolCall(
  part: StreamToolCallPart,
  reportHiddenTools: readonly string[] | undefined,
  toolNames: ReadonlySet<string>,
): ClassifiedStreamToolCall {
  const invalid = 'invalid' in part && part.invalid;
  // SDK phát tool-error tổng hợp cho tool có sẵn ở runtime nhưng bị policy/deferral giữ lại
  // khỏi `tools`. Chỉ chuyển các lời gọi hợp lệ đó sang router/dispatcher
  // (UNKNOWN_TOOL / DENIED); khả năng thực sự chưa quảng bá vẫn giữ lỗi PROTOCOL.
  const allowedHidden = reportHiddenTools?.includes(part.toolName) ?? false;
  const unknown =
    Boolean(allowedHidden) &&
    Boolean(invalid) &&
    !part.providerExecuted &&
    NoSuchToolError.isInstance(part.error) &&
    typeof part.input === 'object' &&
    part.input !== null;
  const recoverableInvalid =
    Boolean(invalid) &&
    !unknown &&
    !part.providerExecuted &&
    idSchema.safeParse(part.toolName).success &&
    toolNames.has(part.toolName) &&
    (InvalidToolInputError.isInstance(part.error) ||
      JSONParseError.isInstance(part.error) ||
      (part.error !== undefined && !NoSuchToolError.isInstance(part.error)));
  if (recoverableInvalid) {
    const safeInput =
      part.input !== null && typeof part.input === 'object' && !Array.isArray(part.input)
        ? part.input
        : {
            __cosmew_invalid_json__:
              typeof part.input === 'string' ? part.input : (JSON.stringify(part.input ?? '') ?? ''),
          };
    return {kind: 'held', recoverable: true, name: part.toolName, input: safeInput};
  }
  if (invalid && !unknown) {
    return {kind: 'held', recoverable: false, name: part.toolName, input: part.input};
  }
  return {kind: 'emit', unknown};
}

/**
 * Bỏ phong bì phát lại của SDK mỗi khi chuỗi tool call lệch khỏi các lời gọi đã phát
 * (vd khi các lời gọi lỗi có thể phục hồi bị giữ đến lúc kết thúc) để yêu cầu sau / `--resume`
 * không bao giờ dính `INVALID_INPUT`.
 */
export function filterStreamReplay(
  rawReplay: ProviderReplay | undefined,
  emittedCallIds: readonly string[],
): ProviderReplay | undefined {
  if (!rawReplay) return undefined;
  const replayCallIds = rawReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
  const replayMatchesCalls =
    replayCallIds.length === emittedCallIds.length && replayCallIds.every((id, index) => id === emittedCallIds[index]);
  return replayMatchesCalls ? rawReplay : undefined;
}

export function reconcileGenerateReplay(
  calls: ToolCall[],
  rawReplay: ProviderReplay | undefined,
): {orderedCalls: ToolCall[]; providerReplay?: ProviderReplay} {
  if (!rawReplay) return {orderedCalls: calls};
  const replayCallIds = rawReplay.parts.filter(p => p.type === 'tool-call').map(p => p.callId);
  const byId = new Map(calls.map(c => [c.id, c]));
  if (replayCallIds.length === calls.length && replayCallIds.every(id => byId.has(id))) {
    return {
      orderedCalls: replayCallIds.map(id => byId.get(id)!),
      providerReplay: rawReplay,
    };
  }
  return {orderedCalls: calls};
}

export async function collectStreamEvents(
  events: AsyncIterable<ModelEvent>,
  onObservedOutput?: () => void,
): Promise<GenerateOutput> {
  let text = '';
  const calls: ToolCall[] = [];
  let providerReplay: ProviderReplay | undefined;
  let completion: {usage: Usage; finishReason: string} | undefined;
  for await (const event of events) {
    if (event.type !== 'started') onObservedOutput?.();
    if (event.type === 'responseDiscarded') {
      text = '';
      calls.length = 0;
      providerReplay = undefined;
    } else if (event.type === 'textDelta') text += event.text;
    else if (event.type === 'toolCallComplete') calls.push(event.call);
    else if (event.type === 'providerReplay') providerReplay = event.replay;
    else if (event.type === 'completed') completion = event;
  }
  if (!completion) throw new FutrynError('PROTOCOL');
  return {
    text,
    calls,
    usage: completion.usage,
    finishReason: completion.finishReason,
    ...(providerReplay ? {providerReplay} : {}),
  };
}
