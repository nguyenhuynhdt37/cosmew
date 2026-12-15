import {expect, test} from 'bun:test';
import {replaceText} from '../../packages/tools/src/handlers/fs/file-edit';

function edit(before: string, old_string: string, new_string: string, replace_all = false): string {
  return replaceText(before, {old_string, new_string, replace_all});
}

test('exact match wins over a fuzzy match, including in replace_all mode', () => {
  const before = 'const answer = 1;  \nconst answer = 1;\n';
  expect(edit(before, 'const answer = 1;\n', 'const answer = 2;\n', true)).toBe(
    'const answer = 1;  \nconst answer = 2;\n',
  );
});

test('trailing whitespace matches across lines with their original indentation', () => {
  const before = 'keep before  \n  first(); \t\n  second();\nkeep after \n';
  expect(edit(before, '  first();\n  second();  \n', '  changed();\n  second();\n')).toBe(
    'keep before  \n  changed();\n  second();\nkeep after \n',
  );
});

test('a trailing whitespace match wins over an occurrence at a different indentation', () => {
  const before = '  first();  \n  second();\n    first();\n    second();\n';
  expect(edit(before, '  first();\n  second();', '  next();')).toBe('  next();\n    first();\n    second();\n');
});

test('indentation fallback re-indents nested and added lines from two spaces to four', () => {
  const before = 'before\n    if (ready) {\n      start();\n    }\nafter\n';
  expect(edit(before, '  if (ready) {\n    start();\n  }', '  if (ready) {\n    start();\n\n    log();\n  }')).toBe(
    'before\n    if (ready) {\n      start();\n\n      log();\n    }\nafter\n',
  );
});

test('line trimming matches uneven indentation and aligns the replacement to the first matched line', () => {
  const before = 'before\n    begin();  \n       finish();\nafter\n';
  expect(edit(before, '  begin();\n finish();', '  begin();\n    stop();\n release();')).toBe(
    'before\n    begin();\n      stop();\n   release();\nafter\n',
  );
});

const originalBlock =
  '    function get() {\n      // Count items\n      const total = count();\n      return total;\n    }';
const misspelledBlock = '  function get() {\n    // Count itmes\n    const total = count();\n    return total;\n  }';
const replacementBlock = '  function get() {\n    return count();\n  }';
const editedBlock = '    function get() {\n      return count();\n    }';

test('block anchors recover a small typo between matching first and last lines', () => {
  expect(edit(`before\n${originalBlock}\nafter\n`, misspelledBlock, replacementBlock)).toBe(
    `before\n${editedBlock}\nafter\n`,
  );
});

test('block anchors reject close scores and select a clearly better candidate', () => {
  const closeBlock = originalBlock.replace('Count items', 'Count itemz');
  expect(() => edit(`${originalBlock}\n${closeBlock}`, misspelledBlock, replacementBlock)).toThrow(
    expect.objectContaining({code: 'EDIT_AMBIGUOUS'}),
  );
  const unrelatedBlock = '    function get() {\n      x\n      y\n      z\n    }';
  expect(edit(`${originalBlock}\n${unrelatedBlock}`, misspelledBlock, replacementBlock)).toBe(
    `${editedBlock}\n${unrelatedBlock}`,
  );
  expect(() => edit(unrelatedBlock, misspelledBlock, replacementBlock)).toThrow(
    expect.objectContaining({code: 'EDIT_NO_MATCH'}),
  );
});

test('whitespace normalization matches horizontal spacing within lines', () => {
  expect(edit('keep\n\tconst answer   =\t42;\n', '\tconst answer = 42;', '\tconst answer = 43;')).toBe(
    'keep\n\tconst answer = 43;\n',
  );
});

test('boundary trim removes stray input padding while keeping the source boundaries', () => {
  expect(edit('before\n  const n = 1;  \nafter\n', '\n\n  const n = 1;\n\n', '\n\n  const n = 2;\n\n')).toBe(
    'before\n  const n = 2;  \nafter\n',
  );
  expect(edit('call(before, target, after)', ' target ', ' result ')).toBe('call(before, result, after)');
});

test('indentation and block-anchor edits preserve CRLF', () => {
  const before = 'before\r\n    begin();\r\n    finish();\r\nafter\r\n';
  expect(edit(before, '  begin();\n  finish();', '  begin();\n  stop();\n  done();')).toBe(
    'before\r\n    begin();\r\n    stop();\r\n    done();\r\nafter\r\n',
  );
  expect(edit(`before\n${originalBlock}\nafter\n`.replaceAll('\n', '\r\n'), misspelledBlock, replacementBlock)).toBe(
    `before\n${editedBlock}\nafter\n`.replaceAll('\n', '\r\n'),
  );
});

test('ambiguity stops the cascade at exact and fuzzy matches', () => {
  expect(() => edit('value();\nvalue();\nvalue();  \n', 'value();', 'changed();')).toThrow(
    expect.objectContaining({code: 'EDIT_AMBIGUOUS', message: expect.stringContaining('matches 3 places')}),
  );
  expect(() => edit('value();  \nvalue(); \t\n', 'value();\t', 'changed();')).toThrow(
    expect.objectContaining({code: 'EDIT_AMBIGUOUS'}),
  );
});

test('replace_all accepts trailing and line trimming and uniform indentation shifts', () => {
  expect(edit('first();  \nfirst(); \t\n', 'first();\n', 'next();\n', true)).toBe('next();\nnext();\n');
  expect(
    edit('    first();\n    second();\n    first();\n    second();', '  first();\n  second();', '  next();', true),
  ).toBe('    next();\n    next();');
  expect(edit('  first();\n   second();\n  first();\n   second();', 'first();\nsecond();', 'next();', true)).toBe(
    '  next();\n  next();',
  );
});

test('replace_all refuses nonuniform indentation, overlapping windows, and weaker fallbacks', () => {
  expect(() => edit('  first();\n    first();\n', '     first();\n', '     next();\n', true)).toThrow(
    expect.objectContaining({code: 'EDIT_AMBIGUOUS'}),
  );
  expect(() => edit('item();  \nitem();  \nitem();  \n', 'item();\nitem();', 'next();', true)).toThrow(
    expect.objectContaining({code: 'EDIT_AMBIGUOUS'}),
  );
  expect(() => edit(originalBlock, misspelledBlock, replacementBlock, true)).toThrow(
    expect.objectContaining({code: 'EDIT_NO_MATCH'}),
  );
  expect(() => edit('const answer  = 42;', 'const answer = 42;', 'const answer = 43;', true)).toThrow(
    expect.objectContaining({code: 'EDIT_NO_MATCH'}),
  );
});

test('single characters and whitespace-only edits require exact matching', () => {
  expect(edit('a.b.a', '.', '$', true)).toBe('a$b$a');
  expect(() => edit(' x\n', ' x ', ' y ')).toThrow(expect.objectContaining({code: 'EDIT_NO_MATCH'}));
  expect(() => edit('  begin();\n  finish();', 'begin();\nfinish();', '  begin();\n  finish();')).toThrow(
    expect.objectContaining({code: 'EDIT_NO_MATCH'}),
  );
  expect(edit('x\r\ny\r\nz', 'x\r\ny', 'x\ny')).toBe('x\ny\r\nz');
  expect(() => edit('x\ny', 'x\r\ny', 'x\ny')).toThrow(expect.objectContaining({code: 'EDIT_NO_MATCH'}));
});

test('unrelated input and a no-op after fuzzy matching retain their edit error codes', () => {
  expect(() => edit('abc', 'x', 'y')).toThrow(expect.objectContaining({code: 'EDIT_NO_MATCH'}));
  expect(() => edit(originalBlock, originalBlock.replace('Count items', 'Count itmes'), originalBlock)).toThrow(
    expect.objectContaining({code: 'EDIT_NO_CHANGE'}),
  );
});
