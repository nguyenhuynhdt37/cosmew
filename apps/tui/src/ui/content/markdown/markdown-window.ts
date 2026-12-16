import {
  createTextAttributes,
  parseColor,
  StyledText,
  type Renderable,
  type TextChunk,
  TextRenderable,
} from '@opentui/core';
import {extend} from '@opentui/solid';
import {Lexer, type Token, type Tokens} from 'marked';
import type {ThemeValue} from '../../../contexts/theme';
import type {MarkdownProps} from './types';
import {highlightedCode} from '../code-highlight';
import {inlineRuns, type InlineStyle} from './markdown-logic';
import {safeText, stringCells, type WrapRun, wrapRuns} from '../../primitives/text-layout';
import {wrapHighlightedLine} from '../highlight';

type Row = readonly TextChunk[];
const newline: TextChunk = {__isChunk: true, text: '\n'};
const blank: Row = [{__isChunk: true, text: ' '}];

function codeRows(token: Tokens.Code, width: number, theme: ThemeValue, foreground: string | undefined): Row[] {
  const text = safeText(token.text.slice(0, 262144));
  const language = token.lang?.split(/\s/)[0] ?? '';
  return highlightedCode(text, language, theme)
    .split('\n')
    .flatMap(line =>
      wrapHighlightedLine(line, width).map(row =>
        row.length
          ? row.map(run => {
              const color = run.color ?? foreground;
              return {__isChunk: true, text: run.text, fg: color ? parseColor(color) : undefined};
            })
          : blank,
      ),
    );
}

function projectRows(
  token: Token,
  width: number,
  theme: ThemeValue,
  foreground: string | undefined,
  tone?: MarkdownProps['tone'],
): readonly Row[] | undefined {
  const styled = (run: WrapRun<InlineStyle>, color?: string, bold?: boolean, underline?: boolean): TextChunk => {
    const style = run.style;
    const fg = (style?.colorToken && theme.color(style.colorToken)) ?? color;
    return {
      __isChunk: true,
      text: run.text,
      fg: fg ? parseColor(fg) : undefined,
      attributes: createTextAttributes({
        ...style,
        bold: bold || style?.bold,
        underline: underline || style?.underline,
      }),
    };
  };
  const prose = (
    token: Tokens.Text | Tokens.Paragraph | Tokens.Heading,
    columns: number,
    headingColor?: string,
    heading?: boolean,
    underline?: boolean,
  ) =>
    wrapRuns(inlineRuns(token.tokens ?? Lexer.lexInline(token.text)), columns).map(row =>
      row.length ? row.map(run => styled(run, heading ? headingColor : foreground, heading, underline)) : blank,
    );
  switch (token.type) {
    case 'text':
    case 'paragraph':
      return prose(token as Tokens.Text | Tokens.Paragraph, width);
    case 'heading': {
      const heading = token as Tokens.Heading;
      const headingColor =
        heading.depth >= 3 ? (tone === 'thinking' ? foreground : theme.color('info')) : theme.color('markdownHeading');
      return prose(heading, width, headingColor, true, heading.depth === 1);
    }
    case 'hr':
      return [[styled({text: '─'.repeat(width)}, theme.color('border'))]];
    case 'code':
      if (/^(?:diff|patch)\s*$/i.test(token.lang ?? '')) return;
      return codeRows(token as Tokens.Code, width, theme, foreground);
    case 'list': {
      const list = token as Tokens.List;
      const result: Row[] = [];
      const start = Number(list.start || 1);
      const digits = String(start + list.items.length - 1).length;
      for (const [index, item] of list.items.entries()) {
        const body = item.tokens.filter(part => part.type !== 'space');
        if (body.length !== 1 || (body[0]!.type !== 'text' && body[0]!.type !== 'paragraph')) return;
        const marker = list.ordered ? `${String(start + index).padStart(digits)}. ` : '- ';
        const prefix = item.task ? `${marker}[${item.checked ? 'x' : ' '}] ` : marker;
        const indent = stringCells(prefix);
        if (width <= indent) return;
        const label = styled({text: prefix}, theme.color(item.task && item.checked ? 'success' : 'info'));
        const pad = styled({text: ' '.repeat(indent)});
        for (const [at, row] of prose(body[0] as Tokens.Text | Tokens.Paragraph, width - indent).entries())
          result.push([at ? pad : label, ...row]);
      }
      return result;
    }
  }
}

/**
 * Các hàng logic chính xác cho block Markdown có bố cục văn bản phẳng. Block phức tạp
 * giữ renderer tổng quát. Token không đổi giữ nguyên đối tượng hàng.
 */
export function createMarkdownRows() {
  let width = 0;
  let palette: ThemeValue['tokens'] | undefined;
  let highlighting: boolean | undefined;
  let foreground: string | undefined;
  let lastTone: MarkdownProps['tone'];
  let blocks: Token[] = [];
  const rows: Row[] = [];
  const ends: number[] = [];
  let unsupported: Token | undefined;
  return (
    tokens: readonly Token[],
    columns: number,
    colors: ThemeValue,
    prose: string | undefined,
    tone?: MarkdownProps['tone'],
  ) => {
    if (
      width !== columns ||
      palette !== colors.tokens ||
      highlighting !== colors.syntaxHighlighting ||
      foreground !== prose ||
      lastTone !== tone
    ) {
      width = columns;
      palette = colors.tokens;
      highlighting = colors.syntaxHighlighting;
      foreground = prose;
      lastTone = tone;
      blocks = [];
      rows.length = ends.length = 0;
      unsupported = undefined;
    }
    // Token khoảng trắng cuối chỉ kết thúc block. Hàng trống giữa các block
    // mang định danh ổn định riêng, giống hệt marginBottom trong Blocks.
    let first = 0;
    let index = 0;
    for (; index < tokens.length && first < blocks.length; index++) {
      const token = tokens[index]!;
      if (token.type === 'space') continue;
      if (blocks[first] !== token) break;
      first++;
    }
    blocks.length = ends.length = first;
    rows.length = ends[first - 1] ?? 0;
    for (; index < tokens.length; index++) {
      const token = tokens[index]!;
      if (token.type === 'space') continue;
      if (token === unsupported) return;
      const projected = projectRows(token, width, colors, prose, tone);
      if (!projected) {
        unsupported = token;
        return;
      }
      if (blocks.length && blocks.at(-1)!.type !== 'text') rows.push(blank);
      for (const row of projected) rows.push(row);
      blocks.push(token);
      ends.push(rows.length);
    }
    return rows;
  };
}

/**
 * Callback bố cục chạy bên trong khung hình gốc. Thay đổi đã xếp hàng tham gia
 * vào khung đó, nên yêu cầu renderer chạy thêm lượt thứ hai là dư thừa.
 */
export class MarkdownWindowText extends TextRenderable {
  private composing = false;

  override requestRender() {
    if (this.composing) this.markDirty();
    else super.requestRender();
  }

  paint(top: number, content: StyledText | undefined, composing: boolean) {
    this.composing = composing;
    try {
      if (this.top !== top) this.top = top;
      if (content) this.content = content;
    } finally {
      this.composing = false;
    }
  }
}
extend({cosmew_markdown_window: MarkdownWindowText});
declare module '@opentui/solid' {
  interface OpenTUIComponents {
    cosmew_markdown_window: typeof MarkdownWindowText;
  }
}

/**
 * Chiều cao logic vẫn ở trong Yoga. Chỉ các hàng trong viewport cùng hai hàng overscan
 * được mã hoá vào một buffer văn bản gốc duy nhất có thể bôi đen.
 */
export function createMarkdownWindow() {
  let rows: readonly Row[] = [];
  let root: Renderable | undefined;
  let text: MarkdownWindowText | undefined;
  let top = 0;
  let height = 0;
  let origin = 0;
  let previous: Row[] = [];
  let logicalHeight = -1;
  const setHeight = () => {
    if (root && !root.isDestroyed && logicalHeight !== rows.length) root.height = logicalHeight = rows.length;
  };
  const paint = (composing = false) => {
    if (!text || text.isDestroyed) return;
    const start = Math.max(0, Math.min(rows.length, top - origin - 2));
    const end = Math.max(start, Math.min(rows.length, top + height - origin + 2));
    const length = end - start;
    if (previous.length === length && previous.every((row, index) => row === rows[start + index])) {
      if (text.top !== start) text.paint(start, undefined, composing);
      return;
    }
    previous = rows.slice(start, end);
    const chunks: TextChunk[] = [];
    for (const row of previous) {
      if (chunks.length) chunks.push(newline);
      for (const chunk of row) chunks.push(chunk);
    }
    text.paint(start, new StyledText(chunks), composing);
  };
  return {
    attachRoot(node: Renderable) {
      root = node;
      logicalHeight = -1;
      setHeight();
    },
    attachText(node: MarkdownWindowText) {
      text = node;
      previous = [];
      paint();
    },
    update(next: readonly Row[]) {
      rows = next;
      setHeight();
      paint();
    },
    viewport(start: number, size: number, offset: number, composing: boolean) {
      top = start;
      height = size;
      origin = offset;
      paint(composing);
    },
  };
}
