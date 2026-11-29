import type {CapturedFrame} from '@opentui/core';

export const REGIONS = [
  'transcript',
  'streaming tail',
  'spinner/tip',
  'footer',
  'effort',
  'borders/backgrounds',
  'control',
] as const;
export type Region = (typeof REGIONS)[number];
export const frameRegion = (row: number): Region =>
  row < 29
    ? 'transcript'
    : row < 32
      ? 'streaming tail'
      : row < 34
        ? 'spinner/tip'
        : row === 34
          ? 'effort'
          : row >= 38
            ? 'footer'
            : 'borders/backgrounds';
export const counts = () => Object.fromEntries(REGIONS.map(region => [region, 0])) as Record<Region, number>;

/** Actual native cell changes, including attributes and blank background cells. */
export function changedCells(before: CapturedFrame, after: CapturedFrame) {
  const expand = (frame: CapturedFrame, y: number) =>
    frame.lines[y]!.spans.flatMap(span => {
      const style = `${span.fg.toInts()}/${span.bg.toInts()}/${span.attributes}`;
      return Array.from(span.text).flatMap(char =>
        Array.from({length: Bun.stringWidth(char)}, () => `${char}:${style}`),
      );
    });
  return Array.from({length: after.rows}, (_, y) => {
    const left = expand(before, y),
      right = expand(after, y);
    return Array.from({length: after.cols}, (_, x) => x).filter(x => left[x] !== right[x]);
  });
}

/** Independent, styled VT screen oracle for the native encoder's restricted
 * protocol. It applies DECSTBM/SU as a terminal does, rather than sharing the
 * optimizer's row matching or residual-diff implementation. */
export class FrameScreen {
  cells: string[][];
  private x = 0;
  private y = 0;
  private top = 0;
  private bottom: number;
  private fg = 'default';
  private bg = 'default';
  private attributes = new Set<number>();
  private link = '';
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.bottom = height - 1;
    this.cells = Array.from({length: height}, () => Array<string>(width).fill(' |default|default||'));
  }
  write(input: string) {
    const bytes = counts();
    const rows = new Set<number>();
    const painted = counts();
    let scrolling = 0;
    for (let at = 0; at < input.length;) {
      if (input.startsWith('\x1b]', at)) {
        const end = /\x07|\x1b\\/.exec(input.slice(at));
        if (!end) throw new Error('Incomplete OSC');
        const raw = input.slice(at, at + end.index + end[0].length);
        if (raw.startsWith('\x1b]8;')) this.link = raw.slice(raw.indexOf(';', 4) + 1, -end[0].length);
        bytes.control += Buffer.byteLength(raw);
        at += raw.length;
      } else if (input.startsWith('\x1b[', at)) {
        const match = /^\x1b\[([0-?]*)([ -/]*)([@-~])/.exec(input.slice(at));
        if (!match) throw new Error('Incomplete CSI');
        const [raw, args, , cmd] = match;
        const values = args!.split(';').map(Number);
        let region: Region = 'control';
        if (cmd === 'H') {
          this.y = (values[0] || 1) - 1;
          this.x = (values[1] || 1) - 1;
          region = frameRegion(this.y);
        } else if (cmd === 'm') {
          region = frameRegion(this.y);
          for (let i = 0; i < values.length; i++) {
            const code = values[i]!;
            if (!code) {
              this.fg = this.bg = 'default';
              this.attributes.clear();
            } else if (code === 38 || code === 48) {
              const n = values[i + 1] === 2 ? 4 : 2;
              const value = values.slice(i + 1, i + n + 1).join(',');
              if (code === 38) this.fg = value;
              else this.bg = value;
              i += n;
            } else if (code === 39) this.fg = 'default';
            else if (code === 49) this.bg = 'default';
            else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) this.fg = String(code);
            else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) this.bg = String(code);
            else if (code < 10 || code === 53) this.attributes.add(code);
            else if (code === 22) {
              this.attributes.delete(1);
              this.attributes.delete(2);
            } else this.attributes.delete(code === 55 ? 53 : code - 20);
          }
        } else if (cmd === 'r' && !args!.startsWith('?')) {
          this.top = (values[0] || 1) - 1;
          this.bottom = (values[1] || this.height) - 1;
          this.x = this.y = 0;
        } else if (cmd === 'S') {
          const n = values[0] || 1;
          scrolling++;
          for (let y = this.top; y <= this.bottom; y++)
            this.cells[y] =
              y + n <= this.bottom
                ? this.cells[y + n]!.slice()
                : Array<string>(this.width).fill(` |${this.fg}|${this.bg}||`);
        } else if (cmd === 'J' && values[0] === 2) {
          this.cells = Array.from({length: this.height}, () => Array<string>(this.width).fill(' |default|default||'));
        }
        bytes[region] += Buffer.byteLength(raw);
        at += raw.length;
      } else if (input[at] === '\x1b') {
        bytes.control += 2;
        at += 2;
      } else {
        const char = String.fromCodePoint(input.codePointAt(at)!);
        at += char.length;
        if (char < ' ') {
          bytes.control += Buffer.byteLength(char);
          continue;
        }
        if (this.x === this.width) {
          this.x = 0;
          this.y++;
        }
        const region = frameRegion(this.y);
        bytes[region] += Buffer.byteLength(char);
        const width = Bun.stringWidth(char);
        if (this.y < this.height && width) {
          this.cells[this.y]![this.x] =
            `${char}|${this.fg}|${this.bg}|${[...this.attributes].sort((a, b) => a - b)}|${this.link}`;
          for (let x = 1; x < width; x++) this.cells[this.y]![this.x + x] = '';
          rows.add(this.y);
          painted[region] += width;
        }
        this.x += width;
      }
    }
    return {bytes, rows: [...rows], painted, scrolling};
  }
}
