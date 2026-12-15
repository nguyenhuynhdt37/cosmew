import {afterEach, expect, test} from 'bun:test';
import {linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {FileLessons} from '@cosmew/persistence';
import {SecureFiles, WorkspaceRoot} from '@cosmew/workspace';
import {MemoryDirectory} from '../../packages/persistence/src/memory/directory';
import * as persistence from '../../packages/persistence/src/memory/windows-file-native';
import * as workspace from '../../packages/workspace/src/fs/windows-file-native';

for (const [name, api] of Object.entries({workspace, persistence})) {
  test(`${name}: Windows component and system drive path validation`, () => {
    for (const unsafe of [
      '',
      '.',
      '..',
      'CON',
      'con.txt',
      'PRN.log',
      'AUX',
      'nul.json',
      'COM1',
      'com9.a.b',
      'LPT1',
      'lpt9.txt',
      'COM¹.txt',
      'LPT²',
      'CONIN$',
      'CONOUT$.txt',
      'NUL .txt',
      'x.',
      'x ',
      'x:ads',
      'x/y',
      'x\\y',
      'x<y',
      'x>y',
      'x"y',
      'x|y',
      'x?y',
      'x*y',
      'x\0y',
      'x\x1fy',
      'x\x7fy',
    ])
      expect(api.validWindowsName(unsafe), unsafe).toBe(false);
    for (const safe of ['file.txt', '.lock', 'com10.txt', 'lpt0.txt', 'a b', 'résumé', '😀'])
      expect(api.validWindowsName(safe), safe).toBe(true);
    expect(api.splitWindowsDrivePath('D:\\Windows\\')).toEqual({drive: 'D:', parts: ['Windows']});
    expect(api.splitWindowsDrivePath('d:/some folder/Windows')).toEqual({
      drive: 'D:',
      parts: ['some folder', 'Windows'],
    });
    for (const unsafe of [
      'Windows',
      'D:Windows',
      '/Windows',
      '\\Windows',
      '\\\\host\\share',
      '\\\\?\\D:\\Windows',
      'D:\\x\\..\\Windows',
      'D:\\Windows:ads',
    ])
      expect(api.splitWindowsDrivePath(unsafe), unsafe).toBeUndefined();
  });

  test(`${name}: NTSTATUS distinguishes absence, collisions, unsafe objects and other failures`, () => {
    expect(api.classifyNtStatus(0)).toBe('ok');
    expect(api.classifyNtStatus(0xc000000f | 0)).toBe('missing');
    expect(api.classifyNtStatus(0xc0000034 | 0)).toBe('missing');
    expect(api.classifyNtStatus(0xc0000035 | 0)).toBe('exists');
    expect(api.classifyNtStatus(0xc000050b | 0)).toBe('unsafe');
    expect(api.classifyNtStatus(0xc0000103 | 0)).toBe('unsafe');
    expect(api.classifyNtStatus(0xc00000ba | 0)).toBe('directory');
    expect(api.classifyNtStatus(0xc0000043 | 0)).toBe('failed');
    expect(api.classifyNtStatus(0xc0000022 | 0)).toBe('failed');
    expect(api.classifyNtStatus(0x00000103)).toBe('failed');
  });

  test(`${name}: NT rename fallback is limited to unsupported info class statuses`, () => {
    for (const status of [0xc0000003, 0xc000000d, 0xc00000bb])
      expect(api.unsupportedNtRenameInfoClass(status | 0)).toBe(true);
    for (const status of [0, 87, 0xc0000022, 0xc0000035, 0xc000050b])
      expect(api.unsupportedNtRenameInfoClass(status | 0)).toBe(false);
  });

  for (const arch of ['x64', 'arm64'] as const)
    test(`${name}: Windows ${arch} native struct layouts`, () => {
      const parent = 0x12345678n;
      const pointer = 0x123456789ab0n;
      const unicode = api.unicodeString(arch, 6, pointer);
      expect(unicode.toString('hex')).toBe('0600080000000000b09a785634120000');
      const attributes = api.objectAttributes(arch, parent, pointer);
      expect(attributes.toString('hex')).toBe(
        '30000000000000007856341200000000b09a785634120000001000000000000000000000000000000000000000000000',
      );
      expect(api.objectAttributes(arch, 0n, pointer).readUInt32LE(24)).toBe(0);
      expect(api.fileRenameInfo(arch, parent, 'x', 1).toString('hex')).toBe(
        '010000000000000078563412000000000200000078000000',
      );
      const rename = api.fileRenameInfo(arch, parent, 'A😀', 3);
      expect(rename.toString('hex')).toBe('030000000000000078563412000000000600000041003dd800de0000');
    });
}

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-win-files-'));
  roots.push(root);
  const project = join(root, 'workspace');
  mkdirSync(project);
  return {root, project, files: new SecureFiles(new WorkspaceRoot(project))};
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});

const windowsTest = test.skipIf(process.platform !== 'win32');

windowsTest('Windows writes, atomically replaces, lists, reads bytes and deletes workspace files', () => {
  const {project, files} = fixture();
  expect(SecureFiles.available()).toBe(true);
  const path = 'nested/text.txt';
  const absent = files.snapshot(path);
  files.apply(absent, 'first\n');
  expect(files.createdDirectories).toEqual(['nested']);
  const original = files.snapshot(path);
  expect(original.content).toBe('first\n');
  expect(original.dev).toMatch(/^[a-f0-9]{16}$/);
  expect(original.ino).toMatch(/^[a-f0-9]{32}$/);
  expect(files.executionDirectory('.').names).toEqual(['nested']);
  expect(files.executionDirectory('nested').names).toEqual(['text.txt']);
  expect(files.executionBytes(path, 20).bytes.toString()).toBe('first\n');
  files.apply(original, 'second\n');
  expect(readFileSync(join(project, path), 'utf8')).toBe('second\n');
  expect(() => files.apply(original, null)).toThrow(expect.objectContaining({code: 'STALE_CONTENT'}));
  files.apply(files.snapshot(path), null);
  expect(files.snapshot(path).content).toBeNull();
  expect(files.executionDirectory('nested').names).toEqual([]);
});

windowsTest('Windows refuses junctions, directory symlinks, hardlinks and special names', () => {
  const {root, project, files} = fixture();
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'file.txt'), 'outside');
  symlinkSync(outside, join(project, 'junction'), 'junction');
  symlinkSync(outside, join(project, 'symlink'), 'dir');
  linkSync(join(outside, 'file.txt'), join(project, 'hardlink.txt'));
  for (const path of ['junction/file.txt', 'symlink/file.txt', 'hardlink.txt', 'NUL.txt', 'file.txt:stream'])
    expect(() => files.snapshot(path)).toThrow(expect.objectContaining({code: 'UNSAFE_PATH'}));
  expect(readFileSync(join(outside, 'file.txt'), 'utf8')).toBe('outside');
  expect(() => MemoryDirectory.openPrivate(join(project, 'junction'))).toThrow(
    expect.objectContaining({code: 'STORAGE'}),
  );
});

windowsTest('Windows refuses a stale snapshot after an ancestor is replaced', () => {
  const {project, files} = fixture();
  const parent = join(project, 'nested');
  mkdirSync(parent);
  const absent = files.snapshot('nested/new.txt');
  renameSync(parent, join(project, 'previous'));
  mkdirSync(parent);
  expect(() => files.apply(absent, 'wrong destination')).toThrow(expect.objectContaining({code: 'STALE_CONTENT'}));
  expect(files.executionDirectory('nested').names).toEqual([]);
});

windowsTest('Windows memory directory persists atomic edits and serializes kernel and in-process locks', () => {
  const {root} = fixture();
  const state = join(root, 'state');
  expect(MemoryDirectory.open(state, 'id', false)).toBeUndefined();
  const first = MemoryDirectory.open(state, 'id', true)!;
  const second = MemoryDirectory.open(state, 'id', false)!;
  try {
    expect(() => renameSync(join(state, 'projects'), join(state, 'moved'))).toThrow();
    expect(first.lock()).toBe(true);
    expect(second.lock('.lock', 0)).toBe(false);
    expect(() => second.lock()).toThrow(expect.objectContaining({code: 'STORAGE'}));
    const child = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        `import {MemoryDirectory} from ${JSON.stringify(pathToFileURL(join(import.meta.dir, '../../packages/persistence/src/memory/directory.ts')).href)};
       const directory = MemoryDirectory.open(${JSON.stringify(state)}, 'id', false);
       try {
         if (directory.lock('.lock', 0) !== false) process.exitCode = 2;
         const start = performance.now();
         try {
           directory.lock('.lock', 30);
           process.exitCode = 3;
         } catch (error) {
           if (error.code !== 'STORAGE' || performance.now() - start < 25) throw error;
         }
       } finally { directory.close(); }`,
      ],
      {timeout: 5000},
    );
    expect({status: child.exitCode, stderr: child.stderr.toString()}).toEqual({status: 0, stderr: ''});
    first.atomic('note.md', 'first');
    first.atomic('note.md', 'second');
    expect(second.size('note.md')).toBe(6);
    expect(second.read('note.md', 32)).toBe('second');
    expect(Date.parse(second.modified('note.md'))).toBeGreaterThan(0);
    expect(second.names()).toEqual(['.lock', 'note.md']);
    first.unlock();
    expect(second.lock()).toBe(true);
    second.delete('note.md');
    expect(second.read('note.md', 32)).toBeUndefined();
  } finally {
    second.close();
    first.close();
  }
});

windowsTest('Windows lesson store reopens reminders and persists observations', () => {
  const {root, project} = fixture();
  const state = join(root, 'state');
  const at = '2026-12-01T00:00:00.000Z';
  const store = new FileLessons(state, project, 2);
  const lesson = store.detect('edit-1', {
    kind: 'edit-without-fresh-read',
    scope: {kind: 'path', glob: 'src/**'},
    evidenceRefs: [],
    at,
    undo: true,
  })!;
  expect(lesson.level).toBe('reminder');
  const reopened = new FileLessons(state, project, 2);
  expect(reopened.list()).toEqual([lesson]);
  expect(reopened.observe(lesson.id, 'edit-2', 'violated', at)?.level).toBe('check');
  expect(new FileLessons(state, project).list()[0]?.stats.violated).toBe(1);
});

windowsTest('Windows case-only rename keeps the original identity and exact new name', () => {
  const {project, files} = fixture();
  mkdirSync(join(project, 'nested'));
  writeFileSync(join(project, 'nested', 'case.txt'), 'case');
  const source = files.snapshot('nested/case.txt', project, true);
  const destination = files.snapshot('nested/Case.txt', project, true);
  expect(destination.content).toBeNull();
  const moved = files.recase(source, destination);
  expect(moved.ino).toBe(source.ino);
  expect(files.executionDirectory('nested').names).toEqual(['Case.txt']);
  expect(files.snapshot('nested/Case.txt', project, true).content).toBe('case');
});

windowsTest('Windows removes only an unchanged empty directory', () => {
  const {project, files} = fixture();
  mkdirSync(join(project, 'empty'));
  const {identity} = files.executionDirectory('empty');
  writeFileSync(join(project, 'empty', 'file.txt'), 'data');
  expect(() => files.removeEmpty!('empty', identity)).toThrow(expect.objectContaining({code: 'STALE_CONTENT'}));
  files.apply(files.snapshot('empty/file.txt'), null);
  files.removeEmpty!('empty', identity);
  expect(files.executionDirectory('.').names).toEqual([]);
});
