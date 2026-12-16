interface CellStyle {
  inverse?: boolean;
  bold?: boolean;
  underline?: boolean;
  dim?: boolean;
  fg?: string;
  bg?: string;
}

interface Cell {
  text: string;
  style: CellStyle;
}

type Line = (Cell | undefined)[];
type Position = {row: number; column: number};
type BufferState = Position & {lines: Line[]; scrollTop: number; scrollBottom: number; saved?: Position};

const defaultStyle: CellStyle = {};
const cellLimit = 16;
const redrawWindowMs = 100;
const redrawThreshold = 6;

export function diffLines(previous: readonly string[], current: readonly string[]) {
  const changes: {row: number; before: string; after: string}[] = [];
  for (let row = 0; row < Math.max(previous.length, current.length); row++) {
    const before = previous[row] ?? '';
    const after = current[row] ?? '';
    if (before !== after) changes.push({row: row + 1, before, after});
  }
  return changes;
}

function styleEqual(a: CellStyle, b: CellStyle) {
  return (
    a === b ||
    (a.inverse === b.inverse &&
      a.bold === b.bold &&
      a.underline === b.underline &&
      a.dim === b.dim &&
      a.fg === b.fg &&
      a.bg === b.bg)
  );
}

function extendedColor(mode: number, parts: number[]) {
  if (parts.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return undefined;
  if (mode === 5 && parts.length === 1) return `index:${parts[0]}`;
  if (mode === 2 && parts.length === 3) return `rgb:${parts.join(',')}`;
}

function styleAfter(style: CellStyle, parameters: string): CellStyle {
  let next = {...style};
  const fields = parameters.split(';');
  for (let i = 0; i < fields.length; i++) {
    const [code, ...subfields] = fields[i]!.split(':');
    const n = Number(code);
    if (n === 0) next = {};
    else if (n === 1) next.bold = true;
    else if (n === 2) next.dim = true;
    else if (n === 4) next.underline = subfields[0] !== '0' || undefined;
    else if (n === 7) next.inverse = true;
    else if (n === 22) next.bold = next.dim = undefined;
    else if (n === 24) next.underline = undefined;
    else if (n === 27) next.inverse = undefined;
    else if (n === 39) next.fg = undefined;
    else if (n === 49) next.bg = undefined;
    else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) next.fg = `index:${n - (n < 90 ? 30 : 82)}`;
    else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) next.bg = `index:${n - (n < 100 ? 40 : 92)}`;
    else if (n === 38 || n === 48 || n === 58) {
      const mode = Number(subfields.length ? subfields[0] : fields[++i]);
      const count = mode === 2 ? 3 : mode === 5 ? 1 : 0;
      const parts = subfields.length
        ? subfields.slice(mode === 2 && subfields.length === 5 ? 2 : 1)
        : fields.slice(i + 1, i + count + 1);
      if (!subfields.length) i += count;
      const color = extendedColor(
        mode,
        parts.map(value => (value === '' ? NaN : Number(value))),
      );
      if (color && n !== 58) next[n === 38 ? 'fg' : 'bg'] = color;
    }
  }
  return styleEqual(style, next) ? style : next;
}

/** Màn hình VT có giới hạn cho kiểm thử PTY, gồm con trỏ, kiểu ô và hoạt động vẽ lại. */
export class TerminalScreen {
  private buffer: BufferState;
  private main?: BufferState;
  private alternate?: BufferState;
  private style = defaultStyle;
  private visible = true;
  private pending = '';
  private decoder = new TextDecoder();
  private changed = false;
  private lastChangeAt?: number;
  private frameCount = 0;
  private redraws: number[] = [];
  private redrawBursts = 0;
  private lastDenseRedrawAt?: number;

  constructor(
    private columns: number,
    private rows: number,
  ) {
    this.buffer = this.emptyBuffer();
  }

  private emptyBuffer(): BufferState {
    return {lines: [], row: 0, column: 0, scrollTop: 0, scrollBottom: this.rows - 1};
  }

  resize(columns: number, rows: number, nowMs = Date.now()) {
    const previousRows = this.rows;
    this.columns = columns;
    this.rows = rows;
    this.buffer = this.emptyBuffer();
    // Màn hình đang hoạt động khởi đầu rỗng khi đổi cỡ. Giữ buffer không hoạt động trong giới hạn mới.
    const inactive = this.main ?? this.alternate;
    if (inactive) {
      inactive.lines.length = Math.min(inactive.lines.length, rows);
      for (const line of inactive.lines) {
        if (line && line.length > columns) this.trimLine(line);
      }
      this.clampPosition(inactive);
      if (inactive.saved) this.clampPosition(inactive.saved);
      const fullHeight = inactive.scrollTop === 0 && inactive.scrollBottom === previousRows - 1;
      inactive.scrollBottom = Math.min(inactive.scrollBottom, rows - 1);
      if (fullHeight || inactive.scrollTop >= inactive.scrollBottom) {
        inactive.scrollTop = 0;
        inactive.scrollBottom = rows - 1;
      }
    }
    this.recordFrame(nowMs);
  }

  text() {
    return this.buffer.lines
      .map(line =>
        line
          .map(cell => cell?.text ?? ' ')
          .join('')
          .trimEnd(),
      )
      .join('\n');
  }

  cursorRow() {
    return this.buffer.row + 1;
  }

  cursorCol() {
    return Math.min(this.columns, this.buffer.column + 1);
  }

  cursorVisible() {
    return this.visible;
  }

  highlightedLines() {
    // OpenTUI và các trình vẽ toàn màn hình khác tự tô màu nền cơ bản một cách tường minh.
    const backgrounds = new Map<string, number>();
    for (const line of this.buffer.lines) {
      for (const cell of line ?? []) {
        const bg = cell?.style.bg;
        if (bg !== undefined) backgrounds.set(bg, (backgrounds.get(bg) ?? 0) + 1);
      }
    }
    const base = [...backgrounds].find(([, count]) => count > (this.columns * this.rows) / 2)?.[0];
    const spans = new Set<string>();
    for (const line of this.buffer.lines) {
      if (!line) continue;
      // Bộ chọn chỉ dùng màu đánh dấu dòng đang focus bằng con trỏ và nhãn cùng màu.
      const first = line.findIndex(cell => !!cell?.text.trim());
      const pointer = line[first];
      let focusFg = pointer?.text === '❯' ? pointer.style.fg : undefined;
      let span = '';
      for (const [column, cell] of line.entries()) {
        if (column >= first && cell?.style.fg !== focusFg) focusFg = undefined;
        if (
          cell &&
          (cell.style.inverse ||
            (cell.style.bg !== undefined && cell.style.bg !== base) ||
            (column >= first && focusFg !== undefined))
        ) {
          span += cell.text;
        } else {
          const text = span.trim().slice(0, 240);
          if (text && text !== '❯') spans.add(text);
          if (spans.size === 16) return [...spans];
          span = '';
        }
      }
      const text = span.trim().slice(0, 240);
      if (text && text !== '❯') spans.add(text);
      if (spans.size === 16) break;
    }
    return [...spans];
  }

  highlightedText() {
    return this.highlightedLines().join('\n');
  }

  renderHealth(nowMs = Date.now()) {
    return {
      frameCount: this.frameCount,
      redrawBursts: this.redrawBursts,
      flickerDetected: this.redrawBursts > 0,
      quietMs: this.lastChangeAt === undefined ? 0 : Math.max(0, Math.floor(nowMs - this.lastChangeAt)),
    };
  }

  diffLines(previousLines: readonly string[]) {
    return diffLines(previousLines, this.text().split('\n'));
  }

  private recordFrame(nowMs: number) {
    this.frameCount++;
    this.lastChangeAt = nowMs;
  }

  private redraw(nowMs: number) {
    this.redraws = this.redraws.filter(at => nowMs - at <= redrawWindowMs).slice(1 - redrawThreshold);
    this.redraws.push(nowMs);
    if (this.redraws.length === redrawThreshold) {
      if (nowMs - (this.lastDenseRedrawAt ?? -Infinity) > redrawWindowMs) this.redrawBursts++;
      this.lastDenseRedrawAt = nowMs;
    }
  }

  write(bytes: Uint8Array, nowMs = Date.now()) {
    const row = this.cursorRow();
    const column = this.cursorCol();
    const visible = this.visible;
    this.changed = false;
    this.pending += this.decoder.decode(bytes, {stream: true});
    let offset = 0;
    while (offset < this.pending.length) {
      const remaining = this.pending.slice(offset);
      if (remaining.startsWith('\x1b[')) {
        const match = /^\x1b\[([0-?]*)([ -/]*)([@-~])/.exec(remaining);
        if (!match && /^\x1b\[[0-?]*[ -/]*$/.test(remaining)) break;
        if (match) {
          if (!match[2]) this.control(match[1]!, match[3]!, nowMs);
          offset += match[0].length;
        } else offset += 2;
      } else if (remaining.startsWith('\x1b]')) {
        const end = /\x07|\x1b\\/.exec(remaining);
        if (!end) break;
        offset += end.index + end[0].length;
      } else if (/^\x1b[P_X^]/.test(remaining)) {
        const end = remaining.indexOf('\x1b\\', 2);
        if (end < 0) break;
        offset += end + 2;
      } else if (remaining[0] === '\x1b') {
        if (remaining.length < 2) break;
        const next = remaining[1]!;
        if (next === '7') this.saveCursor();
        else if (next === '8') this.restoreCursor();
        else if (next === 'D') this.down();
        else if (next === 'E') {
          this.buffer.column = 0;
          this.down();
        } else if (next === 'M') {
          if (this.buffer.row === this.buffer.scrollTop) this.scroll(this.buffer.scrollTop, 1);
          else this.buffer.row = Math.max(0, this.buffer.row - 1);
        }
        const intermediates = /^\x1b[ -/]+/.exec(remaining);
        if (intermediates && remaining.length === intermediates[0].length) break;
        offset += intermediates ? intermediates[0].length + 1 : 2;
      } else {
        const character = String.fromCodePoint(remaining.codePointAt(0)!);
        offset += character.length;
        if (character === '\r') this.buffer.column = 0;
        else if (character === '\n') this.down();
        else if (character === '\b') this.buffer.column = Math.max(0, this.buffer.column - 1);
        else if (character === '\t') this.buffer.column = Math.min(this.columns - 1, (this.buffer.column + 8) & ~7);
        else if (character >= ' ' && (character < '\x7f' || character > '\x9f')) this.print(character);
      }
    }
    this.pending = this.pending.slice(offset, offset + 4096);
    if (this.changed || row !== this.cursorRow() || column !== this.cursorCol() || visible !== this.visible)
      this.recordFrame(nowMs);
  }

  private print(character: string) {
    const buffer = this.buffer;
    const lineBefore = buffer.lines[buffer.row];
    let previousColumn = buffer.column - 1;
    while (previousColumn >= 0 && lineBefore?.[previousColumn]?.text === '') previousColumn--;
    const previous = lineBefore?.[previousColumn];
    const width = Bun.stringWidth(character);
    if (
      !width ||
      (previous?.text.endsWith('\u200d') &&
        Bun.stringWidth(previous.text + character) <= buffer.column - previousColumn)
    ) {
      if (previous?.text && previous.text.length + character.length <= cellLimit) {
        previous.text += character;
        this.changed = true;
      }
      return;
    }
    if (width > this.columns) return;
    if (buffer.column + width > this.columns) {
      buffer.column = 0;
      this.down();
    }
    const line = (buffer.lines[buffer.row] ??= []);
    const from = buffer.column;
    const to = from + width;
    // Ghi đè một nửa của ký tự rộng (wide glyph) sẽ xóa nửa còn lại.
    if (line[from]?.text === '' || line[to]?.text === '') this.eraseCells(line, from, to);
    while (line.length < from) line.push(undefined);
    for (let col = from; col < to; col++) {
      const text = col === from ? character : '';
      const cell = line[col];
      if (cell?.text !== text || !styleEqual(cell.style, this.style)) {
        line[col] = {text, style: this.style};
        this.changed ||= text !== ' ' || !!cell || this.style.bg !== undefined || !!this.style.inverse;
      }
    }
    buffer.column = to;
  }

  private down(count = 1) {
    const buffer = this.buffer;
    if (buffer.row <= buffer.scrollBottom && buffer.row + count > buffer.scrollBottom) {
      this.scroll(buffer.scrollTop, buffer.scrollBottom - buffer.row - count);
      buffer.row = buffer.scrollBottom;
    } else buffer.row = Math.min(this.rows - 1, buffer.row + count);
  }

  private scroll(top: number, offset: number) {
    const {lines, scrollBottom: bottom} = this.buffer;
    const count = Math.sign(offset) * Math.min(Math.abs(offset), bottom - top + 1);
    const start = count > 0 ? bottom : top;
    const end = count > 0 ? top : bottom;
    const direction = count > 0 ? -1 : 1;
    for (let row = start; count && (end - row) * direction >= 0; row += direction) {
      const source = row - count;
      const line = source >= top && source <= bottom ? lines[source] : undefined;
      this.changed ||= !!(lines[row]?.some(Boolean) || line?.some(Boolean));
      lines[row] = line ?? [];
    }
  }

  private clampPosition(position: Position) {
    position.row = Math.min(position.row, this.rows - 1);
    position.column = Math.min(position.column, this.columns - 1);
  }

  private saveCursor() {
    this.buffer.saved = {row: this.buffer.row, column: this.cursorCol() - 1};
  }

  private restoreCursor() {
    const {saved} = this.buffer;
    if (saved) ({row: this.buffer.row, column: this.buffer.column} = saved);
  }

  private eraseCells(line: Line | undefined, from: number, to = Infinity) {
    if (!line) return;
    while (from > 0 && line[from]?.text === '') from--;
    while (line[to]?.text === '') to++;
    const end = Math.min(line.length, to);
    for (let col = from; col < end; col++) {
      this.changed ||= line[col] !== undefined;
      line[col] = undefined;
    }
    if (to >= line.length) line.length = Math.min(from, line.length);
  }

  private trimLine(line: Line) {
    if (line[this.columns]?.text === '') this.eraseCells(line, this.columns, this.columns + 1);
    line.length = Math.min(this.columns, line.length);
  }

  private editCharacters(command: string, n: number) {
    const {row, lines} = this.buffer;
    const col = this.cursorCol() - 1;
    const line = lines[row];
    if (!line || line.length <= col) return;
    const count = Math.min(n, this.columns - col);
    if (line[col]?.text === '') {
      this.eraseCells(line, col, col + 1);
      // Khôi phục các ô đã xóa để phần dịch chuyển vẫn bắt đầu tại vị trí con trỏ.
      while (line.length < col) line.push(undefined);
    }
    if (command === 'P') {
      if (line[col + count]?.text === '') this.eraseCells(line, col + count, col + count + 1);
      line.splice(col, count);
    } else {
      line.splice(col, 0, ...Array<undefined>(count).fill(undefined));
      this.trimLine(line);
    }
    this.changed = true;
  }

  private privateModes(parameters: string, enabled: boolean, nowMs: number) {
    for (const mode of parameters.split(';')) {
      if (mode === '25') this.visible = enabled;
      else if (mode === '47' || mode === '1047' || mode === '1049') {
        if (enabled && !this.main) {
          this.main = this.buffer;
          this.buffer = mode !== '1049' && this.alternate ? this.alternate : this.emptyBuffer();
          this.alternate = undefined;
          this.changed = true;
          this.redraw(nowMs);
        } else if (!enabled && this.main) {
          this.alternate = mode === '47' ? this.buffer : undefined;
          this.buffer = this.main;
          this.main = undefined;
          this.changed = true;
        }
      }
    }
  }

  private control(parameters: string, command: string, nowMs: number) {
    if (parameters.startsWith('?')) {
      if (command === 'h' || command === 'l') this.privateModes(parameters.slice(1), command === 'h', nowMs);
      return;
    }
    if (command === 'm') {
      this.style = styleAfter(this.style, parameters);
      return;
    }
    const values = parameters.split(';').map(Number);
    if (values.some(value => value < 0 || !Number.isFinite(value))) return;
    const n = values[0] || 1;
    const mode = values[0] ?? 0;
    const buffer = this.buffer;
    const column = this.cursorCol() - 1;
    if (command === 'A' || command === 'F') {
      buffer.row = Math.max(0, buffer.row - n);
      if (command === 'F') buffer.column = 0;
    } else if (command === 'B') buffer.row = Math.min(this.rows - 1, buffer.row + n);
    else if (command === 'C') buffer.column = Math.min(this.columns - 1, column + n);
    else if (command === 'D') buffer.column = Math.max(0, column - n);
    else if (command === 'G' || command === '`') buffer.column = Math.min(this.columns - 1, n - 1);
    else if (command === 'd') buffer.row = Math.min(this.rows - 1, n - 1);
    else if (command === 'H' || command === 'f') {
      buffer.row = Math.min(this.rows - 1, n - 1);
      buffer.column = Math.min(this.columns - 1, (values[1] || 1) - 1);
    } else if (command === 'E') {
      this.down(n);
      buffer.column = 0;
    } else if (command === 'K') {
      const line = buffer.lines[buffer.row];
      if (mode === 0) this.eraseCells(line, column);
      else if (mode === 1) this.eraseCells(line, 0, column + 1);
      else if (mode === 2) this.eraseCells(line, 0);
    } else if (command === 'J') {
      if (mode === 2 || (mode === 0 && buffer.row === 0 && buffer.column === 0)) {
        this.redraw(nowMs);
        this.changed ||= buffer.lines.length > 0;
        buffer.lines = [];
      } else if (mode === 0) {
        const removed = buffer.lines.splice(buffer.row + 1);
        this.changed ||= removed.some(line => line.some(Boolean));
        this.eraseCells(buffer.lines[buffer.row], column);
      } else if (mode === 1) {
        for (let row = 0; row < buffer.row; row++) this.eraseCells(buffer.lines[row], 0);
        this.eraseCells(buffer.lines[buffer.row], 0, column + 1);
      }
      // Chế độ 3 xóa vùng cuộn lịch sử. Màn hình này chỉ giữ lại viewport.
    } else if (command === 'r') {
      const bottom = (values[1] || this.rows) - 1;
      if (bottom < this.rows && (n - 1 < bottom || (this.rows === 1 && bottom === 0 && n === 1))) {
        buffer.scrollTop = n - 1;
        buffer.scrollBottom = bottom;
        buffer.row = buffer.column = 0;
      }
    } else if (command === 'S' || command === 'T') {
      this.scroll(buffer.scrollTop, command === 'S' ? -n : n);
    } else if (command === 'L' || command === 'M') {
      if (buffer.row >= buffer.scrollTop && buffer.row <= buffer.scrollBottom)
        this.scroll(buffer.row, command === 'L' ? n : -n);
    } else if (command === 'P' || command === '@') this.editCharacters(command, n);
    else if (command === 'X') this.eraseCells(buffer.lines[buffer.row], column, column + n);
    else if (command === 's') this.saveCursor();
    else if (command === 'u') this.restoreCursor();
  }
}
