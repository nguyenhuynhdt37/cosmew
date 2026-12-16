import {expect, test} from 'bun:test';
import * as persistenceAbi from '../../packages/persistence/src/memory/windows-file-abi';
import * as workspaceAbi from '../../packages/workspace/src/fs/windows-file-abi';

const EXPECTED_WIN_FLAG_KEYS = [
  'FileRenameInformation',
  'FileRenameInformationEx',
  'READ_DATA',
  'GENERIC_WRITE',
  'TRAVERSE',
  'READ_ATTRIBUTES',
  'DELETE',
  'SYNCHRONIZE',
  'SHARE_READ',
  'SHARE_WRITE',
  'FILE_OPEN',
  'FILE_CREATE',
  'FILE_OPEN_IF',
] as const;

test('Windows ABI constants, layouts, FFI descriptors, and flag values stay in parity', () => {
  expect(persistenceAbi.windowsLayouts).toEqual(workspaceAbi.windowsLayouts);
  expect(persistenceAbi.ntSymbols).toEqual(workspaceAbi.ntSymbols);
  expect(persistenceAbi.kernelSymbols).toEqual(workspaceAbi.kernelSymbols);
  expect(persistenceAbi.FileInfo).toEqual(workspaceAbi.FileInfo);

  const persistenceFlagKeys = Object.keys(persistenceAbi.WinFlags).sort();
  expect(persistenceFlagKeys).toEqual([...EXPECTED_WIN_FLAG_KEYS].sort());
  for (const key of EXPECTED_WIN_FLAG_KEYS) {
    expect(persistenceAbi.WinFlags[key], `WinFlags.${key}`).toBe(workspaceAbi[key]);
  }
});

test('classifyNtStatus produces identical classifications across workspace and persistence', () => {
  const statuses = [
    0, 0x00000103, 0x8000002d, 0xc0000003, 0xc000000d, 0xc000000f, 0xc0000022, 0xc0000034, 0xc0000035, 0xc0000043,
    0xc00000ba, 0xc00000bb, 0xc0000103, 0xc0000279, 0xc0000280, 0xc000050b, 0xffffffff,
  ];
  for (const status of statuses) {
    expect(persistenceAbi.classifyNtStatus(status), `unsigned 0x${status.toString(16)}`).toBe(
      workspaceAbi.classifyNtStatus(status),
    );
    expect(persistenceAbi.classifyNtStatus(status | 0), `signed 0x${status.toString(16)}`).toBe(
      workspaceAbi.classifyNtStatus(status | 0),
    );
  }
});

test('unsupported info class checks stay in parity', () => {
  const ntStatuses = [0, 1, 87, 0xc0000003, 0xc000000d, 0xc0000022, 0xc0000035, 0xc00000bb, 0xc000050b];
  for (const status of ntStatuses) {
    expect(persistenceAbi.unsupportedNtRenameInfoClass(status)).toBe(workspaceAbi.unsupportedNtRenameInfoClass(status));
    expect(persistenceAbi.unsupportedNtRenameInfoClass(status | 0)).toBe(
      workspaceAbi.unsupportedNtRenameInfoClass(status | 0),
    );
  }

  const win32Errors = [0, 1, 2, 5, 50, 87, 120, 123, 124, 183];
  for (const error of win32Errors) {
    expect(persistenceAbi.unsupportedInfoClass(error), `win32 error ${error}`).toBe(
      workspaceAbi.unsupportedInfoClass(error),
    );
  }
});

test('Windows path and filename validators stay in parity', () => {
  const names = [
    '',
    '.',
    '..',
    'file.txt',
    '.lock',
    'CON',
    'nul.json',
    'COM1',
    'COM¹.txt',
    'LPT9',
    'CONIN$',
    'CONOUT$.txt',
    'NUL .txt',
    'trail.',
    'trail ',
    'a:stream',
    'a/b',
    'a\\b',
    'a*b',
    'a\0b',
    'a\x1fb',
    'a'.repeat(255),
    'a'.repeat(256),
    'résumé',
    '😀',
  ];
  for (const name of names) {
    expect(persistenceAbi.validWindowsName(name), JSON.stringify(name)).toBe(workspaceAbi.validWindowsName(name));
  }

  const paths = [
    'C:\\',
    'C:\\Windows\\System32',
    'd:/some folder/Windows/',
    'Windows',
    'D:Windows',
    '/Windows',
    '\\\\host\\share',
    '\\\\?\\C:\\Windows',
    'C:\\foo\\..\\bar',
    'C:\\foo:ads',
  ];
  for (const path of paths) {
    expect(persistenceAbi.splitWindowsDrivePath(path), path).toEqual(workspaceAbi.splitWindowsDrivePath(path));
  }
});

test('Windows ABI struct serializers and error reasons stay in parity', () => {
  const parent = 0x12345678n;
  const ptr = 0x123456789ab0n;
  for (const arch of ['x64', 'arm64'] as const) {
    expect(persistenceAbi.unicodeString(arch, 6, ptr)).toEqual(workspaceAbi.unicodeString(arch, 6, ptr));
    expect(persistenceAbi.objectAttributes(arch, 0n, ptr)).toEqual(workspaceAbi.objectAttributes(arch, 0n, ptr));
    expect(persistenceAbi.objectAttributes(arch, parent, ptr)).toEqual(
      workspaceAbi.objectAttributes(arch, parent, ptr),
    );
    expect(persistenceAbi.fileRenameInfo(arch, parent, 'x', 1)).toEqual(
      workspaceAbi.fileRenameInfo(arch, parent, 'x', 1),
    );
    expect(persistenceAbi.fileRenameInfo(arch, parent, 'A😀', 3)).toEqual(
      workspaceAbi.fileRenameInfo(arch, parent, 'A😀', 3),
    );
  }

  expect(new persistenceAbi.WindowsFileError().reason).toBe(new workspaceAbi.WindowsFileError().reason);
  for (const reason of ['exists', 'unsafe', 'directory', 'failed'] as const) {
    expect(new persistenceAbi.WindowsFileError(reason).reason).toBe(new workspaceAbi.WindowsFileError(reason).reason);
  }
});
