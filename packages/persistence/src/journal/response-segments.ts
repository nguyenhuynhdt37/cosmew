import type {Message, StoredMessage} from '@cosmew/contracts';

const INCOMPLETE_PREFIX =
  '[incomplete response: the stream ended before the provider completed it; not a final answer]\n';

/**
 * Các tin nhắn của một phản hồi model, được giữ hoặc bỏ theo cả khối. Văn bản được buffer đến tin nhắn
 * tool kế tiếp hoặc điểm chốt. Phản hồi tạm (protocol 2) chỉ giữ văn bản khi đã hoàn tất.
 */
export class ResponseSegments {
  private text = '';
  private segment: Message[] = [];
  /** Văn bản của phản hồi hiện tại vẫn đang ở trạng thái tạm thời. */
  private provisionalText = '';
  private provisional = false;
  private committed = true;

  private responseOpen = false;
  constructor(
    private readonly out: Message[],
    private readonly continuation: Message[] = [],
  ) {}

  /** Một yêu cầu model mới bắt đầu một phản hồi mới. */
  open({provisional}: {provisional: boolean}): void {
    this.responseOpen = true;
    this.provisional = provisional;
    this.committed = !provisional;
  }

  addText(text: string): void {
    this.text += text;
  }

  add(message: Message): void {
    this.flushText();
    this.segment.push(message);
  }

  /** `model.completed`: phản hồi đã đạt OutputItemDone; văn bản của nó được đưa vào lịch sử. */
  commit(): void {
    this.flushText();
    this.committed = true;
  }

  discardText(): void {
    this.text = '';
    this.provisionalText = '';
    this.segment = this.segment.filter(message => message.role !== 'assistant' || message.toolCalls);
  }

  /**
   * Phát phản hồi. Văn bản chưa chốt bị bỏ khi có yêu cầu sau thay thế (retry hoặc
   * preemption), hoặc giữ lại kèm nhãn "incomplete" tường minh khi turn kết thúc giữa chừng.
   * Tool call và kết quả luôn được giữ lại.
   */
  close({superseded}: {superseded: boolean}): void {
    this.flushText();
    const calls = this.segment.flatMap(message => message.toolCalls ?? []);
    const toolMessages = this.segment.filter(message => message.role !== 'assistant');
    const text = this.committed
      ? this.segment
          .filter(message => message.role === 'assistant')
          .map(message => message.content)
          .join('')
      : !superseded && this.provisionalText
        ? INCOMPLETE_PREFIX + this.provisionalText
        : '';

    let emittedAssistant = false;
    if (this.committed && this.responseOpen) {
      // Nhật ký sự kiện chứng minh việc hoàn tất và kết quả tool; message.parts riêng tư sở hữu trạng thái
      // provider. Chỉ gắn lại vào phản hồi có văn bản hiển thị và thứ tự lời gọi khớp hoàn toàn.
      // Nhờ đó chữ ký không lọt vào lịch sử sự kiện người dùng mà cũng không tin nhầm phản hồi dang dở.
      const index = this.continuation.findIndex(
        message => message.content === text && JSON.stringify(message.toolCalls ?? []) === JSON.stringify(calls),
      );
      if (index >= 0) {
        const {
          revision: _revision,
          state: _state,
          inheritedContinuation: _inherited,
          ...canonical
        } = this.continuation.splice(index, 1)[0]! as StoredMessage;
        this.out.push(canonical);
        emittedAssistant = true;
      }
    }
    if (!emittedAssistant && (text || calls.length)) {
      this.out.push({
        role: 'assistant',
        content: text,
        ...(calls.length ? {toolCalls: calls} : {}),
      });
    }
    this.out.push(...toolMessages);

    this.responseOpen = false;
    this.segment = [];
    this.provisionalText = '';
    this.committed = true;
    this.provisional = false;
  }

  private flushText(): void {
    if (!this.text) return;
    this.segment.push({role: 'assistant', content: this.text});
    if (this.provisional) this.provisionalText += this.text;
    this.text = '';
  }
}
