import type {Message, SessionRecord, ToolResult} from '@cosmew/contracts';

/** Các lỗi/từ chối đã lưu và mã thoát lệnh vẫn được giữ nguyên khi phát lại. */
export function storedResult(message: Message): ToolResult {
  const prefix = /^\[(denied|error)(?:: ([A-Z_]+))?\] /.exec(message.content);
  const content = prefix ? message.content.slice(prefix[0].length) : message.content;
  const exit = ['exec_command', 'write_stdin'].includes(message.toolName ?? '')
    ? /^Exit code: (-?\d+)\n/.exec(content)
    : null;
  const signalled =
    ['exec_command', 'write_stdin'].includes(message.toolName ?? '') && /^Process ended by signal/.test(content);
  return {
    callId: message.toolCallId ?? '',
    name: message.toolName ?? '',
    status: (prefix?.[1] as ToolResult['status']) ?? 'ok',
    content,
    ...(prefix?.[2] ? {code: prefix[2]} : {}),
    ...(exit ? {exitCode: Number(exit[1])} : signalled ? {exitCode: null} : {}),
  };
}

/** Ánh xạ từng chỉ số tin nhắn tới model đã sinh ra turn đó, bỏ qua các turn shell người dùng. */
export function turnModelsForMessages(
  messages: readonly Message[],
  record?: SessionRecord,
): (string | undefined)[] | undefined {
  const receipts = record?.turns;
  if (!receipts?.length) return undefined;
  const models: (string | undefined)[] = Array(messages.length).fill(undefined);
  const durableTurns = record?.recovery?.turns ?? [];
  if (durableTurns.length) {
    const byId = new Map(receipts.map(receipt => [receipt.requestId, receipt]));
    const descriptors = durableTurns
      .map(turn => {
        let acceptedContent: string | undefined;
        let carriedCount = 0;
        const pendingSteers: string[] = [];
        const deliveredSteers: string[] = [];
        let requests = 0;
        for (const {data} of turn.events) {
          if (data.type === 'user.accepted') {
            acceptedContent = data.message.content;
            carriedCount = data.carried?.length ?? 0;
          } else if (data.type === 'user.steered') {
            pendingSteers.push(data.message.content);
          } else if (data.type === 'model.requested' && requests++ > 0) {
            deliveredSteers.push(...pendingSteers.splice(0));
          }
        }
        if (acceptedContent === undefined) return undefined;
        const receipt = byId.get(turn.id);
        return {
          acceptedContent,
          carriedCount,
          deliveredSteers,
          modelId: receipt && receipt.kind !== 'user-shell' ? receipt.modelId : undefined,
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
    if (!descriptors.length) return models;

    // Tìm điểm bắt đầu muộn nhất từ phải sang trái cho mỗi turn để tránh nhầm lượt điều hướng đã gửi với prompt turn sau.
    const latestStart = Array<number>(descriptors.length).fill(messages.length);
    let reverseCursor = messages.length - 1;
    for (let t = descriptors.length - 1; t >= 0; t--) {
      while (
        reverseCursor >= 0 &&
        !(
          messages[reverseCursor]!.role === 'user' &&
          messages[reverseCursor]!.content === descriptors[t]!.acceptedContent
        )
      )
        reverseCursor--;
      if (reverseCursor < 0) break;
      latestStart[t] = reverseCursor;
      reverseCursor--;
    }

    const starts: {start: number; modelId: string | undefined}[] = [];
    let cursor = 0;
    for (let t = 0; t < descriptors.length; t++) {
      const turn = descriptors[t]!;
      let skippedCarried = 0;
      while (cursor < messages.length && skippedCarried < turn.carriedCount) {
        if (messages[cursor]!.role === 'user') skippedCarried++;
        cursor++;
      }
      let start = -1;
      for (let i = cursor; i <= Math.min(messages.length - 1, latestStart[t]!); i++) {
        if (messages[i]!.role === 'user' && messages[i]!.content === turn.acceptedContent) {
          start = i;
          break;
        }
      }
      if (start < 0) continue;
      starts.push({start, modelId: turn.modelId});
      cursor = start + 1;
      const limit = t + 1 < descriptors.length ? latestStart[t + 1]! : messages.length;
      let steerIdx = 0;
      for (let i = cursor; i < limit && steerIdx < turn.deliveredSteers.length; i++) {
        if (messages[i]!.role === 'user' && messages[i]!.content === turn.deliveredSteers[steerIdx]) {
          steerIdx++;
          cursor = i + 1;
        }
      }
    }

    for (let t = 0; t < starts.length; t++) {
      const from = starts[t]!.start;
      const to = t + 1 < starts.length ? starts[t + 1]!.start : messages.length;
      const modelId = starts[t]!.modelId;
      if (!modelId) continue;
      for (let i = from; i < to; i++) {
        if (messages[i]!.role === 'assistant') models[i] = modelId;
      }
    }
    return models;
  }

  let receiptIdx = 0;
  let currentModel: string | undefined;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    if (message.role === 'user') {
      const receipt = receipts[receiptIdx++];
      currentModel = receipt && receipt.kind !== 'user-shell' ? receipt.modelId : undefined;
    } else if (message.role === 'assistant' && currentModel) {
      models[i] = currentModel;
    }
  }
  return models;
}
