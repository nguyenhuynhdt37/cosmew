import {Writable} from 'node:stream';
import {writeSync} from 'node:fs';
import type {CliRenderer} from '@opentui/core';

const CSI = '\x1b[';
const BEGIN = `${CSI}?2026h`;
const END = `${CSI}?2026l`;
type Cell = {text: string; style: string};
type Row = (Cell | undefined)[];
const blank: Cell = {text: ' ', style: '0'};
const same = (a: Cell | undefined, b: Cell | undefined) =>
  !!a && (a === b || (!!b && a.text === b.text && a.style === b.style));
const sameRow = (a: Row, b: Row) => a.length === b.length && a.every((cell, x) => same(cell, b[x]));
const viewportObservers = new WeakMap<CliRenderer, (rows: number) => void>();

export function observeViewportShifts(renderer: CliRenderer, listener: (rows: number) => void): () => void {
  viewportObservers.set(renderer, listener);
  return () => viewportObservers.delete(renderer);
}

export function notifyViewportShift(renderer: CliRenderer, rows: number): void {
  viewportObservers.get(renderer)?.(rows);
}

/**
 * Adapter đầu ra VT hẹp. Khung native là nguồn chuẩn: mã điều khiển chưa hỗ trợ đi thẳng và hủy shadow.
 * Không sửa buffer so sánh native, scene ticket hay khung mới nhận/hiển thị dở dang.
 */
export class FrameOutput {
  private screen: Row[] = [];
  private staged: Row[] = [];
  private spare: Row[] = [];
  private changed = new Uint8Array(0);
  private readonly decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
  private encoded = Buffer.alloc(0);
  private columns = 0;
  private rows = 0;
  private style = new Map<number, string>();
  private styleKey: string | undefined;
  private readonly savedStyles = new Map<string, {values: Map<number, string>; key: string}>();
  private cachedStyle = false;
  private readonly glyphs = new Map<string, Map<number, Cell>>();
  private readonly csi = /\x1b\[([0-9;?]*)([ ]?)([A-Za-z])/y;
  private readonly pointer = /\x1b\](?:22;[a-z-]+|12;#[0-9a-fA-F]{6})(?:\x07|\x1b\\)/y;
  private unsupported = false;
  private started = false;
  private cursorHidden: boolean | undefined;
  private cursorColor: string | undefined;
  private cursorStyle: string | undefined;
  private pointerShape: string | undefined;
  private x = 0;
  private y = 0;
  private reset() {
    this.screen = [];
    this.staged = [];
    this.spare = [];
    this.changed = new Uint8Array(0);
    this.cursorHidden = undefined;
    this.cursorColor = undefined;
    this.cursorStyle = undefined;
    this.pointerShape = undefined;
    this.style = new Map();
    this.styleKey = undefined;
    this.cachedStyle = false;
    this.savedStyles.clear();
    this.glyphs.clear();
    this.x = this.y = 0;
  }
  /** Nạp 1 khung UTF-8 đồng bộ; đầu ra ngoài khung xóa giả định màn hình, giao thức lạ tắt tối ưu. */
  frame(input: string, columns: number, rows: number, viewportShift?: number): string {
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
    const colorBefore = this.cursorColor;
    const styleBefore = this.cursorStyle;
    const pointerBefore = this.pointerShape;
    const before = this.screen;
    const firstShift = viewportShift ?? 1;
    const lastShift = Math.min(viewportShift ?? 8, rows - 3);
    const detectShift =
      firstShift > 0 && firstShift <= lastShift && input.length >= columns * 3 && before.length === rows;
    if (before.length !== rows) {
      for (let y = 0; y < rows; y++) {
        before.push(Array<Cell | undefined>(columns).fill(undefined));
        this.spare.push(Array<Cell | undefined>(columns).fill(undefined));
      }
      this.staged = before.slice();
      this.changed = new Uint8Array(rows);
    }
    const next = detectShift ? this.staged : before;
    if (detectShift) {
      this.changed.fill(0);
      for (let y = 0; y < rows; y++) next[y] = before[y]!;
    }
    const controls: string[] = [];
    let painted = 0;
    const fail = () => {
      this.unsupported = true;
      this.reset();
      return input;
    };
    const firstEnd = input.length - END.length;
    for (let at = BEGIN.length; at < firstEnd;) {
      if (input[at] === '\x1b') {
        if (input[at + 1] === ']') {
          this.pointer.lastIndex = at;
          const pointer = this.pointer.exec(input);
          if (!pointer) return fail();
          if (pointer[0].startsWith('\x1b]12;')) this.cursorColor = pointer[0];
          else this.pointerShape = pointer[0];
          if (detectShift) controls.push(pointer[0]);
          at += pointer[0].length;
        } else {
          this.csi.lastIndex = at;
          const match = this.csi.exec(input);
          if (!match) return fail();
          const [raw, args, space, command] = match;
          at += raw.length;
          if (space === ' ') {
            if (command !== 'q' || !/^[0-6]?$/.test(args ?? '')) return fail();
            this.cursorStyle = raw;
            if (detectShift) controls.push(raw);
          } else if ((command === 'h' || command === 'l') && args === '?25') {
            if (detectShift) controls.push(raw);
            this.cursorHidden = command === 'l';
          } else if (command === 'H') {
            const separator = args!.indexOf(';');
            if (args!.includes('?') || (separator >= 0 && args!.indexOf(';', separator + 1) >= 0)) return fail();
            this.x = separator < 0 ? 0 : Math.max(0, Number(args!.slice(separator + 1)) - 1);
            this.y = Math.max(0, Number(separator < 0 ? args : args!.slice(0, separator)) - 1);
          } else if (command === 'm') {
            if (!this.applyStyle(args!)) return fail();
          } else return fail();
        }
      } else {
        const end = input.indexOf('\x1b', at);
        if (this.x + end - at > columns || this.y >= rows) return fail();
        let row = next[this.y]!;
        if (detectShift && !this.changed[this.y]) {
          const spare = this.spare[this.y]!;
          for (let x = 0; x < columns; x++) spare[x] = row[x];
          row = next[this.y] = spare;
          this.changed[this.y] = 1;
        }
        const style = this.currentStyle();
        let glyphs = this.glyphs.get(style);
        if (!glyphs) {
          if (this.glyphs.size >= 256) this.glyphs.clear();
          glyphs = new Map();
          this.glyphs.set(style, glyphs);
        }
        painted += end - at;
        for (; at < end; at++) {
          const text = input[at]!;
          const code = input.charCodeAt(at);
          // ASCII chiếm một ô. Giữ fallback an toàn cho mã điều khiển
          // chưa hỗ trợ, glyph rộng hoặc grapheme phức tạp.
          if (
            code < 32 ||
            (code >= 127 && code < 160) ||
            (code >= 0xd800 && code <= 0xdfff) ||
            (code > 126 && Bun.stringWidth(text) !== 1)
          )
            return fail();
          let cell = glyphs.get(code);
          if (!cell) {
            cell = {text, style};
            if (glyphs.size < 256) glyphs.set(code, cell);
          }
          row[this.x++] = cell;
        }
      }
    }
    if (detectShift) {
      this.screen = next;
      this.staged = before;
      for (let y = 0; y < rows; y++) if (this.changed[y]) this.spare[y] = before[y]!;
    }
    if (!detectShift && viewportShift !== undefined) return input;
    const compactCursor = (text: string) => {
      let hidden = hiddenBefore;
      let cursorColor = colorBefore;
      let cursorStyle = styleBefore;
      let pointerShape = pointerBefore;
      return text.replace(
        /\x1b\[\?25[hl]|\x1b\]12;#[0-9a-fA-F]{6}(?:\x07|\x1b\\)|\x1b\]22;[a-z-]+\x1b\\|\x1b\[[0-6]? q/g,
        control => {
          if (control.startsWith('\x1b]12;')) {
            const repeated = cursorColor === control;
            cursorColor = control;
            return repeated ? '' : control;
          }
          if (control.startsWith('\x1b]22;')) {
            const repeated = pointerShape === control;
            pointerShape = control;
            return repeated ? '' : control;
          }
          if (control.endsWith(' q')) {
            const repeated = cursorStyle === control;
            cursorStyle = control;
            return repeated ? '' : control;
          }
          const next = control.endsWith('l');
          const repeated = hidden === next;
          hidden = next;
          return repeated ? '' : control;
        },
      );
    };
    const original = compactCursor(input);
    if (!detectShift || painted < columns * 3) return original;
    // Tìm vùng lớn rộng hết màn hình dịch lên trên. Yêu cầu khớp chính xác ô
    // có định dạng kể cả nền trống. Phần diff còn lại bên dưới cũng sửa
    // các từ/token đổi trên những dòng vừa dịch trong cùng khung.
    let best: {top: number; bottom: number; shift: number; saved: number} | undefined;
    for (let shift = firstShift; shift <= lastShift; shift++) {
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
    let output = BEGIN + `${CSI}?25l${CSI}0m${CSI}${top + 1};${bottom + 1}r${CSI}${shift}S${CSI}r`;
    let outputStyle = '0';
    for (let y = 0; y < rows; y++) {
      const row = next[y]!;
      const prior = y < top || y > bottom ? before[y]! : before[y + shift];
      const scrolledBlank = y >= top && y <= bottom && y + shift > bottom;
      for (let x = 0; x < columns;) {
        if (same(row[x], scrolledBlank ? blank : prior?.[x])) {
          x++;
          continue;
        }
        const cell = row[x];
        if (!cell) return original;
        let end = x + 1;
        while (end < columns && row[end]?.style === cell.style) end++;
        // Cắt bỏ phần hậu tố không đổi nhưng nối qua các khoảng không đổi nhỏ cùng
        // kiểu thay vì phát lại CUP + SGR truecolor cho từng từ.
        while (end > x + 1 && same(row[end - 1], scrolledBlank ? blank : prior?.[end - 1])) end--;
        output += `${CSI}${y + 1};${x + 1}H`;
        if (cell.style !== outputStyle) {
          output += `${CSI}${cell.style}m`;
          outputStyle = cell.style;
        }
        for (let cell = x; cell < end; cell++) output += row[cell]!.text;
        x = end;
      }
    }
    const finalStyle = this.currentStyle();
    if (this.x === columns) {
      // CUP xóa cờ pending-wrap của VT. Vẽ lại ô đơn rộng cuối cùng
      // để khôi phục nó, nhờ vậy lượt ghi đi thẳng sau không có CUP vẫn xuống dòng
      // đúng hệt vị trí của luồng native.
      const last = next[this.y]?.[columns - 1];
      if (!last) return original;
      output += `${CSI}${this.y + 1};${columns}H${CSI}${last.style}m${last.text}`;
    } else output += `${CSI}${this.y + 1};${this.x + 1}H`;
    output += `${CSI}${finalStyle}m` + controls.slice(controls[0] === `${CSI}?25l` ? 1 : 0).join('') + END;
    output = compactCursor(output);
    return Buffer.byteLength(output) < Buffer.byteLength(original) ? output : original;
  }
  private applyStyle(args: string): boolean {
    const reset = args === '' || args === '0' || args.startsWith('0;');
    const cached = reset && this.savedStyles.get(args);
    if (cached) {
      this.style = cached.values;
      this.styleKey = cached.key;
      this.cachedStyle = true;
      return true;
    }
    if (this.cachedStyle) {
      this.style = reset ? new Map() : new Map(this.style);
      this.cachedStyle = false;
    }
    this.styleKey = undefined;
    const codes = (args || '0').split(';');
    for (let c = 0; c < codes.length; c++) {
      const code = Number(codes[c]);
      if (code === 0) this.style.clear();
      else if (code === 38 || code === 48) {
        const count = codes[c + 1] === '2' ? 4 : codes[c + 1] === '5' ? 2 : 0;
        if (!count || c + count >= codes.length) return false;
        this.style.set(
          code,
          codes
            .slice(c, c + count + 1)
            .map(Number)
            .join(';'),
        );
        c += count;
      } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97) || code === 39) {
        this.style.set(38, String(code));
      } else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107) || code === 49) {
        this.style.set(48, String(code));
      } else if ([1, 2, 3, 4, 5, 7, 8, 9, 53].includes(code)) {
        this.style.set(code, String(code));
      } else if (code === 22) {
        this.style.delete(1);
        this.style.delete(2);
      } else if (code === 55) this.style.delete(53);
      else if ([23, 24, 25, 27, 28, 29].includes(code)) this.style.delete(code - 20);
      else return false;
    }
    if (reset) {
      if (this.savedStyles.size >= 256) this.savedStyles.clear();
      this.savedStyles.set(args, {values: this.style, key: this.currentStyle()});
      this.cachedStyle = true;
    }
    return true;
  }

  private currentStyle(): string {
    return (this.styleKey ??=
      this.style.size === 0
        ? '0'
        : '0;' +
          [...this.style]
            .sort(([a], [b]) => a - b)
            .map(([, value]) => value)
            .join(';'));
  }
  /** Xóa màn hình shadow khi chuyển bề mặt terminal mà không tắt tối ưu. */
  invalidate() {
    this.started = false;
    this.reset();
  }

  /** Dịch 1 bản UTF-8 trọn vẹn, giữ nguyên byte native nếu không giảm; không giữ bản rỗng hoặc mảnh. */
  private translate(chunk: Uint8Array, columns: number, rows: number, viewportShift?: number): string | undefined {
    if (this.unsupported) return;
    if (chunk.length > 1024 * 1024) {
      this.reset();
      return;
    }
    let input: string;
    try {
      input = this.decoder.decode(chunk);
    } catch {
      this.unsupported = true;
      this.reset();
      return;
    }
    if (!input.startsWith(BEGIN) || !input.endsWith(END) || input.indexOf(BEGIN, BEGIN.length) >= 0) {
      const queriesOnly = /^(?:\x1b\[(?:14t|c|6n|>0q|\?[0-9]+\$p|\?u)|\x1b\](?:10|11);\?\x07)+$/.test(input);
      if (input.includes(BEGIN) || BEGIN.startsWith(input) || (this.started && !queriesOnly)) this.unsupported = true;
      this.reset();
      return;
    }
    this.started = true;
    const encoded = this.frame(input, columns, rows, viewportShift);
    return encoded === input ? undefined : encoded;
  }

  write(chunk: Buffer, columns: number, rows: number, viewportShift?: number): Buffer {
    const encoded = this.translate(chunk, columns, rows, viewportShift);
    return encoded === undefined ? chunk : Buffer.from(encoded);
  }

  /** Caller phải ghi xong trước khi dịch khung hình tiếp theo. */
  writeBorrowed(chunk: Uint8Array, columns: number, rows: number, viewportShift?: number): Uint8Array {
    const text = this.translate(chunk, columns, rows, viewportShift);
    if (text === undefined) return chunk;
    const capacity = Buffer.byteLength(text);
    if (this.encoded.length < capacity)
      this.encoded = Buffer.allocUnsafe(Math.max(4096, capacity, this.encoded.length * 2));
    const length = this.encoded.write(text, 0, capacity, 'utf8');
    return this.encoded.subarray(0, length);
  }
}

/** NativeSession giữ thứ tự và chờ callback sink thật để backpressure/lỗi không vượt trước terminal. */
export function frameOutputStream(sink: NodeJS.WriteStream, options?: {bypass?: boolean}) {
  const encoder = new FrameOutput();
  const write = sink.write.bind(sink);
  const fd = sink === process.stdout && sink.isTTY && process.platform !== 'win32' ? process.stdout.fd : undefined;
  let shifted = 0;
  let bypass = Boolean(options?.bypass);
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      try {
        if (bypass) {
          shifted = 0;
          write(chunk, done);
          return;
        }
        const encoded = encoder.writeBorrowed(chunk, sink.columns, sink.rows, shifted);
        shifted = 0;
        // NativeSession gửi từng bản sao một. Ghi trực tiếp các cập nhật TTY nhỏ
        // và giao lượt ghi thiếu/backpressure cho luồng mượn.
        // Sink tùy chỉnh và chuyển đổi terminal lớn giữ nguyên callback của chúng.
        if (
          fd !== undefined &&
          encoded.length > 0 &&
          encoded.length <= 4096 &&
          sink.writableLength === 0 &&
          !sink.writableCorked
        ) {
          let written = 0;
          try {
            written = writeSync(fd, encoded);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'EAGAIN' && code !== 'EWOULDBLOCK' && code !== 'EINTR') throw error;
          }
          if (written === encoded.length) {
            done();
            return;
          }
          write(encoded.subarray(written), done);
        } else write(encoded, done);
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
    // Writable báo callback lỗi trước khi phát sự kiện lỗi của sink mượn.
    // Giữ listener của nó cho tới hết thông báo cuối đó.
    setImmediate(() => sink.off('error', error));
  });
  Object.defineProperties(stream, {
    isTTY: {get: () => sink.isTTY},
    columns: {get: () => sink.columns},
    rows: {get: () => sink.rows},
  });
  return Object.assign(stream as NodeJS.WriteStream, {
    viewportShifted(rows: number) {
      shifted += rows;
    },
    setBypass(next: boolean) {
      if (bypass === next) return;
      bypass = next;
      shifted = 0;
      encoder.invalidate();
    },
  });
}

/**
 * Giữ cơ chế chặn đầu ra ngoài của OpenTUI dù Session gắn với sink đã biến đổi; theo dõi suspend/resume
 * của stream.write, còn ghi native dùng hàm write thật đã lưu ở trên nên không bao giờ đệ quy.
 */
export function routeExternalOutput(sink: NodeJS.WriteStream, stream: NodeJS.WriteStream) {
  const original = sink.write;
  const forward = ((...args: unknown[]) => Reflect.apply(stream.write, stream, args)) as typeof sink.write;
  sink.write = forward;
  return () => {
    if (sink.write === forward) sink.write = original;
  };
}
