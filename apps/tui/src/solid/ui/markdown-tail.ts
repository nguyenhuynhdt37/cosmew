import {
  TextBufferRenderable,
  type NativeRenderableIntegration,
  type RenderContext,
  type TextBufferOptions,
} from '@opentui/core';
import {extend} from '@opentui/solid';
import {Lexer, type Token, type Tokens} from 'marked';
import {decode, inlineRuns, markdownFenceOpen} from '../../core/ui/markdown-logic';
import {safeText, stringCells, wrapRuns} from '../../core/ui/text-layout';
import {wrapSource} from '../../core/ui/diff-logic';

/** OpenTUI's shared TextBufferView owns both measurement and paint for this node. */
export class MarkdownTailRenderable extends TextBufferRenderable {
  static override readonly nativeIntegration: NativeRenderableIntegration = {
    ...TextBufferRenderable.nativeIntegration,
    kind: 'text_view',
  };
  private value = '';

  constructor(ctx: RenderContext, options: TextBufferOptions) {
    super(ctx, options, true);
  }

  write(text: string) {
    if (text === this.value) return;
    if (text.startsWith(this.value)) this.textBuffer.append(text.slice(this.value.length));
    else this.textBuffer.setText(text);
    this.value = text;
    this.updateTextInfo();
  }
}
extend({cosmew_markdown_tail: MarkdownTailRenderable});
declare module '@opentui/solid' {
  interface OpenTUIComponents {
    cosmew_markdown_tail: typeof MarkdownTailRenderable;
  }
}

export function openMarkdownBlock(tokens: Token[]): number {
  const index = tokens.findLastIndex(token => token.type !== 'space');
  if (index < 0) return -1;
  const token = tokens[index]!;
  const ending = tokens.length > index + 1 ? tokens.at(-1)!.raw : '';
  if (token.type === 'heading' && (ending || token.raw.endsWith('\n'))) return -1;
  if (token.type === 'paragraph' && /\n[ \t]*\n$/.test(token.raw + ending)) return -1;
  if (
    token.type === 'code' &&
    /^ {0,3}(`{3,}|~{3,})/.test(token.raw) &&
    (ending || token.raw.endsWith('\n')) &&
    !markdownFenceOpen(token.raw)
  )
    return -1;
  return index;
}

/** Project glyphs using the same inline rules as Markdown, without creating renderables. */
export function markdownTailText(token: Token, width: number, depth = 0): string {
  if (depth > 24) return '…';
  const blocks = (tokens: Token[], columns: number) =>
    tokens.filter(part => part.type !== 'space').map(part => markdownTailText(part, columns, depth + 1));
  switch (token.type) {
    case 'heading':
    case 'paragraph':
    case 'text':
      return wrapRuns(inlineRuns(token.tokens ?? Lexer.lexInline(token.text)), width)
        .map(row => row.map(run => run.text).join(''))
        .join('\n');
    case 'code':
      return safeText(token.text)
        .split('\n')
        .flatMap(line => wrapSource(line, width))
        .join('\n');
    case 'list': {
      const start = Number(token.start || 1);
      const digits = String(start + token.items.length - 1).length;
      return token.items
        .map((item: Tokens.ListItem, index: number) => {
          const marker = token.ordered ? `${String(start + index).padStart(digits)}. ` : '- ';
          const prefix = item.task ? `${marker}[${item.checked ? 'x' : ' '}] ` : marker;
          const indent = ' '.repeat(stringCells(prefix));
          const body = blocks(item.tokens, Math.max(1, width - indent.length)).join('\n');
          return prefix + body.replaceAll('\n', '\n' + indent);
        })
        .join('\n');
    }
    case 'blockquote':
      return blocks(token.tokens ?? [], Math.max(1, width - 2))
        .flatMap(text => text.split('\n').map(line => '│ ' + line))
        .join('\n');
    case 'hr':
      return '─'.repeat(width);
    default:
      return wrapSource(safeText(decode(token.raw)), width).join('\n');
  }
}
