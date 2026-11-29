import {expect, spyOn, test} from 'bun:test';
import {Lexer} from 'marked';
import {createMarkdownParser, parseMarkdown} from './markdown-logic';

test('1000 deltas retain completed Markdown tokens and lex only the changing suffix', () => {
  const parse = createMarkdownParser();
  const lex = spyOn(Lexer.prototype, 'lex');
  let source = '';
  let first: ReturnType<typeof parse>[number] | undefined;
  try {
    for (let n = 0; n < 1000; n++) {
      source += `paragraph ${String(n).padStart(3, '0')}\n\n`;
      const tokens = parse(source, true);
      if (n === 1) first = tokens[0];
      if (n > 1) expect(tokens[0]).toBe(first);
    }
    const bytes = lex.mock.calls.reduce((sum, [source]) => sum + source.length, 0);
    expect(bytes).toBeLessThan(source.length * 3);
    expect(parse(source, false)).toEqual(parseMarkdown(source));
    console.info(`Markdown stream: ${source.length} chars, 1000 deltas, ${bytes} chars lexed`);
  } finally {
    lex.mockRestore();
  }
});

test('incremental Markdown matches full parsing for references, lists, tables and open fences', () => {
  for (const source of [
    '[later][ref]\n\n- one\n\n  continued\n\n- two\n\n[ref]: https://example.com\n\nend',
    'heading\n---\n\na | b\n--|--\n1 | 2\n\n> quote\n>\n> more\n\nend',
    'before\n\n```ts\nconst a = `nested`;\n```\n\nafter\n\n~~~js\nlet open = 1',
    '```\nnot a [reference]: x\n```\n\n[ref]: /first\n\n[x][ref]\n\n[ref]: /second\n\nlast',
  ]) {
    const parse = createMarkdownParser();
    for (let end = 1; end <= source.length; end++) {
      expect(parse(source.slice(0, end), true)).toEqual(parseMarkdown(source.slice(0, end)));
    }
    expect(parse(source, false)).toEqual(parseMarkdown(source));
    expect(parse('replacement\n\ntext', true)).toEqual(parseMarkdown('replacement\n\ntext'));
  }
});

test('an ordinary growing zero-indent code fence does not relex its full body on every delta', () => {
  const parse = createMarkdownParser();
  const lex = spyOn(Lexer.prototype, 'lex');
  let source = '```ts\n';
  try {
    parse(source, true);
    for (let n = 0; n < 1000; n++) {
      source += 'const x = 123;\n';
      parse(source, true);
    }
    source += '```\n';
    const final = parse(source, false);
    const work = lex.mock.calls.reduce((sum, [text]) => sum + text.length, 0);
    expect(work).toBeLessThan(source.length * 3);
    expect(final).toEqual(parseMarkdown(source));
  } finally {
    lex.mockRestore();
  }
});

test('settled cache reuse can grow into a stream and clear or replace its source', () => {
  const parse = createMarkdownParser();
  expect(parse('', false)).toEqual(parseMarkdown(''));
  let source = '# settled\n\nparagraph';
  expect(parse(source, false)).toEqual(parseMarkdown(source));
  for (const char of '\n\n```ts\nconst x = 1\n```\n\nnext') {
    source += char;
    expect(parse(source, true)).toEqual(parseMarkdown(source));
  }
  expect(parse('', true)).toEqual(parseMarkdown(''));
  expect(parse('replacement', false)).toEqual(parseMarkdown('replacement'));
});
