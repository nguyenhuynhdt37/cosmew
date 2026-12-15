import type {ThemeTokenKey} from '@cosmew/contracts';
import {Lexer, type Token, type Tokens} from 'marked';
import {safeText, stringCells, type WrapRun} from '../../primitives/text-layout';
import {renderCache} from '../../primitives/render-cache';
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
 * Each supported block is known to consume one terminal row. Fall back to the regular layout for blocks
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

/**
 * Retain every top-level block except the last non-space block: that block may
 * still become a setext heading/table, a loose list or an open fence. Marked
 * remains responsible for block boundaries and all Markdown grammar.
 */
export function createMarkdownParser() {
  let previous = '';
  let offset = 0;
  let committed: Token[] = [];
  let links: typeof Lexer.prototype.tokens.links = Object.create(null);
  let renderedLinks = '';
  let openFence: {token: Tokens.Code; body: number} | undefined;
  let result: Token[] = Object.assign([], {links: Object.create(null)});
  const definitions = (tokens: Token[]) => {
    for (const token of tokens) {
      if (token.type === 'def' && !links[token.tag]) links[token.tag] = {href: token.href, title: token.title};
      if ('tokens' in token && token.tokens) definitions(token.tokens);
      if (token.type === 'list') for (const item of token.items) definitions(item.tokens);
    }
  };
  return (text: string, streaming = false): Token[] => {
    const source = safeText(text.slice(0, 262144));
    if (source === previous) return result;
    if (!source.startsWith(previous)) {
      committed = [];
      offset = 0;
      links = Object.create(null);
      renderedLinks = '';
      openFence = undefined;
    }
    // Completed items reuse the shared bounded cache when remounted by the
    // viewport; an active stream owns its incremental state until disposal.
    if (!streaming && !previous) {
      previous = source;
      result = parseMarkdown(source);
      return result;
    }
    const appended = source.slice(previous.length);
    previous = source;
    // Within a zero-indent open fence, ordinary appended characters cannot
    // change Markdown structure. Marker characters re-enter Marked so closing
    // fences, longer markers and subsequent blocks keep the exact grammar.
    if (openFence && !/[`~]/.test(appended)) {
      const raw = source.slice(offset);
      const token = {...openFence.token, raw, text: raw.slice(openFence.body).replace(/\n$/, '')};
      openFence = {...openFence, token};
      result = Object.assign([...committed, token], {links: (result as typeof Lexer.prototype.tokens).links});
      return result;
    }
    openFence = undefined;
    try {
      const lexer = new Lexer({gfm: true});
      Object.assign(lexer.tokens.links, links);
      const tail = lexer.lex(source.slice(offset));
      const signature = JSON.stringify(lexer.tokens.links);
      if (signature !== renderedLinks) {
        // A definition can arrive after its use. Only reference-sensitive
        // completed blocks need their inlines refreshed; ordinary prose/code
        // keeps its token identity and never enters the lexer again.
        committed = committed.map(token => {
          if (!token.raw.includes('[') || token.type === 'code' || token.type === 'def') return token;
          const refresh = new Lexer({gfm: true});
          Object.assign(refresh.tokens.links, lexer.tokens.links);
          return refresh.lex(token.raw)[0] ?? token;
        });
        renderedLinks = signature;
      }
      let keep = tail.findLastIndex(token => token.type !== 'space');
      if (keep < 0) keep = 0;
      const finished = tail.slice(0, keep);
      committed.push(...finished);
      definitions(finished);
      offset += finished.reduce((length, token) => length + token.raw.length, 0);
      const active = tail.slice(keep);
      if (active.length === 1 && active[0]!.type === 'code') {
        const token = active[0]! as Tokens.Code;
        const opening = /^(`{3,}|~{3,})[^\n]*\n/.exec(token.raw);
        if (opening && markdownFenceOpen(token.raw)) openFence = {token, body: opening[0].length};
      }
      // Preserve the links property returned by Marked for callers/tests.
      result = Object.assign([...committed, ...tail.slice(keep)], {links: lexer.tokens.links});
      return result;
    } catch {
      offset = 0;
      committed = [];
      links = Object.create(null);
      renderedLinks = '';
      openFence = undefined;
      result = parseMarkdown(source);
      return result;
    }
  };
}

/** Marked includes the closing marker in raw, but omits it from code.text. */
export function markdownFenceOpen(raw: string): boolean {
  const lines = raw.trimEnd().split('\n');
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? '');
  if (!open) return false;
  const marker = open[1]!;
  return !lines.slice(1).some(line => {
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
    return close && close[0] === marker[0] && close.length >= marker.length;
  });
}
