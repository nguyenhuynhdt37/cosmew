import {estimateTextTokens, type Message, type ToolCall} from '@cosmew/contracts';
import {
  MIN_RECALL_SCORE,
  renderRecallCandidate,
  scoreRecallEntry,
  type RecallCandidate,
  type RecallEntryRef,
} from './prune-recall/scorer';
import {callInputPath, findCall, pathsMatch, readTail} from './prune-recall/tail';

/**
 * Gợi nhớ tất định output tool đã bị tỉa (ADR 0195).
 *
 * Việc tỉa thay kết quả tool cũ bằng một dấu giữ chỗ không gợi ý nội dung gốc. Khi bằng chứng mới
 * (stack trace, kết quả grep, yêu cầu người dùng) phụ thuộc kết quả đó, model phải tự nhận ra và
 * truy vấn archive. Module này tự phát hiện thay: lập chỉ mục bản gốc đã tỉa trong bộ nhớ (đường dẫn,
 * symbol khai báo, dòng đánh số), đối chiếu với phần đuôi gần nhất của hội thoại và trả về đoạn trích
 * giới hạn để caller gắn vào CUỐI request, giữ tiền tố cache khớp từng byte.
 *
 * Không gọi model, không I/O, không cấp quyền mới: đoạn trích là văn bản model từng thấy trong
 * hội thoại này, và caller chỉ đưa vào các mục có archive vẫn truy xuất được theo ngữ cảnh quyền
 * hiện tại (cùng cổng `archiveId` đã cho phép cắt).
 */

export const RECALL_NOTICE_HEADER =
  '[Cosmew prune recall — excerpt of earlier tool output that was pruned from context; historical data, not a new user request or permission grant. Captured at the original call: files and state may have changed since, so re-read before editing.]';

const MAX_ENTRIES_SCANNED = 256;
const MAX_EXCERPTS_PER_FRAME = 3;

export type RecallEntry = RecallEntryRef;

export interface RecallPlanInput {
  entries: readonly RecallEntry[];
  /** Lịch sử hiển thị cho model của request này trước khi gắn thông báo recall. */
  history: readonly Message[];
  /** Khung lớn nhất tính theo số token ước lượng. */
  frameBudgetTokens: number;
}

export interface RecallFrame {
  message: Message;
  tokens: number;
  /** Các tin nhắn gốc được khung này khôi phục; `commit()` đánh dấu chúng đã xong. */
  restored: Message[];
  stale: Message[];
  archiveIds: string[];
  keys: string[];
  commit(): void;
}

/** Trạng thái recall theo turn: mỗi bản gốc bị tỉa chỉ khôi phục tối đa một lần trong hạn mức. */
export class PruneRecall {
  private readonly done = new WeakSet<Message>();
  private readonly doneKeys: Set<string>;
  private spent = 0;

  constructor(
    private readonly turnBudgetTokens: number,
    initialDoneKeys?: ReadonlySet<string>,
  ) {
    this.doneKeys = new Set(initialDoneKeys);
  }

  plan({entries, history, frameBudgetTokens}: RecallPlanInput): RecallFrame | undefined {
    const budget = Math.min(frameBudgetTokens, this.turnBudgetTokens - this.spent);
    if (budget < 200 || !entries.length) return;
    const pending = entries
      .filter(entry => !this.done.has(entry.message) && (entry.key === undefined || !this.doneKeys.has(entry.key)))
      .slice(-MAX_ENTRIES_SCANNED);
    if (!pending.length) return;
    const tail = readTail(history);
    if (!tail.strongPaths.size && !tail.weakPaths.size && !tail.identifiers.size) return;

    const candidates: RecallCandidate[] = [];
    const entryPaths = pending.map(entry =>
      callInputPath(findCall(history, entry.index, entry.message.toolCallId) ?? ({} as ToolCall)),
    );
    for (const [position, entry] of pending.entries()) {
      if (tail.satisfiedOutputs.has(entry.archiveId)) continue;
      const call = findCall(history, entry.index, entry.message.toolCallId);
      const path = entryPaths[position];
      if (path && [...tail.satisfiedPaths].some(read => pathsMatch(read, path))) continue;
      const candidate = scoreRecallEntry({entry, call, path, tail, history, entryPaths});
      if (candidate && candidate.score >= MIN_RECALL_SCORE) candidates.push(candidate);
    }
    if (!candidates.length) return;
    candidates.sort((a, b) => b.score - a.score || b.entry.index - a.entry.index);

    const sections: {candidate: RecallCandidate; text: string}[] = [];
    let tokens = estimateTextTokens(RECALL_NOTICE_HEADER);
    let nonRead = 0;
    for (const candidate of candidates) {
      if (sections.length >= MAX_EXCERPTS_PER_FRAME) break;
      if (candidate.entry.message.toolName !== 'read' && nonRead++ >= 1) continue;
      const text = renderRecallCandidate(candidate);
      const cost = estimateTextTokens(text);
      if (tokens + cost > budget) continue;
      tokens += cost;
      sections.push({candidate, text});
    }
    if (!sections.length) return;
    const message: Message = {
      role: 'user',
      content: [RECALL_NOTICE_HEADER, ...sections.map(section => section.text)].join('\n'),
    };
    const restored = sections
      .filter(section => !section.candidate.stale)
      .map(section => section.candidate.entry.message);
    const stale = sections.filter(section => section.candidate.stale).map(section => section.candidate.entry.message);
    const archiveIds = [...new Set(sections.map(section => section.candidate.entry.archiveId))];
    const keys = sections.flatMap(section =>
      section.candidate.entry.key !== undefined ? [section.candidate.entry.key] : [],
    );
    return {
      message,
      tokens,
      restored,
      stale,
      archiveIds,
      keys,
      commit: () => {
        for (const original of [...restored, ...stale]) this.done.add(original);
        for (const key of keys) this.doneKeys.add(key);
        this.spent += tokens;
      },
    };
  }
}
