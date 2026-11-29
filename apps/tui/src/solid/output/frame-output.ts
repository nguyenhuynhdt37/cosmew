import {Writable} from 'node:stream';
import {isUtf8} from 'node:buffer';

const CSI = '\x1b[';
const BEGIN = `${CSI}?2026h`;
const END = `${CSI}?2026l`;
type Cell = {text: string; style: string};
type Row = (Cell | undefined)[];
const blank: Cell = {text: ' ', style: '0'};
const same = (a: Cell | undefined, b: Cell | undefined) => !!a && !!b && a.text === b.text && a.style === b.style;
const sameRow = (a: Row, b: Row) => a.length === b.length && a.every((cell, x) => same(cell, b[x]));

/** Narrow VT output adapter. Native frames remain the authority: unsupported
 * controls pass through verbatim and invalidate the shadow. Never edits native
 * comparison buffers, scene tickets, or partially admitted/presented frames. */
export class FrameOutput {
  private screen: Row[] = [];
  private columns = 0;
  private rows = 0;
  private style = new Map<number, string>();
  private unsupported = false;
  private started = false;
  private cursorHidden: boolean | undefined;
  private x = 0;
  private y = 0;
  private reset() {
    this.screen = [];
    this.cursorHidden = undefined;
    this.style.clear();
    this.x = this.y = 0;
  }
  /** Feed one complete synchronized UTF-8 frame. Non-frame output resets
   * all screen assumptions; unknown frame protocols disable optimization. */
  frame(input: string, columns: number, rows: number): string {
    if (this.unsupported) return input;
    if (columns !== this.columns || rows !== this.rows) {
      this.columns = columns;
      this.rows = rows;
      this.reset();
    }
    if (
      !input.startsWith(BEGIN) ||
      !input.endsWith(END) ||
      !Number.isInteger(columns) ||
      !Number.isInteger(rows) ||
      columns <= 0 ||
      rows <= 0 ||
      columns * rows > 100000
    ) {
      this.reset();
      return input;
    }
    const hiddenBefore = this.cursorHidden;
    const before = this.screen;
    const next: Row[] = Array.from(
      {length: rows},
      (_, y) => before[y]?.slice() ?? Array<Cell | undefined>(columns).fill(undefined),
    );
    const controls: string[] = [];
    let painted = 0;
    const fail = () => {
      this.unsupported = true;
      this.reset();
      return input;
    };
    for (let at = 0; at < input.length;) {
      if (input[at] === '\x1b') {
        const pointer = /^\x1b\]22;[a-z-]+\x1b\\/.exec(input.slice(at));
        if (pointer) {
          controls.push(pointer[0]);
          at += pointer[0].length;
          continue;
        }
        const match = /^\x1b\[([0-9;?]*)([A-Za-z])/.exec(input.slice(at));
        if (!match) return fail();
        const [raw, args, command] = match;
        at += raw.length;
        if ((command === 'h' || command === 'l') && ['?2026', '?25'].includes(args!)) {
          if (args === '?25') controls.push(raw);
        } else if (command === 'H') {
          const [y = 1, x = 1] = args!.split(';').map(Number);
          this.x = Math.max(0, x - 1);
          this.y = Math.max(0, y - 1);
        } else if (command === 'm') {
          const codes = (args || '0').split(';').map(Number);
          for (let c = 0; c < codes.length; c++) {
            const code = codes[c]!;
            if (code === 0) this.style.clear();
            else if (code === 38 || code === 48) {
              const count = codes[c + 1] === 2 ? 4 : codes[c + 1] === 5 ? 2 : 0;
              if (!count || c + count >= codes.length) return fail();
              this.style.set(code, codes.slice(c, c + count + 1).join(';'));
              c += count;
            } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97) || code === 39)
              this.style.set(38, String(code));
            else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107) || code === 49)
              this.style.set(48, String(code));
            else if ([1, 2, 3, 4, 5, 7, 8, 9, 53].includes(code)) this.style.set(code, String(code));
            else if ([22, 23, 24, 25, 27, 28, 29, 55].includes(code)) {
              for (const key of code === 22 ? [1, 2] : [code === 55 ? 53 : code - 20]) this.style.delete(key);
            } else return fail();
          }
        } else return fail();
      } else {
        const end = input.indexOf('\x1b', at);
        const text = input.slice(at, end < 0 ? input.length : end);
        // Complex graphemes, combining marks and wide cells are deliberately
        // passed through. A fallback must never split an emoji/ZWJ or half cell.
        if (/[^\x20-\x7e\u00a0-\uffff]/u.test(text)) return fail();
        const style = ['0', ...[...this.style].sort(([a], [b]) => a - b).map(([, value]) => value)].join(';');
        for (const char of text) {
          if (Bun.stringWidth(char) !== 1 || this.x >= columns || this.y >= rows) return fail();
          next[this.y]![this.x++] = {text: char, style};
          painted++;
        }
        at += text.length;
      }
    }
    this.screen = next;
    const compactCursor = (text: string) => {
      let hidden = hiddenBefore;
      return text.replace(/\x1b\[\?25[hl]/g, control => {
        const next = control.endsWith('l');
        const repeated = hidden === next;
        hidden = next;
        return repeated ? '' : control;
      });
    };
    for (const control of controls) {
      if (control === `${CSI}?25l`) this.cursorHidden = true;
      else if (control === `${CSI}?25h`) this.cursorHidden = false;
    }
    const original = compactCursor(input);
    if (painted < columns * 3 || before.length !== rows) return original;
    // Find a large, full-width region shifted upwards. Require exact styled
    // cells, including blank backgrounds. The residual diff below also repairs
    // changing words/tokens on rows that moved in the same frame.
    let best: {top: number; bottom: number; shift: number; saved: number} | undefined;
    for (let shift = 1; shift <= Math.min(8, rows - 3); shift++) {
      let top = -1;
      for (let y = 0; y <= rows - shift; y++) {
        const matches = y < rows - shift && sameRow(next[y]!, before[y + shift]!);
        if (matches && top < 0) top = y;
        if (!matches && top >= 0) {
          const length = y - top;
          if (length >= 3 && (!best || length > best.saved)) best = {top, bottom: y + shift - 1, shift, saved: length};
          top = -1;
        }
      }
    }
    if (!best) return original;
    const {top, bottom, shift} = best;
    const shifted = before.slice();
    for (let y = top; y <= bottom; y++)
      shifted[y] = y + shift <= bottom ? before[y + shift]! : Array<Cell>(columns).fill(blank);
    let output = BEGIN + `${CSI}?25l${CSI}0m${CSI}${top + 1};${bottom + 1}r${CSI}${shift}S${CSI}r`;
    for (let y = 0; y < rows; y++) {
      const row = next[y]!;
      for (let x = 0; x < columns;) {
        if (same(row[x], shifted[y]?.[x])) {
          x++;
          continue;
        }
        const cell = row[x];
        if (!cell) return original;
        let end = x + 1;
        while (end < columns && row[end]?.style === cell.style) end++;
        // Trim unchanged suffix but bridge small unchanged gaps with the same
        // style instead of re-emitting CUP + truecolor SGR for every word.
        while (end > x + 1 && same(row[end - 1], shifted[y]?.[end - 1])) end--;
        output +=
          `${CSI}${y + 1};${x + 1}H${CSI}${cell.style}m` +
          row
            .slice(x, end)
            .map(c => c!.text)
            .join('');
        x = end;
      }
    }
    const finalStyle = ['0', ...[...this.style].sort(([a], [b]) => a - b).map(([, value]) => value)].join(';');
    if (this.x === columns) {
      // CUP clears VT's pending-wrap flag. Repaint the final single-width cell
      // to restore it, so a later passthrough write without CUP still wraps at
      // exactly the same place as the native stream.
      const last = next[this.y]?.[columns - 1];
      if (!last) return original;
      output += `${CSI}${this.y + 1};${columns}H${CSI}${last.style}m${last.text}`;
    } else output += `${CSI}${this.y + 1};${this.x + 1}H`;
    output += `${CSI}${finalStyle}m` + controls.slice(controls[0] === `${CSI}?25l` ? 1 : 0).join('') + END;
    output = compactCursor(output);
    return Buffer.byteLength(output) < Buffer.byteLength(original) ? output : original;
  }
  /** Only transform a complete, single native copy. Fragmented/multiple frames
   * pass through unchanged; no buffering can delay native presentation. */
  write(chunk: Buffer, columns: number, rows: number): Buffer {
    if (this.unsupported) return chunk;
    if (!isUtf8(chunk)) {
      this.unsupported = true;
      this.reset();
      return chunk;
    }
    // Native output uses UTF-8; do not decode partial code points between writes.
    // This method receives an entire native copy, or passes fragments unchanged.
    if (chunk.length > 1024 * 1024) {
      this.reset();
      return chunk;
    }
    const input = chunk.toString('utf8');
    if (!input.startsWith(BEGIN) || !input.endsWith(END) || input.indexOf(BEGIN, BEGIN.length) >= 0) {
      const queriesOnly = /^(?:\x1b\[(?:14t|c|6n|>0q|\?[0-9]+\$p|\?u)|\x1b\](?:10|11);\?\x07)+$/.test(input);
      if (input.includes(BEGIN) || BEGIN.startsWith(input) || (this.started && !queriesOnly)) this.unsupported = true;
      this.reset();
      return chunk;
    }
    this.started = true;
    const encoded = this.frame(input, columns, rows);
    return encoded === input ? chunk : Buffer.from(encoded);
  }
}

/** NativeSession owns ordering and waits for this write's real sink callback,
 * so backpressure/errors cannot advance the presentation ahead of the terminal. */
export function frameOutputStream(sink: NodeJS.WriteStream): NodeJS.WriteStream {
  const encoder = new FrameOutput();
  const write = sink.write.bind(sink);
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      try {
        write(encoder.write(chunk, sink.columns, sink.rows), done);
      } catch (error) {
        done(error instanceof Error ? error : new Error(String(error)));
      }
    },
  });
  const error = (error: Error) => stream.destroy(error);
  const close = () => stream.destroy();
  sink.on('error', error);
  sink.on('close', close);
  stream.once('close', () => {
    sink.off('close', close);
    // Writable reports a failed callback before emitting the borrowed sink's
    // error. Keep its listener through that final notification.
    setImmediate(() => sink.off('error', error));
  });
  Object.defineProperties(stream, {
    isTTY: {get: () => sink.isTTY},
    columns: {get: () => sink.columns},
    rows: {get: () => sink.rows},
  });
  return stream as NodeJS.WriteStream;
}

/** Preserve OpenTUI's external-output interception even though its Session is
 * attached to a transformed sink. Follow suspend/resume changes to stream.write;
 * native delivery uses the real write captured above, so it never recurses. */
export function routeExternalOutput(sink: NodeJS.WriteStream, stream: NodeJS.WriteStream) {
  const original = sink.write;
  const forward = ((...args: unknown[]) => Reflect.apply(stream.write, stream, args)) as typeof sink.write;
  sink.write = forward;
  return () => {
    if (sink.write === forward) sink.write = original;
  };
}
