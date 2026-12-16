import {
  FutrynError,
  executionEventDataSchema,
  turnStateSchema,
  type ConversationEvent,
  type ContinuationMessageSource,
  type InheritedContinuation,
  type DurableTurn,
  type Message,
  type StoredMessage,
  type ToolResult,
} from '@cosmew/contracts';
import {ResponseSegments} from './response-segments';

/**
 * Tái dựng thuần túy hội thoại từ nhật ký thực thi (ADR 0030/0033). Không chạm cơ sở dữ liệu,
 * không gọi tool hay khôi phục grant: nhật ký là bằng chứng, và mọi thứ nó không chứng minh
 * được sẽ trình bày là không rõ hoặc chưa thực thi.
 */

/** Một dòng `execution_turns`. */
export interface TurnRow {
  id: string;
  user_revision: number;
  end_revision: number | null;
  state: string;
  owner_pid: number;
  owner: string;
}

/** Một dòng `conversation_events`. */
export interface EventRow {
  seq: number;
  turn_id: string;
  at: string;
  data: string;
}

/** Steering chưa gửi của các turn đã xong, theo thứ tự tiếp nhận, tới khi turn sau tiếp quản. */
export type PendingInputs = Map<string, Message>;

const UNKNOWN_OUTCOME =
  '[unknown: interrupted execution] Intent was recorded but no result was confirmed. Inspect current filesystem state; do not replay or reuse an old approval.';
const NOT_EXECUTED =
  '[not executed] The turn ended before Cosmew dispatched this call. A new call requires current policy and fresh revalidation.';

const corrupt = () => new FutrynError('STORAGE');
const isLive = (state: string) => state === 'pending' || state === 'running';

/** Gắn mọi sự kiện nhật ký vào turn tương ứng. Số thứ tự phải liên tục và mỗi sự kiện đều có chủ. */
export function groupEvents(rows: TurnRow[], records: EventRow[]): DurableTurn[] {
  const turns: DurableTurn[] = rows.map(row => ({
    id: row.id,
    userRevision: row.user_revision,
    state: turnStateSchema.parse(row.state),
    events: [],
  }));
  const byId = new Map(turns.map(turn => [turn.id, turn]));
  for (const [index, record] of records.entries()) {
    const turn = byId.get(record.turn_id);
    if (record.seq !== index + 1 || !turn) throw corrupt();
    const event: ConversationEvent = {
      seq: record.seq,
      turnId: record.turn_id,
      at: record.at,
      data: executionEventDataSchema.parse(JSON.parse(record.data)),
    };
    turn.events.push(event);
  }
  return turns;
}

/**
 * Tái dựng lịch sử hiển thị cho model: xen kẽ tin nhắn cũ (trước nhật ký) theo revision với
 * bản tái dựng từng turn đã ghi nhật ký. Trả về cả đầu vào vẫn đang chờ turn mới.
 */
export function reconstructConversation(
  rows: TurnRow[],
  turns: DurableTurn[],
  legacy: StoredMessage[],
  retracted: ReadonlySet<string> = new Set(),
): {messages: Message[]; pendingInput: PendingInputs; messageSources: ContinuationMessageSource[]} {
  const messages: Message[] = [];
  const sourceEvents = new Map<Message, number>();
  const inheritedSources = new Map<Message, InheritedContinuation>();
  const pendingInput: PendingInputs = new Map();
  let cursor = 0;
  const takeLegacy = () => {
    const {revision: _revision, state: _state, inheritedContinuation, ...message} = legacy[cursor++]!;
    if (inheritedContinuation) inheritedSources.set(message, inheritedContinuation);
    messages.push(message);
  };

  for (const [index, row] of rows.entries()) {
    while (cursor < legacy.length && legacy[cursor]!.revision < row.user_revision) takeLegacy();

    const turn = turns[index]!;
    validateTurn(turn, row, pendingInput);
    const end = row.end_revision ?? (rows[index + 1]?.user_revision ?? Infinity) - 1;
    const continuation = legacy
      .slice(cursor)
      .filter(
        message =>
          message.revision <= end &&
          message.state === 'committed' &&
          message.role === 'assistant' &&
          (message.providerReplay || message.reasoning),
      );
    messages.push(...reconstructTurn(turn, pendingInput, retracted, continuation, sourceEvents));

    // Tin nhắn cũ thuộc phạm vi turn này được thay bằng bản tái dựng của nó.
    while (cursor < legacy.length && legacy[cursor]!.revision <= end) cursor++;
  }
  while (cursor < legacy.length) takeLegacy();
  const messageSources = messages.flatMap((message, index): ContinuationMessageSource[] => {
    const seq = sourceEvents.get(message);
    const inherited = inheritedSources.get(message);
    return seq !== undefined ? [{index, seq}] : inherited ? [{index, inherited}] : [];
  });
  return {messages, pendingInput, messageSources};
}

const LEGACY_VERIFICATION_EVENTS: ReadonlySet<string> = new Set([
  'verification.started',
  'verification.updated',
  'verification.workspace',
  'verification.qaProbe',
  'verification.completed',
]);

interface TurnValidationState {
  calls: Map<string, string>;
  intents: Set<string>;
  results: Set<string>;
  steers: Set<string>;
  requested: Set<string>;
  completed: Set<string>;
  requestId: string | undefined;
  requestFinished: boolean;
  finished: boolean;
}

function validateModelStepEvent(e: ConversationEvent['data'], state: TurnValidationState): boolean {
  switch (e.type) {
    case 'model.requested':
      if (state.requested.has(e.stepId)) throw corrupt();
      state.requested.add(e.stepId);
      state.requestId = e.stepId;
      state.requestFinished = false;
      return true;
    case 'model.completed':
      if (!state.requested.has(e.stepId) || state.completed.has(e.stepId)) throw corrupt();
      state.completed.add(e.stepId);
      return true;
    case 'model.finished':
      if (e.stepId !== state.requestId || state.requestFinished) throw corrupt();
      state.requestFinished = true;
      return true;
    case 'lesson.completion':
    case 'lesson.correction':
      if (!state.requestId || !state.requestFinished || !state.completed.has(state.requestId)) throw corrupt();
      return true;
    default:
      return false;
  }
}

function validateToolEvent(e: ConversationEvent['data'], state: TurnValidationState): boolean {
  switch (e.type) {
    case 'tool.call':
      if (state.calls.has(e.call.id)) throw corrupt();
      state.calls.set(e.call.id, e.call.name);
      return true;
    case 'tool.intent':
      if (!state.calls.has(e.callId) || state.intents.has(e.callId) || state.results.has(e.callId)) throw corrupt();
      state.intents.add(e.callId);
      return true;
    case 'tool.result':
      if (state.calls.get(e.result.callId) !== e.result.name || state.results.has(e.result.callId)) throw corrupt();
      state.results.add(e.result.callId);
      return true;
    default:
      return false;
  }
}

/** Tính toàn vẹn sự kiện của một turn. Mọi vi phạm nghĩa là không thể tin cậy nhật ký. */
export function validateTurn(turn: DurableTurn, row: TurnRow, pendingInput: PendingInputs): void {
  if (turn.events[0]?.data.type !== 'user.accepted') throw corrupt();
  if (row.user_revision < 1 || (row.end_revision !== null && row.end_revision < row.user_revision)) throw corrupt();

  const state: TurnValidationState = {
    calls: new Map(),
    intents: new Set(),
    results: new Set(),
    steers: new Set(),
    requested: new Set(),
    completed: new Set(),
    requestId: undefined,
    requestFinished: false,
    finished: false,
  };

  for (const [position, event] of turn.events.entries()) {
    const e = event.data;
    if (!Number.isFinite(Date.parse(event.at))) throw corrupt();
    // Biến đổi host khi nhàn rỗi là metadata có thứ tự trong nhật ký, nằm ngoài vòng đời turn.
    if (e.type === 'requirement.superseded') {
      if (!state.finished) throw corrupt();
      continue;
    }
    // Sự kiện xác minh thụ động cũ (ADR 0186): bỏ qua gọn gàng trước hoặc sau turn.finished.
    if (LEGACY_VERIFICATION_EVENTS.has(e.type)) continue;
    if (state.finished) throw corrupt();

    if (validateModelStepEvent(e, state) || validateToolEvent(e, state)) continue;

    if (e.type === 'user.accepted') {
      if (position !== 0 || !isPlainUserMessage(e.message)) throw corrupt();
      if (e.carried?.some(id => !pendingInput.has(id))) throw corrupt();
    } else if (e.type === 'user.steered') {
      if (position === 0 || !isPlainUserMessage(e.message) || state.steers.has(e.steerId)) throw corrupt();
      state.steers.add(e.steerId);
    } else if (e.type === 'turn.finished') {
      if (e.state !== turn.state || isLive(e.state)) throw corrupt();
      state.finished = true;
    }
  }
  // Turn đã xong phải kết thúc bằng turn.finished; turn đang chạy không được có nó.
  if (state.finished === isLive(turn.state)) throw corrupt();
}

/**
 * Tin nhắn hiển thị cho model của một turn (chuẩn hóa + tái dựng rollout Codex, ADR 0033):
 * - Steering hiển thị đúng nơi vòng lặp đã gửi: trước yêu cầu model kế tiếp không phải đầu tiên.
 *   Steering chưa gửi của turn đã xong trở thành đầu vào chờ cho turn sau, không vào lịch sử.
 * - Ở yêu cầu `protocol: 2`, văn bản chỉ chốt khi có `model.completed` (Codex ghi mục tại
 *   OutputItemDone). Văn bản của phản hồi bị thay thế (retry/preemption) bị bỏ; turn kết thúc
 *   giữa phản hồi dở dang sẽ giữ lại kèm nhãn chưa hoàn tất.
 * - Tool call đã xong và kết quả đã xác nhận luôn giữ; lời gọi chưa xử lý có kết quả tường minh.
 */
export function reconstructTurn(
  turn: DurableTurn,
  pendingInput: PendingInputs,
  retracted: ReadonlySet<string> = new Set(),
  continuation: readonly Message[] = [],
  sources?: Map<Message, number>,
): Message[] {
  const messages: Message[] = [];
  const segments = new ResponseSegments(messages, [...continuation]);
  const steered: {steerId: string; message: Message}[] = [];
  let requests = 0;

  for (const {data: e, seq} of turn.events) {
    switch (e.type) {
      case 'assistant.text':
        segments.addText(e.text);
        break;
      case 'user.accepted':
        sources?.set(e.message, seq);
        // Đầu vào chuyển tiếp từ các turn trước mở đầu turn này, trước tin nhắn riêng của nó.
        for (const id of e.carried ?? []) {
          messages.push(pendingInput.get(id)!);
          pendingInput.delete(id);
        }
        messages.push(e.message);
        break;
      case 'user.steered':
        if (!retracted.has(e.steerId)) {
          sources?.set(e.message, seq);
          steered.push({steerId: e.steerId, message: e.message});
        }
        break;
      case 'tool.call':
        segments.add({role: 'assistant', content: '', toolCalls: [e.call]});
        break;
      case 'tool.result': {
        const message = resultMessage(e.result);
        sources?.set(message, seq);
        segments.add(message);
        break;
      }
      case 'model.completed':
        segments.commit();
        break;
      case 'lesson.correction':
        segments.discardText();
        break;
      case 'model.requested':
        segments.close({superseded: true});
        segments.open({provisional: e.protocol === 2});
        // Steering được gửi trước mọi yêu cầu ngoại trừ yêu cầu đầu tiên của turn.
        if (requests++ > 0) messages.push(...steered.splice(0).map(s => s.message));
        break;
    }
  }
  segments.close({superseded: false});

  if (!isLive(turn.state)) {
    messages.push(...unresolvedCallMessages(turn));
    for (const s of steered) pendingInput.set(s.steerId, s.message);
  }
  return messages;
}

/** Turn đã xong trả lời mọi lời gọi thiếu kết quả xác nhận một cách tường minh và không chạy lại. */
export function unresolvedCallMessages(turn: DurableTurn): Message[] {
  const attempted = new Set<string>();
  const resolved = new Set<string>();
  for (const {data} of turn.events) {
    if (data.type === 'tool.intent') attempted.add(data.callId);
    if (data.type === 'tool.result') resolved.add(data.result.callId);
  }
  return turn.events.flatMap(({data}) => {
    if (data.type !== 'tool.call' || resolved.has(data.call.id)) return [];
    const call = data.call;
    return [
      {
        role: 'tool' as const,
        toolCallId: call.id,
        toolName: call.name,
        content: attempted.has(call.id) ? UNKNOWN_OUTCOME : NOT_EXECUTED,
      },
    ];
  });
}

function isPlainUserMessage(message: Message): boolean {
  return message.role === 'user' && !message.toolCalls?.length && !message.toolCallId;
}

function resultMessage(result: ToolResult): Message {
  const content =
    result.status === 'ok'
      ? result.content || '(empty)'
      : `[${result.status}${result.code ? ': ' + result.code : ''}] ${result.content}`;
  return {role: 'tool', content, toolCallId: result.callId, toolName: result.name};
}
