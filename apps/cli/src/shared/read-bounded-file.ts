import {constants, closeSync, fstatSync, lstatSync, openSync, readSync} from 'node:fs';

/** Đọc tệp UTF-8 thường có giới hạn dung lượng, từ chối symlink ở thành phần cuối và các lần tráo TOCTOU. */
export function readBoundedFile(path: string, limit: number): string {
  const before = lstatSync(path);
  if (!before.isFile()) throw new Error('Expected a regular file, without a symbolic link.');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino) {
      throw new Error('The file changed during discovery.');
    }
    if (stat.size > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (!read) break;
      length += read;
    }
    if (length > limit) throw new Error(`File exceeds ${limit / 1024} KiB.`);
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    closeSync(fd);
  }
}
