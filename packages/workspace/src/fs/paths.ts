import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
  type Stats,
} from 'node:fs';
import {basename, dirname, isAbsolute, join, parse, relative, resolve, sep} from 'node:path';
import {FutrynError} from '@cosmew/contracts';

export interface ResolvedPath {
  /** Đường dẫn tuyệt đối chuẩn hoá (đã giải symlink), nằm trong dự án hoặc thư mục đã cấp phép. */
  absolute: string;
  /**
   * File thuộc dự án: đường dẫn tương đối theo dự án dùng dấu `/` (`.` cho thư mục gốc).
   * File trong thư mục đã cấp phép: đường dẫn tuyệt đối chuẩn hoá dùng dấu `/`, để sổ cái đọc
   * và lượt phân giải sau khứ hồi khớp nhau.
   */
  relative: string;
  kind: 'file' | 'directory';
  /** Thư mục chuẩn hoá mà đường dẫn này thuộc về. Là gốc dự án với các file trong dự án. */
  root: string;
}

/** Thông báo từ chối mà dispatcher báo cho model mà không làm lộ đường dẫn ngoài thư mục làm việc. */
export class WorkspaceDenied extends FutrynError {
  constructor(readonly reason: 'outside-workspace' | 'not-found' | 'invalid-path' | 'inaccessible') {
    super(reason === 'not-found' ? 'NOT_FOUND' : reason === 'invalid-path' ? 'INVALID_INPUT' : 'POLICY');
  }
}

const inside = (root: string, candidate: string): boolean => {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

interface WorkingRoot {
  /** Đường dẫn nguyên trạng trước khi giải symlink, để cả `/var` và `/private/var` đều khớp. */
  lexical: string;
  canonical: string;
}

/** Dự án đứng trước, tiếp đến các thư mục cấp phép đã chuẩn hoá. Bỏ qua thư mục không tồn tại và chính dự án. */
function workingRoots(project: string, additional: readonly string[]): WorkingRoot[] {
  const roots: WorkingRoot[] = [{lexical: project, canonical: project}];
  const seen = new Set<string>([project]);
  for (const entry of additional) {
    if (!entry || entry.length > 1024 || entry.includes('\0')) continue;
    const lexical = resolve(entry);
    let canonical: string;
    try {
      canonical = realpathSync.native(lexical);
    } catch {
      continue;
    }
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    roots.push({lexical, canonical});
  }
  return roots;
}

/** Dự án được ưu tiên khi đường dẫn nằm ở cả hai; nếu không, chọn thư mục cấp phép dài nhất. */
function owningRoot(roots: readonly WorkingRoot[], absolute: string): WorkingRoot | null {
  const project = roots[0]!;
  if (inside(project.canonical, absolute)) return project;
  let best: WorkingRoot | null = null;
  for (const root of roots.slice(1)) {
    if (!inside(root.canonical, absolute)) continue;
    if (!best || root.canonical.length > best.canonical.length) best = root;
  }
  return best;
}

/** Một đường dẫn thực chỉ được duyệt qua khi nó nằm trong thư mục làm việc hoặc là thư mục cha của nó. */
function ancestorOrInside(roots: readonly WorkingRoot[], real: string): boolean {
  if (owningRoot(roots, real)) return true;
  return roots.some(root => inside(real, root.canonical));
}

/**
 * Đi theo đường dẫn từ vựng từng thành phần một. Symlink trung gian có thể đi vào thư mục
 * làm việc khác. Symlink thoát khỏi mọi thư mục làm việc, hoặc đường dẫn chưa từng nằm trong
 * thư mục nào, sẽ bị từ chối. Thành phần cuối có thể chưa tồn tại (file sắp tạo).
 */
function seal(roots: readonly WorkingRoot[], lexical: string): string | null {
  let current = parse(lexical).root;
  const parts = lexical.slice(current.length).split(sep).filter(Boolean);
  for (let index = 0; index < parts.length; index++) {
    const next = join(current, parts[index]!);
    try {
      const real = realpathSync.native(next);
      if (!ancestorOrInside(roots, real)) return null;
      current = real;
    } catch (error) {
      const code = (error as {code?: string}).code ?? '';
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null;
      if (!owningRoot(roots, current)) return null;
      const suffix = parts.slice(index);
      if (suffix.some(part => part === '..' || part === '.' || part === '')) return null;
      const absolute = join(current, ...suffix);
      return owningRoot(roots, absolute) ? absolute : null;
    }
  }
  return owningRoot(roots, current) ? current : null;
}

const WRITE_PATH_UNSAFE = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069\\]/;

/** Cùng định dạng mà `writePath` chấp nhận, để thao tác tạo tương đối theo dự án không cần file tồn tại sẵn. */
function projectWritePath(path: string): boolean {
  return Boolean(
    path &&
    path.length <= 1024 &&
    !WRITE_PATH_UNSAFE.test(path) &&
    !path.startsWith('/') &&
    !/^[a-z]:/i.test(path) &&
    !path.split('/').some(part => part === '..' || part === '' || part === '.') &&
    path.normalize('NFC') === path,
  );
}

const posix = (absolute: string): string => absolute.split(sep).join('/');

export interface WriteTarget {
  /** Thư mục mà `SecureFiles` mở làm gốc (`openat` root). */
  base: string;
  /** Đường dẫn tương đối theo `base`, an toàn cho `writePath`. */
  relative: string;
  /** Khoá cho sổ cái đọc và phân giải. Tương đối theo dự án, hoặc đường dẫn tuyệt đối chuẩn hoá. */
  key: string;
  absolute: string;
}

/**
 * Chuẩn hoá chữ hoa/thường thực tế trên đĩa của các phân đoạn tương đối theo dự án (phân vùng
 * không phân biệt hoa/thường trên macOS/Windows) để rule `Edit(...)` không bị vượt qua bằng kiểu chữ khác
 * như `SECRETS/new.txt` hay `src/Config.ts`. Từ chối symlink ngay lập tức (khớp `O_NOFOLLOW`
 * của `SecureFiles`) thay vì rơi xuống nhánh chuẩn hoá đích ngoài.
 */
function canonicalizeProjectRelative(root: string, input: string): string {
  const parts = input.split('/');
  let current = root;
  const resolved: string[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    const next = join(current, part);
    let info: Stats;
    try {
      info = lstatSync(next);
    } catch (error) {
      const code = (error as {code?: string}).code ?? '';
      if (code === 'ENOENT' || code === 'ENOTDIR') return [...resolved, ...parts.slice(index)].join('/');
      throw new WorkspaceDenied('inaccessible');
    }
    if (info.isSymbolicLink()) throw new WorkspaceDenied('invalid-path');
    let real: string;
    try {
      real = realpathSync.native(next);
    } catch (error) {
      const code = (error as {code?: string}).code ?? '';
      if (code === 'ENOENT' || code === 'ENOTDIR') return [...resolved, ...parts.slice(index)].join('/');
      throw new WorkspaceDenied('inaccessible');
    }
    if (!inside(root, real) || dirname(real) !== current) throw new WorkspaceDenied('invalid-path');
    const actual = basename(real).normalize('NFC');
    if (!actual || actual === '.' || actual === '..' || WRITE_PATH_UNSAFE.test(actual))
      throw new WorkspaceDenied('invalid-path');
    resolved.push(actual);
    current = real;
  }
  return resolved.join('/');
}

/**
 * Nơi đích ghi hạ cánh. Đường dẫn tương đối thuần theo dự án (không bắt đầu bằng `/`, không `.` hay `..`) giữ là
 * thao tác tạo dưới dự án đồng thời chuẩn hoá chữ hoa/thường trên đĩa của tiền tố/file hiện hữu
 * để phân vùng không phân biệt hoa/thường không lách được rule đường dẫn. Đường dẫn tuyệt đối và `..` phải
 * hạ cánh trong dự án hoặc thư mục được cấp phép.
 */
export function locateWriteTarget(
  workspace: WorkspaceRoot,
  input: string,
  additional: readonly string[] = [],
): WriteTarget {
  if (!input || input.length > 1024 || input.includes('\0')) throw new WorkspaceDenied('invalid-path');
  if (projectWritePath(input)) {
    const canonical = canonicalizeProjectRelative(workspace.root, input);
    return {base: workspace.root, relative: canonical, key: canonical, absolute: join(workspace.root, canonical)};
  }
  const lexical = isAbsolute(input) ? resolve(input) : resolve(workspace.root, input);
  const roots = workingRoots(workspace.root, additional);
  const absolute = seal(roots, lexical);
  const owner = absolute ? owningRoot(roots, absolute) : null;
  if (!absolute || !owner) throw new WorkspaceDenied('outside-workspace');
  const rel = relative(owner.canonical, absolute).split(sep).join('/');
  if (!projectWritePath(rel)) throw new WorkspaceDenied('invalid-path');
  return {
    base: owner.canonical,
    relative: rel,
    key: owner.canonical === workspace.root ? rel : posix(absolute),
    absolute,
  };
}

/**
 * Workspace đã phê duyệt. Mọi đường dẫn do model cung cấp đều phân giải tại đây: kiểm tra nằm gọn trong dự án
 * hoặc thư mục cấp phép, rồi kiểm tra đường dẫn thực có nhận biết symlink, sau đó kiểm tra lại sau khi
 * mở file. Các thư mục cấp phép chỉ truyền qua tham số, không bao giờ lưu trên gốc dùng chung.
 */
export class WorkspaceRoot {
  readonly root: string;

  constructor(root: string) {
    this.root = realpathSync.native(resolve(root));
  }

  resolve(input: string, additional: readonly string[] = []): ResolvedPath {
    if (!input || input.length > 1024 || input.includes('\0')) throw new WorkspaceDenied('invalid-path');
    const roots = workingRoots(this.root, additional);
    const lexical = isAbsolute(input) ? resolve(input) : resolve(this.root, input);
    // Từ chối `/outside/symlink-into-a-root`: bản thân đường dẫn viết ra phải đi qua một thư mục gốc.
    if (!roots.some(root => inside(root.lexical, lexical) || inside(root.canonical, lexical))) {
      // `/var/...` và `/private/var/...` trỏ cùng một cây thư mục. `seal` chấp nhận cách viết đó và
      // vẫn từ chối đường dẫn chỉ đi vào thư mục gốc qua một symlink không liên quan.
      if (!seal(roots, lexical)) throw new WorkspaceDenied('outside-workspace');
    }
    let absolute: string;
    try {
      absolute = realpathSync.native(lexical);
    } catch (error) {
      throw new WorkspaceDenied(
        ['ENOENT', 'ENOTDIR'].includes((error as {code?: string}).code ?? '') ? 'not-found' : 'inaccessible',
      );
    }
    const owner = owningRoot(roots, absolute);
    if (!owner) throw new WorkspaceDenied('outside-workspace');
    const stat = statSync(absolute);
    if (!stat.isFile() && !stat.isDirectory()) throw new WorkspaceDenied('invalid-path');
    const project = owner.canonical === this.root;
    return {
      absolute,
      relative: project ? this.relativeOf(absolute) : posix(absolute),
      kind: stat.isFile() ? 'file' : 'directory',
      root: owner.canonical,
    };
  }

  relativeOf(absolute: string): string {
    const rel = relative(this.root, absolute);
    return rel === '' ? '.' : rel.split(sep).join('/');
  }

  /**
   * Cho mượn file descriptor đã xác minh trong suốt lượt đọc đồng bộ. Thành phần cuối
   * không được là symlink, và đường dẫn vẫn phải phân giải về đúng inode đã mở bên trong thư mục
   * làm việc của nó.
   */
  openReadVerified<T>(file: ResolvedPath, fn: (fd: number, stat: Stats) => T): T {
    let fd: number;
    try {
      fd = openSync(file.absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      throw new WorkspaceDenied(
        ['ENOENT', 'ENOTDIR'].includes((error as {code?: string}).code ?? '') ? 'not-found' : 'inaccessible',
      );
    }
    try {
      const opened = fstatSync(fd);
      let again: string;
      try {
        again = realpathSync.native(file.absolute);
      } catch {
        throw new WorkspaceDenied('not-found');
      }
      const now = statSync(again);
      if (
        again !== file.absolute ||
        !inside(file.root, again) ||
        now.ino !== opened.ino ||
        now.dev !== opened.dev ||
        !opened.isFile()
      ) {
        throw new WorkspaceDenied('outside-workspace');
      }
      return fn(fd, opened);
    } finally {
      closeSync(fd);
    }
  }

  /** Đọc tối đa `maxBytes` của một file đã phân giải. */
  readBytes(file: ResolvedPath, maxBytes: number): {bytes: Uint8Array; size: number} {
    return this.openReadVerified(file, (fd, opened) => {
      const length = Math.min(opened.size, maxBytes);
      const bytes = new Uint8Array(length);
      let offset = 0;
      while (offset < length) {
        const read = readSync(fd, bytes, offset, length - offset, offset);
        if (read <= 0) break;
        offset += read;
      }
      return {bytes: bytes.subarray(0, offset), size: opened.size};
    });
  }
}

/** Quy tắc kinh nghiệm chung cho mọi trình đọc: có byte NUL trong 8 KiB đầu nghĩa là file nhị phân. */
export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8192).includes(0);
}
