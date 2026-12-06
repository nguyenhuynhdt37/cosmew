import {expect, test} from 'bun:test';
import {createPasteState, expandPastes, insertPaste} from '../paste/logic';
import {
  edit,
  insertText,
  isBashDraft,
  lineEdge,
  moveCursor,
  moveTo,
  verticalMove,
  visualRows,
  wordLeft,
  wordRight,
} from './logic';

test('grapheme edits never split combining accents or emoji families and selections replace cleanly', () => {
  let state = createPasteState('A👩‍👩‍👧‍👦éB');
  state = moveCursor(state, -1);
  state = edit(state, 'backspace');
  expect(state.value).toBe('A👩‍👩‍👧‍👦B');
  state = moveCursor(state, -1, true);
  state = insertText(state, 'x');
  expect(state.value).toBe('AxB');
  expect(state.selectionAnchor).toBeUndefined();
});
test('line and word shortcuts preserve suffixes and newline boundaries', () => {
  let state = {...createPasteState('first\nhello world\nlast'), cursor: 11};
  expect(edit(state, 'start').cursor).toBe(6);
  expect(edit(state, 'end').cursor).toBe(17);
  expect(edit(state, 'killEnd').value).toBe('first\nhello\nlast');
  expect(edit(state, 'killStart').value).toBe('first\n world\nlast');
  expect(edit(state, 'killWord').value).toBe('first\n world\nlast');
  state = {...state, cursor: 17};
  expect(edit(state, 'killEnd').value).toBe('first\nhello worldlast');
});
test('cursor skips folded paste and deletion removes its content instead of leaking marker fragments', () => {
  const state = insertPaste(createPasteState(), 'a\nb\nc\nd\ne');
  expect(moveCursor(state, -1).cursor).toBe(0);
  expect(expandPastes(edit(state, 'backspace'))).toBe('');
});
test('wrapping measures CJK cells and resizes while vertical navigation follows visible columns', () => {
  expect(visualRows('你好ab', 4).map(row => row.text)).toEqual(['你好', 'ab']);
  expect(visualRows('你好ab', 8).map(row => row.text)).toEqual(['你好ab']);
  const state = {...createPasteState('你好ab\nxyz'), cursor: 2};
  expect(verticalMove(state, 1, 8)?.cursor).toBe(8);
  expect(verticalMove({...state, cursor: 0}, -1, 8)).toBeNull();
});

test('wordLeft and wordRight step across astral Unicode letters without splitting surrogate pairs', () => {
  const text = 'foo 𐐷bar baz';
  expect(wordRight(text, 0)).toBe(3);
  expect(wordRight(text, 3)).toBe(9);
  expect(wordLeft(text, 9)).toBe(4);
  expect(wordLeft(text, 4)).toBe(0);
});

test('bash mode (!) locks cursor floor at 1 across movements and edits while Backspace at 1 exits bash mode', () => {
  const bash = createPasteState('!ls -la');
  expect(isBashDraft(bash)).toBe(true);
  expect(edit(bash, 'start').cursor).toBe(1);
  expect(moveTo(bash, 0).cursor).toBe(1);
  expect(lineEdge(bash, 'start')).toBe(1);
  expect(moveCursor({...bash, cursor: 1}, -1).cursor).toBe(1);
  expect(moveCursor({...bash, cursor: 3}, -1, true).cursor).toBe(2);

  const mid = {...bash, cursor: 3};
  expect(edit(mid, 'killStart')).toMatchObject({value: '! -la', cursor: 1});
  expect(edit(mid, 'deleteWordBack')).toMatchObject({value: '! -la', cursor: 1});
  expect(edit(mid, 'killWord')).toMatchObject({value: '! -la', cursor: 1});

  // Backspace right after '!' exits bash mode naturally.
  expect(edit({...bash, cursor: 1}, 'backspace')).toMatchObject({value: 'ls -la', cursor: 0});

  // Collapsed paste whose expanded content starts with ! is not a bash draft.
  const pasted = insertPaste(createPasteState(), '!echo hi\na\nb\nc\nd\ne');
  expect(isBashDraft(pasted)).toBe(false);
  expect(edit(pasted, 'start').cursor).toBe(0);
  expect(expandPastes(edit(pasted, 'backspace'))).toBe('');
});
