import {expect, spyOn, test} from 'bun:test';
import * as sdk from '@cosmew/sdk';
import {itemPresentation} from './presentation';
import {parseMemoryCitations} from '@cosmew/sdk';
import {createMemoryCitationParser, createMemoryCitationPresentation} from './state/memory-citation-stream';

const citation = '<oai-mem-citation>\n<citation_entries>\nproject-map.md\n</citation_entries>\n</oai-mem-citation>';

test('1000 plain deltas perform no SDK citation parses; a completed block is parsed once', () => {
  let calls = 0;
  const parse = createMemoryCitationParser((text, streaming) => {
    calls++;
    return parseMemoryCitations(text, streaming);
  });
  let source = '';
  for (let n = 0; n < 1000; n++) {
    source += 'paragraph text\n';
    expect(parse(source, true).content).toBe(source.trimEnd());
  }
  expect(calls).toBe(0);
  for (const char of citation) parse((source += char), true);
  expect(parse(source, true).files).toEqual(['project-map.md']);
  expect(calls).toBe(1);
  expect(parse(source + '\nafter', false)).toEqual(parseMemoryCitations(source + '\nafter'));
  expect(calls).toBe(1);
});

test('incremental citations match SDK at each character, including fences and split tags', () => {
  for (const source of [
    `answer\n${citation}\nafter`,
    `~~~xml\n${citation}\n~~~\n${citation}`,
    `\n\n${citation}\n\n${citation}\nlast  `,
    'answer\n<oai-mem-ci',
    'answer\r\n<oai-mem-ci\r\nlater',
    'answer\n<\n<oai-\nmore',
    `answer\r\n${citation.replaceAll('\n', '\r\n')}\r\nafter`,
    `inline ${citation} stays inline`,
    'a'.repeat(16000) + '\n<oai-mem-ci',
    `answer\n${citation.slice(0, -10)}`,
  ]) {
    const parse = createMemoryCitationParser();
    for (let at = 0; at <= source.length; at++)
      expect(parse(source.slice(0, at), true)).toEqual(parseMemoryCitations(source.slice(0, at), true));
    expect(parse(source, false)).toEqual(parseMemoryCitations(source));
    expect(parse('replaced', false)).toEqual({content: 'replaced', files: []});
  }
});

test('citation presentation preserves text attribution across tools and split citation blocks', () => {
  const project = createMemoryCitationPresentation();
  for (const parts of [
    ['before\n' + citation + '\n', 'after'],
    ['before\n' + citation.slice(0, 30), citation.slice(30) + '\nafter'],
    ['replacement'],
  ]) {
    const result = project(parts, false);
    let prefix = '';
    for (let at = 0; at < parts.length; at++) {
      prefix += parts[at];
      expect(result.prefixes[at]).toEqual(parseMemoryCitations(prefix, true));
    }
    expect(result.files).toEqual(parseMemoryCitations(prefix).files);
  }
});

test('transcript presentation does not reparse ordinary live deltas or completed citation prefixes', () => {
  const parse = spyOn(sdk, 'parseMemoryCitations');
  let content = '';
  try {
    for (let n = 0; n < 1000; n++) {
      content += 'paragraph text\n';
      itemPresentation({id: 'citation-hot-path-regression', role: 'assistant', content, streaming: true});
    }
    expect(parse).toHaveBeenCalledTimes(0);
    content += citation;
    expect(
      itemPresentation({id: 'citation-hot-path-regression', role: 'assistant', content, streaming: true}).files,
    ).toEqual(['project-map.md']);
    expect(parse).toHaveBeenCalledTimes(1);
    itemPresentation({id: 'citation-hot-path-regression', role: 'assistant', content, streaming: false});
    expect(parse).toHaveBeenCalledTimes(1);
  } finally {
    parse.mockRestore();
  }
});
