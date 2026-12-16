/** Loại bỏ lệnh terminal và byte điều khiển trước khi render. Giữ nguyên dấu xuống dòng văn bản. */
export function safeText(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\t/g, '    ');
}
export const graphemes = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
/** Độ rộng của chuỗi terminal, bao gồm cả emoji ghép và chuỗi dấu kết hợp. */
export function stringCells(text: string): number {
  return Bun.stringWidth(text);
}
export interface WrapRun<Style = 'code' | 'command'> {
  text: string;
  /** Cách trình bày được bảo toàn xuyên suốt quá trình ngắt dòng trong tin nhắn người dùng. */
  style?: Style;
}
/** Tên lệnh slash ở đầu bản nháp, không bao gồm các tham số của nó. */
export function leadingSlashCommand(text: string): RegExpExecArray | null {
  return /^(\s*)(\/[^\s/]*)/.exec(text);
}
/**
 * Ngắt từ tham lam các đoạn có kiểu theo `width` ô; `\n` luôn ngắt dòng. Từ dài hơn một dòng sẽ bị cắt.
 * Đầu ra giữ mọi ký tự (khoảng trắng cuối dòng tại điểm ngắt mềm bị loại bỏ).
 */
export function wrapRuns<Style>(runs: readonly WrapRun<Style>[], width: number): WrapRun<Style>[][] {
  const limit = Math.max(1, Math.floor(width));
  const lines: WrapRun<Style>[][] = [];
  let line: WrapRun<Style>[] = [];
  let used = 0;
  let word: {text: string; width: number; style?: Style}[] = [];
  let wordWidth = 0;
  const append = (text: string, style?: Style) => {
    if (!text) return;
    const last = line.at(-1);
    if (last && last.style === style) last.text += text;
    else line.push(style !== undefined ? {text, style} : {text});
  };
  const flush = () => {
    lines.push(line);
    line = [];
    used = 0;
  };
  const flushWord = () => {
    if (!word.length) return;
    if (used + wordWidth > limit && used > 0) {
      // Chỉ các khoảng trắng tại điểm ngắt mềm biến mất. Giữ nguyên kiểu gắn với phần văn bản còn lại.
      while (line.length) {
        const last = line.at(-1)!;
        last.text = last.text.replace(/ +$/, '');
        if (last.text) break;
        line.pop();
      }
      if (line.length) flush();
      else used = 0;
    }
    for (const part of word) {
      if (used + part.width <= limit) {
        append(part.text, part.style);
        used += part.width;
      } else if (!/[^\x20-\x7e]/.test(part.text)) {
        // Đoạn ASCII có đúng một ô mỗi đơn vị mã. Chỉ cắt ở ranh giới hàng;
        // không tạo hàng triệu đối tượng grapheme/ô cho một prompt dán lớn.
        for (let at = 0; at < part.text.length;) {
          if (used >= limit) flush();
          const end = Math.min(part.text.length, at + limit - used);
          append(part.text.slice(at, end), part.style);
          used += end - at;
          at = end;
        }
      } else {
        // Từ Unicode vừa khung đã đi đường nhanh ở trên. Chỉ tách phân đoạn cho từ
        // quá khổ, giữ nguyên emoji ghép, dấu kết hợp và grapheme độ rộng bằng 0.
        for (const {segment} of graphemes.segment(part.text)) {
          const size = stringCells(segment);
          if (used + size > limit && used > 0) flush();
          append(segment, part.style);
          used += size;
        }
      }
    }
    word = [];
    wordWidth = 0;
  };
  for (const {text, style} of runs) {
    // Từ có thể vắt ngang ranh giới kiểu/đoạn, nên cộng dồn tổng độ rộng tới khi
    // gặp khoảng trắng/xuống dòng thay vì coi mỗi span có kiểu là một từ mới.
    for (const match of text.matchAll(/[^ \r\n]+|\r\n|\r| +|\n/g)) {
      const part = match[0];
      if (part === '\n') {
        flushWord();
        flush();
      } else if (part[0] === ' ') {
        flushWord();
        const count = Math.max(0, Math.min(part.length, limit - used));
        append(part.slice(0, count), style);
        used += count;
      } else {
        const size = stringCells(part);
        word.push(style !== undefined ? {text: part, width: size, style} : {text: part, width: size});
        wordWidth += size;
      }
    }
  }
  flushWord();
  if (line.length || !lines.length) flush();
  return lines;
}
/** Ngắt dòng văn bản thuần dùng cho lề số dòng và dòng kết quả. */
export function wrapText(text: string, width: number): string[] {
  return wrapRuns([{text}], width).map(line => line.map(run => run.text).join(''));
}
/** Ký hiệu nối `⎿` của kết quả tool: hai dấu cách, ký tự, hai dấu cách (5 ô). */
export const RESULT_PREFIX = '  ⎿  ';
export const RESULT_INDENT = 5;
/** Tách chữ số ra khỏi tóm tắt để có thể in đậm các con số, giống bản tham chiếu. */
export function emphasizeDigits(text: string): {text: string; bold: boolean}[] {
  return text
    .split(/(\d+)/)
    .filter(part => part !== '')
    .map(part => ({text: part, bold: /^\d+$/.test(part)}));
}

/** Ngắt từ cứng trên văn bản thuần, giữ khoảng trắng tại ranh giới hàng (không cắt khoảng trắng cuối). */
export function wrapTextPreservingSpaces(source: string, width: number): string {
  const limit = Math.max(1, Math.floor(width));
  return source
    .normalize()
    .split('\n')
    .map(sourceLine => {
      const rows: string[] = [''];
      let used = 0;
      const newline = () => {
        rows.push('');
        used = 0;
      };
      for (const [index, word] of sourceLine.split(' ').entries()) {
        if (index) {
          if (used >= limit) newline();
          rows[rows.length - 1] += ' ';
          used++;
        }
        const size = stringCells(word);
        if (size <= limit) {
          if (used + size > limit) newline();
          rows[rows.length - 1] += word;
          used += size;
        } else {
          for (const {segment} of graphemes.segment(word)) {
            const cells = stringCells(segment);
            if (used + cells > limit && used) newline();
            rows[rows.length - 1] += segment;
            used += cells;
          }
        }
      }
      return rows.join('\n');
    })
    .join('\n');
}

/** Cắt theo ô dùng chung bởi các adapter văn bản gốc. Kiểu đi theo các grapheme được giữ lại. */
export function truncateRuns<Style>(
  runs: readonly WrapRun<Style>[],
  width: number,
  position: 'start' | 'middle' | 'end' = 'end',
): WrapRun<Style>[] {
  const limit = Math.max(0, Math.floor(width));
  const parts = runs.flatMap(run =>
    [...graphemes.segment(run.text)].map(({segment}) => ({
      text: segment,
      style: run.style,
      width: stringCells(segment),
    })),
  );
  const total = parts.reduce((sum, part) => sum + part.width, 0);
  if (total <= limit) return runs.map(run => ({...run}));
  if (!limit) return [];
  if (limit === 1) return [{text: '…', style: runs[0]?.style}];
  const take = (start: number, end: number) => {
    let cell = 0;
    return parts
      .filter(part => {
        const at = cell;
        cell += part.width;
        return at >= start && cell <= end;
      })
      .map(({text, style}) => ({text, style}));
  };
  const left = position === 'start' ? 0 : position === 'middle' ? Math.ceil((limit - 1) / 2) : limit - 1;
  const right = position === 'end' ? 0 : limit - 1 - left;
  const prefix = take(0, left);
  const suffix = take(total - right, total);
  return [...prefix, {text: '…', style: prefix.at(-1)?.style ?? suffix[0]?.style ?? runs[0]?.style}, ...suffix];
}
export function truncateText(source: string, width: number, position: 'start' | 'middle' | 'end' = 'end'): string {
  return source
    .split('\n')
    .map(line =>
      truncateRuns([{text: line}], width, position)
        .map(run => run.text)
        .join(''),
    )
    .join('\n');
}

/** Giữ đầy đủ thành phần cuối khi vừa khung, thay các thư mục cha bằng dấu ba chấm. */
export function truncatePath(path: string, width: number): string {
  if (stringCells(path) <= width) return path;
  const lastSlash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (lastSlash < 0) return truncateText(path, width, 'middle');
  const tail = path.slice(lastSlash);
  const headWidth = width - stringCells(tail);
  if (headWidth > 0) return truncateText(path.slice(0, lastSlash), headWidth) + tail;
  if (headWidth === 0) return '…' + tail.slice(1);
  return truncateText(path, width, 'middle');
}
