import type {ThemeTokenKey} from '@cosmew/contracts';
import {Lexer, type Token} from 'marked';
import {safeText, stringCells, type WrapRun} from './text-layout';
import {renderCache} from './render-cache';
export function decode(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const named: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};
    if (named[entity]) return named[entity];
    const code = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
export type InlineStyle = {bold?: boolean; italic?: boolean; strikethrough?: boolean; underline?: boolean} & {
  colorToken?: ThemeTokenKey;
};

export function inlineRuns(tokens: Token[], style?: InlineStyle, depth = 0): WrapRun<InlineStyle>[] {
  if (depth > 24) return [{text: '…', style}];
  return tokens.flatMap(token => {
    const nested = (tone = style) =>
      'tokens' in token && token.tokens
        ? inlineRuns(token.tokens, tone, depth + 1)
        : [{text: safeText(decode('text' in token ? token.text : token.raw)), style: tone}];
    switch (token.type) {
      case 'strong':
        return nested({...style, bold: true});
      case 'em':
        return nested({...style, italic: true});
      case 'del':
        return nested({...style, strikethrough: true});
      case 'codespan':
        return nested({...style, colorToken: 'markdownCode'});
      case 'link': {
        const link = {...style, underline: true, colorToken: 'info'} as const;
        return [...nested(link), {text: ` (${safeText(token.href)})`, style: link}];
      }
      case 'image':
        return [
          {text: `[image: ${safeText(token.text)}] (${safeText(token.href)})`, style: {...style, colorToken: 'info'}},
        ];
      case 'br':
        return [{text: '\n', style}];
      default:
        return nested();
    }
  });
}

/**
 * Common long Markdown answers consist of short paragraphs, headings and single-line code fences.
 * Each supported block is known to consume one Ink row. Fall back to the regular layout for blocks
 * whose exact height depends on wrapping, nested structure or a multi-line code renderer.
 */
export function singleLineBlocks(tokens: Token[], width: number): (Token | null)[] | undefined {
  const blocks = tokens.filter(token => token.type !== 'space');
  if (blocks.length < 48) return;
  const rows: (Token | null)[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const token = blocks[index]!;
    if (token.type === 'code') {
      if (
        !token.text ||
        /[\t\n]/.test(token.text) ||
        ['diff', 'patch'].includes(token.lang ?? '') ||
        stringCells(token.text) > width
      )
        return;
    } else if (
      !['text', 'heading', 'paragraph'].includes(token.type) ||
      /[\n&<>\[]/.test(token.raw.trim()) ||
      !token.raw.trim() ||
      stringCells(token.raw.trim()) > width
    )
      return;
    rows.push(token);
    if (index < blocks.length - 1 && token.type !== 'text') rows.push(null);
  }
  return rows;
}
const markdownTokens = renderCache<string, Token[]>(32, {
  maxWeight: 2 * 1024 * 1024,
  weight: source => source.length * 2,
});
export function parseMarkdown(text: string): Token[] {
  const source = safeText(text.slice(0, 262144));
  return markdownTokens(source, () => {
    try {
      return Lexer.lex(source, {gfm: true});
    } catch {
      return [{type: 'text', raw: source, text: source}];
    }
  });
}
