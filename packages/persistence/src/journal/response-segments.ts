import type {Message, StoredMessage} from '@cosmew/contracts';

const INCOMPLETE_PREFIX =
  '[incomplete response: the stream ended before the provider completed it; not a final answer]\n';

/**
 * Messages of one model response, kept or dropped as a unit. Text is buffered until the next tool
 * message or commit point. A provisional response (protocol 2) keeps its text only if it completed.
 */
export class ResponseSegments {
  private text = '';
  private segment: Message[] = [];
  /** Text of the current response that is still provisional. */
  private provisionalText = '';
  private provisional = false;
  private committed = true;

  private responseOpen = false;
  constructor(
    private readonly out: Message[],
    private readonly continuation: Message[] = [],
  ) {}

  /** A new model request starts a new response. */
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

  /** `model.completed`: the response reached OutputItemDone; its text is history. */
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
   * Emit the response. Uncommitted text is dropped when a later request superseded it (retry or
   * preemption), or kept with an explicit "incomplete" label when the turn ended inside it. Tool
   * calls and results are always kept.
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
      // The event journal proves completion and tool outcomes; private message.parts owns provider
      // state. Reattach only to a response with exactly the same visible text and ordered calls.
      // This keeps signatures out of user-facing event history without trusting a partial response.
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
