import {DEFAULT_THEME, highlight, supportsLanguage, type Theme} from 'cli-highlight';
import {fgHex, type ThemeEngine} from '../../theme/theme';
import type {ThemeTokens} from '@cosmew/contracts';
import {renderCache} from './render-cache';
const highlights = renderCache<string, string>(128, {
  maxWeight: 2 * 1024 * 1024,
  weight: (key, rendered) => (key.length + rendered.length) * 2,
});

export interface HighlightTheme {
  colors: boolean;
  syntaxHighlighting: boolean;
  engine: ThemeEngine;
  tokens: ThemeTokens;
}
export function highlightedCode(source: string, lang: string, theme: HighlightTheme): string {
  if (!theme.colors || !theme.syntaxHighlighting || !lang || !supportsLanguage(lang)) return source;
  const key = JSON.stringify([
    lang,
    theme.engine.colorCapability,
    theme.tokens.syntaxKeyword,
    theme.tokens.syntaxString,
    theme.tokens.syntaxComment,
    theme.tokens.syntaxFunction,
    theme.tokens.info,
    source,
  ]);
  return highlights(key, () => {
    const style: Theme = Object.fromEntries(Object.keys(DEFAULT_THEME).map(key => [key, (text: string) => text]));
    const reset = '\x1b[39m';
    const paint = (color: string) => {
      const start = fgHex(color, theme.engine.colorCapability);
      // Resume the enclosing token after nested spans and after CodeBlock splits its rows.
      return (text: string) =>
        `${start}${text.replaceAll(reset, reset + start).replaceAll('\n', `${reset}\n${start}`)}${reset}`;
    };
    style.keyword = paint(theme.tokens.syntaxKeyword);
    style.literal = paint(theme.tokens.syntaxKeyword);
    style.variable = paint(theme.tokens.syntaxKeyword);
    style.string = paint(theme.tokens.syntaxString);
    style.comment = paint(theme.tokens.syntaxComment);
    style.built_in = paint(theme.tokens.syntaxFunction);
    style.attr = paint(theme.tokens.syntaxFunction);
    style.attribute = paint(theme.tokens.syntaxFunction);
    style.section = paint(theme.tokens.syntaxFunction);
    style.title = paint(theme.tokens.syntaxFunction);
    style.number = paint(theme.tokens.info);
    try {
      return highlight(source, {language: lang, ignoreIllegals: true, theme: style});
    } catch {
      return source;
    }
  });
}

/**
 * An open fence is provisional: highlight at geometric checkpoints and append
 * the new suffix as plain text between them. This bounds total highlighting
 * work by the final source length, including long multiline strings/comments.
 * Closing the fence always highlights the exact full source.
 */
export function createCodeHighlighter(render = highlightedCode) {
  let prefix = '';
  let painted = '';
  let appearance = '';
  return (source: string, lang: string, theme: HighlightTheme, provisional = false): string => {
    const key = [
      lang,
      theme.colors,
      theme.syntaxHighlighting,
      theme.engine.colorCapability,
      theme.tokens.syntaxKeyword,
      theme.tokens.syntaxString,
      theme.tokens.syntaxComment,
      theme.tokens.syntaxFunction,
      theme.tokens.info,
    ].join('|');
    if (key !== appearance || !source.startsWith(prefix)) {
      prefix = '';
      painted = '';
      appearance = key;
    }
    if (provisional && source.length < Math.max(128, prefix.length * 2)) return painted + source.slice(prefix.length);
    if (source !== prefix || !provisional) {
      prefix = source;
      painted = render(source, lang, theme);
    }
    return painted;
  };
}
