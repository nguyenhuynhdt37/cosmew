import type {ModelEvent} from '@cosmew/contracts';

const maxRequestMarks = 256;
const markNames = [
  'cliParsedMs',
  'startupStartedMs',
  'applicationReadyMs',
  'verifyStartedMs',
  'verifyFinishedMs',
  'mcpStartedMs',
  'mcpSettledMs',
  'turnSubmittedMs',
  'firstProviderByteMs',
  'firstOutputMs',
  'turnFinishedMs',
  'shutdownFinishedMs',
] as const;
type Mark = (typeof markNames)[number];

/** Thông tin chẩn đoán chỉ cho exec, không chứa nội dung. performance.now() tính từ gốc thời gian tiến trình. */
export class ExecTimings {
  private readonly marks: Partial<Record<Mark, number>> = {};
  private readonly requestStartsMs: number[] = [];
  private requestCount = 0;
  private providerWaitMs = 0;
  private toolMs = 0;

  mark(name: Mark) {
    this.marks[name] ??= performance.now();
  }

  get inTurn() {
    return this.marks.turnSubmittedMs !== undefined && this.marks.turnFinishedMs === undefined;
  }

  finishTurn() {
    if (this.inTurn) this.mark('turnFinishedMs');
  }

  async *stream(open: (onRequest: () => () => void) => AsyncIterable<ModelEvent>): AsyncIterable<ModelEvent> {
    let requestStart: number | undefined;
    let observedOutput = false;
    const onRequest = () => {
      const start = performance.now();
      requestStart ??= start;
      this.requestCount++;
      if (this.requestStartsMs.length < maxRequestMarks) this.requestStartsMs.push(start);
      return () => this.mark('firstProviderByteMs');
    };
    try {
      for await (const event of open(onRequest)) {
        if (
          !observedOutput &&
          (event.type === 'toolCallComplete' ||
            ((event.type === 'textDelta' || event.type === 'reasoningDelta') && event.text.length > 0))
        ) {
          observedOutput = true;
          const now = performance.now();
          this.marks.firstOutputMs ??= now;
          if (requestStart !== undefined) this.providerWaitMs += now - requestStart;
        }
        yield event;
      }
    } finally {
      if (!observedOutput && requestStart !== undefined) this.providerWaitMs += performance.now() - requestStart;
    }
  }

  async tool<T>(invoke: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await invoke();
    } finally {
      this.toolMs += performance.now() - start;
    }
  }

  record() {
    return {
      type: 'exec.timings',
      processStartMs: 0,
      ...Object.fromEntries(markNames.map(mark => [mark, this.marks[mark] ?? null])),
      firstRequestMs: this.requestStartsMs[0] ?? null,
      requestStartsMs: this.requestStartsMs,
      requestCount: this.requestCount,
      providerWaitMs: this.requestCount ? this.providerWaitMs : null,
      toolMs: this.marks.turnSubmittedMs === undefined ? null : this.toolMs,
    };
  }
}
