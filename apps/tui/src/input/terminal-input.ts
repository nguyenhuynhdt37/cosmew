/** Startup-only terminal string drain. Never install this stateful parser in the live key path. */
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
  /** Restore the framing state when a terminal control string crosses an input-reader handoff. */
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
        if (char === '\\' && this.swallowed) continue; // Orphaned ST after a swallowed string.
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
