/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createElement} from 'react';
import {Box as InkBox} from '../../../ink/render';
import {renderInk, settle} from '../../../ink/testing';
import {Paste as InkPaste} from '../../../ink/features/paste';
import {renderSolid} from '../../testing/render-solid';
import {Paste, createPasteState, expandPastes, insertPaste, replaceRange} from './index';

const long = 'one\ntwo\nthree\nfour\nfive';
const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

test('folded paste expands exactly, while a literal marker stays literal', () => {
  const state = insertPaste(createPasteState('[Pasted text #1 +4 lines] '), long);
  expect(state.value).toBe('[Pasted text #1 +4 lines] [Pasted text #1 +4 lines]');
  expect(expandPastes(state)).toBe('[Pasted text #1 +4 lines] ' + long);
  const edited = replaceRange(state, 0, 0, 'prefix ');
  expect(expandPastes(edited)).toBe('prefix [Pasted text #1 +4 lines] ' + long);
});

test('edits delete a paste atomically and preserve later paste offsets', () => {
  let state = insertPaste(createPasteState(), long);
  state = replaceRange(state, state.cursor, state.cursor, ' middle ');
  state = insertPaste(state, long.toUpperCase());
  state = replaceRange(state, 1, 3, '');
  expect(expandPastes(state)).toBe(' middle ' + long.toUpperCase());
  expect(state.pastes).toHaveLength(1);
});

test('paste sanitizes terminal commands and normalizes CRLF without executing shortcuts', () => {
  const state = insertPaste(createPasteState(), '\u001b]52;c;evil\u0007hello\r\nworld\u0003');
  expect(expandPastes(state)).toBe('hello\nworld');
});

test('Paste component renders the compact label with no terminal controls', async () => {
  const view = await renderSolid(() => <Paste id={2} content={long} width={36} />, {width: 36});
  try {
    expect(view.frame()).toContain('[Pasted text #2 +4 lines]');
    expect(view.frame()).not.toContain('\u001b');
  } finally {
    await view.unmount();
  }
});

for (const width of [40, 80, 120]) {
  test(`Paste matches Ink plain-text frame at ${width} columns`, async () => {
    const ink = renderInk(createElement(InkBox, {width}, createElement(InkPaste, {id: 2, content: long, width})));
    const solid = await renderSolid(() => <Paste id={2} content={long} width={width} />, {width});
    try {
      await settle();
      expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
    } finally {
      ink.unmount();
      await solid.unmount();
    }
  });
}
