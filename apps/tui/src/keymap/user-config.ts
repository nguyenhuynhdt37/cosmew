import {appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {DEFAULT_BINDINGS} from './defaults';
import {buildKeymap, type Keymap} from './keymap';
import type {KeymapStore} from './store';

/** Đường dẫn tệp phím tắt Cosmew chuẩn (luôn dùng khi ghi phím tắt mới của người dùng). */
export function cosmewKeybindingsPath(home: string = process.env.HOME || homedir()): string {
  return join(home, '.cosmew', 'keybindings.json');
}
/** Chỉ cấp người dùng: workspace không bao giờ được cung cấp phím tắt. Tôn trọng HOME để test dùng thư mục tạm. */
export function keybindingsPath(home: string = process.env.HOME || homedir()): string {
  // Ưu tiên tệp Cosmew chuẩn, sau đó tới tệp Claude hiện có. Không đọc các thư mục kế thừa cũ.
  for (const directory of ['.cosmew', '.claude']) {
    const path = join(home, directory, 'keybindings.json');
    try {
      statSync(path);
      return path;
    } catch {
      /* thiếu tệp tương thích */
    }
  }
  return cosmewKeybindingsPath(home);
}
export function keybindingsLogPath(home: string = process.env.HOME || homedir()): string {
  return join(dirname(keybindingsPath(home)), 'debug', 'keybindings.log');
}
/** Đọc và kiểm định tệp. Nếu tệp không tồn tại thì dùng mặc định mà không cảnh báo. */
export function loadKeybindings(path: string): Keymap {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return buildKeymap();
    return {
      ...buildKeymap(),
      warnings: [
        `keybindings.json could not be read (${(error as NodeJS.ErrnoException).code ?? 'error'}); defaults kept.`,
      ],
    };
  }
  return buildKeymap(text);
}
/** Ghi cảnh báo vào debug log (nỗ lực tốt nhất; không ném lỗi, không ghi bí mật, chỉ ghi thông báo kiểm định). */
export function logKeybindingWarnings(warnings: readonly string[], logPath: string): void {
  if (!warnings.length) return;
  try {
    mkdirSync(dirname(logPath), {recursive: true, mode: 0o700});
    appendFileSync(logPath, warnings.map(line => `${new Date().toISOString()} ${line}\n`).join(''), {mode: 0o600});
  } catch {
    // Thông báo trên màn hình là kênh báo cáo chính.
  }
}
export interface WatchOptions {
  path: string | (() => string);
  store: KeymapStore;
  /** Được gọi kèm danh sách cảnh báo khi nạp (lại), chỉ khi chúng khác với lần nạp trước. */
  onWarnings?: (warnings: readonly string[]) => void;
  onReload?: () => void;
  logPath?: string | (() => string);
  intervalMs?: number;
}
function signature(path: string): string {
  try {
    const stat = statSync(path);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}
function resolveWatchPath(target: string | (() => string)): string {
  if (typeof target === 'function') return target();
  if (basename(target) === 'keybindings.json' && basename(dirname(target)) === '.claude') {
    return keybindingsPath(dirname(dirname(target)));
  }
  return target;
}
/** Nạp một lần rồi kiểm tra mtime định kỳ (không dùng fs.watch vì editor thay tệp bằng rename). Trả về hàm dừng. */
export function watchKeybindings(options: WatchOptions): () => void {
  let last = '';
  let lastWarnings = '';
  const apply = (path: string) => {
    const keymap = loadKeybindings(path);
    options.store.set(keymap);
    const joined = keymap.warnings.join('\n');
    if (joined !== lastWarnings) {
      lastWarnings = joined;
      if (keymap.warnings.length) {
        const resolvedLogPath = typeof options.logPath === 'function' ? options.logPath() : options.logPath;
        const effectiveLogPath =
          resolvedLogPath &&
          typeof options.logPath !== 'function' &&
          basename(path) === 'keybindings.json' &&
          basename(dirname(path)) === '.cosmew' &&
          basename(dirname(dirname(resolvedLogPath))) === '.claude'
            ? join(dirname(path), 'debug', 'keybindings.log')
            : resolvedLogPath;
        if (effectiveLogPath) logKeybindingWarnings(keymap.warnings, effectiveLogPath);
        options.onWarnings?.(keymap.warnings);
      }
    }
  };
  const check = () => {
    const currentPath = resolveWatchPath(options.path);
    const now = `${currentPath}\0${signature(currentPath)}`;
    if (now === last) return;
    const first = last === '';
    last = now;
    apply(currentPath);
    if (!first) options.onReload?.();
  };
  check();
  const timer = setInterval(check, options.intervalMs ?? 1000);
  (timer as {unref?: () => void}).unref?.();
  return () => clearInterval(timer);
}
/** Mẫu cho `/keybindings`: không kích hoạt binding nào, liệt kê mọi mặc định trong `$docs` để tránh sửa nhầm. */
export function keybindingsTemplate(): string {
  const contexts = [...new Set(DEFAULT_BINDINGS.map(entry => entry.context))];
  const blocks = contexts.map(context => ({
    context,
    $docs: DEFAULT_BINDINGS.filter(entry => entry.context === context).map(
      entry =>
        `${entry.keys.join(' | ')}: ${entry.action} - ${entry.description}${entry.action === 'vim:escape' ? ' (Esc is reserved in Vim)' : ''}`,
    ),
    bindings: {},
  }));
  return `${JSON.stringify(
    {
      $docs: [
        'Cosmew keybindings. Add "key": "action" pairs to a context; "key": null removes a default.',
        'Keys: ctrl+, shift+, alt+ (opt+, meta+), cmd+; chords are separated by a space (ctrl+x ctrl+k).',
        'Not rebindable: ctrl+c, ctrl+d, ctrl+m, ctrl+[, ctrl+i, ctrl+h. "command:<name>" runs a slash command.',
        'The file reloads when it changes. Problems are shown once and the defaults stay in effect.',
      ],
      bindings: blocks,
    },
    null,
    2,
  )}\n`;
}
/** Tạo tệp từ mẫu khi chưa tồn tại; trả về cờ cho biết tệp có vừa được tạo hay không. */
export function ensureKeybindingsFile(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch {
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    writeFileSync(path, keybindingsTemplate(), {mode: 0o600, flag: 'wx'});
    return true;
  }
}
