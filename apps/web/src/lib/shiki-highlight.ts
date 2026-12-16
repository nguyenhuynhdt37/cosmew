import {createHighlighterCoreSync, type HighlighterCore} from 'shiki/core';
import {createJavaScriptRegexEngine} from 'shiki/engine/javascript';
import langBash from 'shiki/langs/bash.mjs';
import langJson from 'shiki/langs/json.mjs';
import langTypescript from 'shiki/langs/typescript.mjs';
import themeDark from 'shiki/themes/github-dark.mjs';
import themeLight from 'shiki/themes/github-light.mjs';

export type ShikiLang = 'typescript' | 'bash' | 'json';
export type ShikiMode = 'dark' | 'light';

export interface ShikiTokenSpan {
  readonly content: string;
  readonly color?: string;
  readonly italic?: boolean;
  readonly bold?: boolean;
}

let cachedHighlighter: HighlighterCore | null = null;
const tokenCache = new Map<string, readonly (readonly ShikiTokenSpan[])[]>();

function getHighlighter(): HighlighterCore {
  if (!cachedHighlighter) {
    cachedHighlighter = createHighlighterCoreSync({
      themes: [themeDark, themeLight],
      langs: [langTypescript, langBash, langJson],
      engine: createJavaScriptRegexEngine(),
    });
  }
  return cachedHighlighter;
}

/**
 * Tách mã nguồn thành từng dòng token Shiki đồng bộ (không WASM, không dùng innerHTML).
 * Kết quả được cache theo khóa (mode, lang, code) để render mượt khi chuyển kịch bản/theme.
 */
export function tokenizeCodeLines(
  code: string,
  lang: ShikiLang,
  mode: ShikiMode,
): readonly (readonly ShikiTokenSpan[])[] {
  const key = `${mode}:${lang}:${code}`;
  const hit = tokenCache.get(key);
  if (hit) return hit;

  try {
    const result = getHighlighter().codeToTokens(code, {
      lang,
      theme: mode === 'dark' ? 'github-dark' : 'github-light',
    });
    const lines: readonly (readonly ShikiTokenSpan[])[] = result.tokens.map(line =>
      line.map(token => ({
        content: token.content,
        color: token.color,
        italic: Boolean(token.fontStyle && token.fontStyle & 1),
        bold: Boolean(token.fontStyle && token.fontStyle & 2),
      })),
    );
    if (tokenCache.size > 240) tokenCache.clear();
    tokenCache.set(key, lines);
    return lines;
  } catch {
    return code.split('\n').map(line => [{content: line}]);
  }
}

/** Tách một dòng đơn lẻ thành danh sách token Shiki (tiện cho unified diff từng dòng). */
export function tokenizeSingleLine(line: string, lang: ShikiLang, mode: ShikiMode): readonly ShikiTokenSpan[] {
  return tokenizeCodeLines(line, lang, mode)[0] ?? [{content: line}];
}
