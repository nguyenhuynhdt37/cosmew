import {closeSync, openSync, readSync, realpathSync, statSync} from 'node:fs';

export const SYSTEM_EXEC_MAPS = ['/usr/lib', '/System/Library', '/Library/Apple'] as const;

const MAX_EXTRA_DYLIBS = 32;
const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const MAX_MACH_O_CMDS_BYTES = 4 * 1024 * 1024;
const DYLIB_LOAD_COMMANDS = new Set([0x0c, 0x20, 0x80000018, 0x8000001f, 0x80000023]);
const machODylibCache = new Map<string, readonly string[]>();

function isSystemExecPath(candidate: string): boolean {
  return SYSTEM_EXEC_MAPS.some(prefix => candidate === prefix || candidate.startsWith(`${prefix}/`));
}

function readMachOSliceDylibs(fd: number, sliceOffset: number): string[] {
  if (!Number.isSafeInteger(sliceOffset) || sliceOffset < 0) return [];
  const header = Buffer.allocUnsafe(32);
  if (readSync(fd, header, 0, 32, sliceOffset) < 32) return [];
  if (header.readUInt32LE(0) !== MH_MAGIC_64) return [];
  const ncmds = header.readUInt32LE(16);
  const sizeofcmds = header.readUInt32LE(20);
  if (ncmds === 0 || sizeofcmds === 0 || sizeofcmds > MAX_MACH_O_CMDS_BYTES) return [];
  const cmds = Buffer.allocUnsafe(sizeofcmds);
  if (readSync(fd, cmds, 0, sizeofcmds, sliceOffset + 32) < sizeofcmds) return [];

  const libs: string[] = [];
  let pos = 0;
  for (let i = 0; i < ncmds && pos + 8 <= sizeofcmds; i++) {
    const cmd = cmds.readUInt32LE(pos);
    const cmdsize = cmds.readUInt32LE(pos + 4);
    if (cmdsize < 8 || pos + cmdsize > sizeofcmds) break;
    if (DYLIB_LOAD_COMMANDS.has(cmd) && cmdsize >= 12) {
      const nameOffset = cmds.readUInt32LE(pos + 8);
      if (nameOffset >= 12 && nameOffset < cmdsize) {
        const raw = cmds.subarray(pos + nameOffset, pos + cmdsize);
        const nul = raw.indexOf(0);
        const value = (nul >= 0 ? raw.subarray(0, nul) : raw).toString('utf8');
        if (value) libs.push(value);
      }
    }
    pos += cmdsize;
  }
  return libs;
}

function parseMachODylibs(path: string): readonly string[] {
  const cached = machODylibCache.get(path);
  if (cached) return cached;
  let libs: string[] = [];
  try {
    const fd = openSync(path, 'r');
    try {
      const header = Buffer.allocUnsafe(8);
      if (readSync(fd, header, 0, 8, 0) >= 8) {
        const magicBE = header.readUInt32BE(0);
        if (magicBE === FAT_MAGIC || magicBE === FAT_MAGIC_64) {
          const is64 = magicBE === FAT_MAGIC_64;
          const entrySize = is64 ? 32 : 20;
          const count = Math.min(header.readUInt32BE(4), 16);
          const table = Buffer.allocUnsafe(count * entrySize);
          if (readSync(fd, table, 0, table.length, 8) === table.length) {
            const collected = new Set<string>();
            for (let i = 0; i < count; i++) {
              const offset = is64
                ? Number(table.readBigUInt64BE(i * entrySize + 8))
                : table.readUInt32BE(i * entrySize + 8);
              for (const dep of readMachOSliceDylibs(fd, offset)) collected.add(dep);
            }
            libs = [...collected];
          }
        } else {
          libs = readMachOSliceDylibs(fd, 0);
        }
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
  machODylibCache.set(path, libs);
  return libs;
}

/** Phân giải các thư viện dùng chung Mach-O ngoài hệ thống được nạp bởi `extraExecutables` trong danh sách cho phép. */
export function collectExtraDylibs(
  executables: readonly {link: string; real: string}[],
  platform: NodeJS.Platform,
): {link: string; real: string}[] {
  if (platform !== 'darwin' || executables.length === 0) return [];
  const queue = executables.map(exe => exe.real);
  const visitedTargets = new Set(queue);
  const seenPairs = new Set<string>();
  const results: {link: string; real: string}[] = [];

  while (queue.length > 0 && results.length < MAX_EXTRA_DYLIBS) {
    const target = queue.shift()!;
    for (const candidate of parseMachODylibs(target)) {
      if (results.length >= MAX_EXTRA_DYLIBS) break;
      if (!candidate.startsWith('/') || isSystemExecPath(candidate)) continue;
      try {
        if (!statSync(candidate).isFile()) continue;
        const real = realpathSync.native(candidate);
        const pairKey = `${candidate}\0${real}`;
        if (!seenPairs.has(pairKey)) {
          seenPairs.add(pairKey);
          results.push({link: candidate, real});
        }
        if (!visitedTargets.has(real)) {
          visitedTargets.add(real);
          queue.push(real);
        }
      } catch {
        /* bỏ qua đường dẫn dylib không đọc được hoặc bị thiếu */
      }
    }
  }
  return results;
}
