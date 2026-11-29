import {expect, test} from 'bun:test';
import {wrapStyledText} from './wrap-styled-text';

test('wrapping preserves styles after normalizing a decomposed grapheme', () => {
  const output = wrapStyledText(
    [
      {__isChunk: true, text: 'é ', attributes: 1},
      {__isChunk: true, text: 'abcdef', attributes: 2},
    ],
    4,
  );
  expect(
    output
      .filter(chunk => chunk.attributes === 1)
      .map(chunk => chunk.text)
      .join('')
      .replaceAll('\n', ''),
  ).toBe('é ');
  expect(
    output
      .filter(chunk => chunk.attributes === 2)
      .map(chunk => chunk.text)
      .join('')
      .replaceAll('\n', ''),
  ).toBe('abcdef');
});

test('already fitting chunks keep their original Unicode and styles', () => {
  const chunks = [
    {__isChunk: true as const, text: 'é ', attributes: 1},
    {__isChunk: true as const, text: 'tail', attributes: 2},
  ];
  expect(wrapStyledText(chunks, 40)).toEqual(chunks);
});

test('a combining grapheme crossing style boundaries keeps following styles aligned', () => {
  const output = wrapStyledText(
    [
      {__isChunk: true, text: 'e', attributes: 1},
      {__isChunk: true, text: '\u0301 ', attributes: 2},
      {__isChunk: true, text: 'abcdef', attributes: 4},
    ],
    4,
  );
  const textFor = (attributes: number) =>
    output
      .filter(chunk => chunk.attributes === attributes)
      .map(chunk => chunk.text)
      .join('')
      .replaceAll('\n', '');
  expect(textFor(1)).toBe('é');
  expect(textFor(2)).toBe(' ');
  expect(textFor(4)).toBe('abcdef');
});
