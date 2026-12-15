import {expect, spyOn, test} from 'bun:test';
import {
  BUNDLED_HIGHLIGHT_LANGUAGES,
  createCodeHighlighter,
  hasHighlightLanguage,
  highlightedCode,
  type HighlightTheme,
} from './code-highlight';
import {markdownFenceOpen} from './markdown/markdown-logic';
import {ThemeEngine} from '../../theme/engine';

test('open code fences highlight in linear work and closing repaints exact multiline context', () => {
  let work = 0;
  let calls = 0;
  const render = (source: string) => {
    work += source.length;
    calls++;
    return `paint(${source})`;
  };
  const theme = {
    colors: true,
    syntaxHighlighting: true,
    engine: {colorCapability: 'truecolor'},
    tokens: {},
  } as unknown as HighlightTheme;
  const highlight = createCodeHighlighter(render);
  let source = '';
  for (let n = 0; n < 1000; n++) {
    source += 'const x = 123;\n';
    highlight(source, 'ts', theme, true);
  }
  expect(work).toBeLessThan(source.length * 2);
  expect(calls).toBeLessThan(10);
  expect(highlight(source, 'ts', theme, false)).toBe(`paint(${source})`);
  expect(work).toBeLessThan(source.length * 3);
  expect(highlight('replacement', 'ts', theme, false)).toBe('paint(replacement)');
});

test('fence status respects marker length, tilde fences and closing whitespace', () => {
  expect(markdownFenceOpen('````ts\n```\n')).toBe(true);
  expect(markdownFenceOpen('````ts\n```\n````\n')).toBe(false);
  expect(markdownFenceOpen('~~~ts\nconst x = 1\n')).toBe(true);
  expect(markdownFenceOpen('~~~ts\n```\n~~~  \n')).toBe(false);
  expect(markdownFenceOpen('    indented')).toBe(false);
});

test('closing a provisional multiline string uses the real full-source highlighter and live theme', () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const theme = {colors: true, syntaxHighlighting: true, engine, tokens: engine.getActiveTokens()};
  const highlight = createCodeHighlighter();
  const beginning = 'const value = `first line\n' + 'second line\n'.repeat(30);
  highlight(beginning, 'ts', theme, true);
  const source = beginning + '`;\nconst done = true;';
  const completed = highlight(source, 'ts', theme, false);
  expect(completed).toBe(highlightedCode(source, 'ts', theme));
  expect(completed).toContain('\x1b[');
  const plain = {...theme, syntaxHighlighting: false};
  expect(highlight(source, 'ts', plain, false)).toBe(source);
});

test('fence aliases load through the same grammar and preserve escaped source and nested spans', () => {
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const theme = {colors: true, syntaxHighlighting: true, engine, tokens: engine.getActiveTokens()};
  const source = 'const x = <tag prop={"<&amp;"}>Hi</tag>;\n/* "comment" */\n';
  const painted = highlightedCode(source, 'tsx', theme);
  expect(painted).toBe(highlightedCode(source, 'typescript', theme));
  expect(painted).toContain('\x1b[');
  expect(painted.replace(/\x1b\[[0-9;]*m/g, '')).toBe(source);
  expect(highlightedCode(source, '../../package', theme)).toBe(source);
});

test('all bundled languages and v11 aliases load without deprecation warnings', () => {
  const logSpy = spyOn(console, 'log').mockImplementation(() => {});
  const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
  const emitWarningSpy = spyOn(process, 'emitWarning').mockImplementation(() => {});
  const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  const theme = {colors: true, syntaxHighlighting: true, engine, tokens: engine.getActiveTokens()};
  try {
    expect(BUNDLED_HIGHLIGHT_LANGUAGES.length).toBeGreaterThan(60);
    for (const lang of BUNDLED_HIGHLIGHT_LANGUAGES) {
      expect(hasHighlightLanguage(lang), `failed to load bundled language: ${lang}`).toBe(true);
      const sample = "const a = 'it\\'s <&> \"ok\"';";
      const rendered = highlightedCode(sample, lang, theme);
      expect(rendered.replace(/\x1b\[[0-9;]*m/g, '')).toBe(sample);
    }
    for (const alias of ['hbs', 'htmlbars', 'mysql', 'oracle', 'batch', 'graphql']) {
      expect(hasHighlightLanguage(alias), `failed to load language/alias: ${alias}`).toBe(true);
    }
    const messages = [
      ...logSpy.mock.calls.flat().map(String),
      ...warnSpy.mock.calls.flat().map(String),
      ...emitWarningSpy.mock.calls.flat().map(String),
    ];
    expect(messages.filter(m => /deprecat/i.test(m))).toEqual([]);
  } finally {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    emitWarningSpy.mockRestore();
  }
});
