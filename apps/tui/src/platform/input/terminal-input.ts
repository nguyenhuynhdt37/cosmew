/** Bộ xả chuỗi terminal chỉ dùng lúc khởi động. Không bao giờ cài bộ phân tích có trạng thái này vào luồng phím trực tiếp. */
export class TerminalStringFilter {
  private string: string | undefined;
  private escape = false;
  private swallowed = false;
  get pendingEscape(): boolean {
    return this.escape && !this.string;
  }
  flushEscape(): string {
    if (!this.pendingEscape) return '';
    this.escape = false;
    return '\x1b';
  }
  /** Khôi phục trạng thái đóng khung khi một chuỗi điều khiển terminal vắt ngang lượt bàn giao bộ đọc đầu vào. */
  pendingStringPrefix(): string {
    return this.string ? '\x1b' + this.string + (this.escape ? '\x1b' : '') : '';
  }
  feed(chunk: string): string {
    let output = '';
    for (const char of chunk) {
      if (this.string) {
        if (char === '\x07' || (this.escape && char === '\\')) {
          this.string = undefined;
          this.swallowed = true;
        }
        this.escape = char === '\x1b';
        continue;
      }
      if (this.escape) {
        this.escape = false;
        if (char === ']' || char === 'P' || char === '_') {
          this.string = char;
          continue;
        }
        if (char === '\\' && this.swallowed) continue; // ST mồ côi sau một chuỗi đã bị nuốt.
        output += '\x1b';
      }
      if (char === '\x1b') this.escape = true;
      else {
        output += char;
        this.swallowed = false;
      }
    }
    return output;
  }
}
