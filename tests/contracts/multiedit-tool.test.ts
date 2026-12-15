import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {isFileChangeTool, type ToolPort} from '@cosmew/contracts';
import {SessionGrants} from '@cosmew/security';
import {DEFAULT_SANDBOX_CONFIG, ToolDispatcher, type ApprovalDecision, type ApprovalRequest} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
import {toolDisplay} from '../../apps/tui/src/features/transcript/tool-display';
import {ProgressQueue} from '../../packages/core/src/agent/progress-queue';
import {TurnTools} from '../../packages/core/src/agent/turn-tools';
import {applyMultiEdit} from '../../packages/tools/src/handlers/fs/file-edit';
import {PatchError} from '../../packages/tools/src/patch/parser';

test('applyMultiEdit changes three non-adjacent regions and preserves CRLF with fuzzy matching', () => {
  const source = 'alpha\r\nkeep  \r\n    begin();  \r\n    finish();\r\nleave\r\nomega\r\n';
  expect(
    applyMultiEdit(source, [
      {old_string: 'alpha', new_string: 'first'},
      {old_string: '  begin();\n  finish();', new_string: '  start();\n  stop();\n  done();'},
      {old_string: 'omega', new_string: 'last'},
    ]),
  ).toBe('first\r\nkeep  \r\n    start();\r\n    stop();\r\n    done();\r\nleave\r\nlast\r\n');
});

test('a later edit matches text introduced by a prior edit', () => {
  expect(
    applyMultiEdit('A\nkeep\nB\n', [
      {old_string: 'A', new_string: 'B'},
      {old_string: 'B', new_string: 'C', replace_all: true},
    ]),
  ).toBe('C\nkeep\nC\n');
});

test.each([
  ['missing', 'EDIT_NO_MATCH'],
  ['duplicate', 'EDIT_AMBIGUOUS'],
])('a %s match in step two throws an indexed PatchError', (old_string, code) => {
  const apply = () =>
    applyMultiEdit('original\nduplicate\nduplicate\n', [
      {old_string: 'original', new_string: 'changed'},
      {old_string, new_string: 'replacement'},
    ]);
  expect(apply).toThrow(PatchError);
  expect(apply).toThrow(expect.objectContaining({code, message: expect.stringContaining('edit #2 failed:')}));
});

test('edits that undo one another throw EDIT_NO_CHANGE', () => {
  expect(() =>
    applyMultiEdit('A', [
      {old_string: 'A', new_string: 'B'},
      {old_string: 'B', new_string: 'A'},
    ]),
  ).toThrow(expect.objectContaining({code: 'EDIT_NO_CHANGE', message: 'The edits leave the file unchanged.'}));
});

test('multiedit rejects an oversized UTF-8 intermediate result before a later edit can shrink it', () => {
  const large = 'é'.repeat(512 * 1024);
  expect(() =>
    applyMultiEdit('xy', [
      {old_string: 'x', new_string: large},
      {old_string: large, new_string: 'z'},
    ]),
  ).toThrow(expect.objectContaining({code: 'FILE_TOO_LARGE', message: expect.stringContaining('edit #1 failed:')}));
});

test('replace_all reports FILE_TOO_LARGE when the expanded output exceeds the string limit', () => {
  expect(() =>
    applyMultiEdit('x'.repeat(2048), [{old_string: 'x', new_string: 'y'.repeat(1024 * 1024), replace_all: true}]),
  ).toThrow(expect.objectContaining({code: 'FILE_TOO_LARGE', message: expect.stringContaining('edit #1 failed:')}));
});

const temporaryDirectories: string[] = [];
afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, {recursive: true, force: true});
});

function fixture(approve: (request: ApprovalRequest) => ApprovalDecision = () => 'once') {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-multiedit-')));
  temporaryDirectories.push(base);
  const root = join(base, 'workspace');
  mkdirSync(root);
  const requests: ApprovalRequest[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    sandbox: () => ({...DEFAULT_SANDBOX_CONFIG, readOnly: false}),
    redact: text => text,
    approve: async request => {
      requests.push(request);
      return approve(request);
    },
  });
  const call = (name: string, input: unknown) => tools.invoke({id: crypto.randomUUID(), name, input});
  return {base, root, requests, tools, call};
}

const edits = [
  {old_string: 'const a = 1;', new_string: 'const a = 10;'},
  {old_string: 'const b = 2;', new_string: 'const b = 20;'},
];
const input = {path: 'a.ts', edits};
const before = 'const a = 1;\nconst b = 2;\n';
const after = 'const a = 10;\nconst b = 20;\n';
const diff = '--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-const a = 1;\n-const b = 2;\n+const a = 10;\n+const b = 20;\n';

test('multiedit advertises a file-change receipt and needs a current read', async () => {
  const f = fixture();
  const target = join(f.root, input.path);
  writeFileSync(target, before);
  expect(isFileChangeTool('multiedit')).toBe(true);
  expect(f.tools.descriptors().find(d => d.name === 'multiedit')).toMatchObject({capability: 'fs.write'});
  expect(await f.call('multiedit', input)).toMatchObject({status: 'error', code: 'READ_REQUIRED'});

  expect((await f.call('read', {path: input.path})).status).toBe('ok');
  const stale = `${before}// changed outside the dispatcher\n`;
  writeFileSync(target, stale);
  expect(await f.call('multiedit', input)).toMatchObject({status: 'error', code: 'FILE_CHANGED_SINCE_READ'});
  expect(f.requests).toHaveLength(0);
  expect(readFileSync(target, 'utf8')).toBe(stale);
});

test('multiedit prompts once with the full diff, then the written version counts as read', async () => {
  let contentAtApproval: string | undefined;
  const f = fixture(request => {
    if (request.tool === 'multiedit') contentAtApproval = readFileSync(target, 'utf8');
    return 'once';
  });
  const target = join(f.root, input.path);
  writeFileSync(target, before);
  expect((await f.call('read', {path: input.path})).status).toBe('ok');

  const result = await f.call('multiedit', input);
  expect(result.status).toBe('ok');
  expect(f.requests).toEqual([expect.objectContaining({tool: 'multiedit', capability: 'fs.write', diffPreview: diff})]);
  expect(contentAtApproval).toBe(before);
  expect(readFileSync(target, 'utf8')).toBe(after);
  expect(JSON.parse(result.content).changes).toEqual([expect.objectContaining({path: 'a.ts', action: 'update', diff})]);

  expect((await f.call('edit', {path: input.path, old_string: '10', new_string: '100'})).status).toBe('ok');
  expect(readFileSync(target, 'utf8')).toBe('const a = 100;\nconst b = 20;\n');
});

test('an unsuccessful second edit never prompts or changes the file', async () => {
  const f = fixture();
  const target = join(f.root, input.path);
  writeFileSync(target, before);
  expect((await f.call('read', {path: input.path})).status).toBe('ok');
  const result = await f.call('multiedit', {
    path: input.path,
    edits: [edits[0], {old_string: 'missing', new_string: 'replacement'}],
  });
  expect(result).toMatchObject({
    status: 'error',
    code: 'EDIT_NO_MATCH',
    content: expect.stringContaining('edit #2 failed:'),
  });
  expect(f.requests).toHaveLength(0);
  expect(readFileSync(target, 'utf8')).toBe(before);
});

test('multiedit revalidates the approved preimage before writing', async () => {
  const changed = 'changed during approval\n';
  const f = fixture(() => {
    writeFileSync(target, changed);
    return 'once';
  });
  const target = join(f.root, input.path);
  writeFileSync(target, before);
  expect((await f.call('read', {path: input.path})).status).toBe('ok');
  expect((await f.call('multiedit', input)).status).toBe('error');
  expect(f.requests).toHaveLength(1);
  expect(readFileSync(target, 'utf8')).toBe(changed);
});

test('multiedit respects Git protection and a denied outside-workspace write approval', async () => {
  const f = fixture(request => (request.tool === 'read' ? 'once' : 'deny'));
  mkdirSync(join(f.root, '.git'));
  const protectedFile = join(f.root, '.git/config');
  writeFileSync(protectedFile, before);
  expect(await f.call('multiedit', {...input, path: '.git/config'})).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(f.requests).toHaveLength(0);
  expect(readFileSync(protectedFile, 'utf8')).toBe(before);

  const outside = join(f.base, 'outside.ts');
  writeFileSync(outside, before);
  expect((await f.call('read', {path: outside})).status).toBe('ok');
  expect(await f.call('multiedit', {...input, path: outside})).toMatchObject({status: 'denied', code: 'DENIED'});
  expect(f.requests.map(request => [request.tool, request.reason])).toEqual([
    ['read', 'outside-working-directories'],
    ['multiedit', 'outside-writable-roots'],
  ]);
  expect(readFileSync(outside, 'utf8')).toBe(before);
});

test('multiedit rejects missing targets and invalid edit lists before prompting', async () => {
  const f = fixture();
  expect(await f.call('multiedit', input)).toMatchObject({status: 'error', code: 'NOT_FOUND'});
  for (const args of [
    {...input, extra: true},
    {...input, edits: []},
    {...input, edits: Array.from({length: 33}, () => edits[0])},
    {...input, edits: [{old_string: '', new_string: 'text'}]},
    {...input, edits: [{...edits[0], replace_all: 'true'}]},
    {...input, edits: [{...edits[0], extra: true}]},
  ]) {
    expect(await f.call('multiedit', args)).toMatchObject({status: 'error', code: 'INVALID_INPUT'});
  }
  expect(f.requests).toHaveLength(0);
});

test('TurnTools overlaps a disjoint edit while a read of the multiedit path waits', async () => {
  const f = fixture();
  const started: string[] = [];
  const firstWrite = Promise.withResolvers<void>();
  const otherWrite = Promise.withResolvers<void>();
  const port: ToolPort = {
    descriptors: () => f.tools.descriptors(),
    async invoke(call) {
      started.push(call.id);
      if (call.id === 'multi') await firstWrite.promise;
      if (call.id === 'other') await otherWrite.promise;
      return {callId: call.id, name: call.name, status: 'ok', content: call.id};
    },
  };
  const tools = new TurnTools({
    port,
    workspaceRoot: f.root,
    signal: new AbortController().signal,
    budget: {},
    progress: new ProgressQueue(),
    parallelSlots: 3,
    record: () => 0,
    workExhausted: () => undefined,
    onSettled: () => {},
  });
  const multi = tools.dispatch({id: 'multi', name: 'multiedit', input});
  const read = tools.dispatch({id: 'same', name: 'read', input: {path: join(f.root, input.path)}});
  const edit = tools.dispatch({id: 'other', name: 'edit', input: {path: 'b.ts', ...edits[0]}});
  try {
    await Promise.resolve();
    expect(started).toEqual(['multi', 'other']);
    otherWrite.resolve();
    await edit.settled;
    expect(started).toEqual(['multi', 'other']);
    firstWrite.resolve();
    await read.settled;
    expect(started).toEqual(['multi', 'other', 'same']);
  } finally {
    firstWrite.resolve();
    otherWrite.resolve();
    await Promise.all([multi.settled, read.settled, edit.settled]);
  }
});

test('toolDisplay shows multiedit as an update with addition and removal counts', () => {
  const call = {id: 'multi', name: 'multiedit', input};
  expect(
    toolDisplay(call, {
      callId: call.id,
      name: call.name,
      status: 'ok',
      content: JSON.stringify({
        status: 'ok',
        changes: [{path: 'a.ts', action: 'update', diff}],
      }),
    }),
  ).toEqual({title: 'Update(a.ts)', status: 'ok', lines: ['Added 2 lines, removed 2 lines']});
});
