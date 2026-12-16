import {existsSync} from 'node:fs';
import {
  LINUX_WAYLAND_PASTE_BINS,
  LINUX_XCLIP_BINS,
  LINUX_XSEL_BINS,
  MAX_CLIPBOARD_IMAGE_BYTES,
  MAX_CLIPBOARD_TEXT_BYTES,
  WINDOWS_GET_IMAGE_SCRIPT,
  WINDOWS_GET_TEXT_SCRIPT,
  launchLinuxImageClipboard,
  launchMacClipboardImage,
  launchMacClipboardText,
  launchWindowsImageClipboard,
  matchesImageMagic,
  pickSupportedImageMime,
  readBoundedStdout,
  windowsPowerShellPath,
  writeLinuxClipboard,
  writeMacClipboard,
  writeWindowsClipboard,
} from './native-drivers';
import {MAX_NATIVE_CLIPBOARD_BYTES, encodeOsc52Sequence} from './osc52';
import type {
  ClipboardImage,
  ClipboardImageMediaType,
  CopyToClipboardOptions,
  LinuxImageClipboardOptions,
  ReadClipboardImageOptions,
  ReadClipboardTextOptions,
  WindowsImageClipboardOptions,
} from './types';

export type {
  CopyToClipboardOptions,
  LinuxImageClipboardOptions,
  ReadClipboardImageOptions,
  ReadClipboardTextOptions,
  WindowsImageClipboardOptions,
};

const NATIVE_WRITERS: Partial<Record<NodeJS.Platform, (text: string) => Promise<boolean>>> = {
  darwin: writeMacClipboard,
  linux: writeLinuxClipboard,
  win32: writeWindowsClipboard,
};

/** Ghi tối đa 4 MiB qua clipboard native, fallback (hoặc nhân bản qua SSH) sang OSC 52 trong giới hạn 64 KiB. */
export async function copyToClipboard(text: string, options?: CopyToClipboardOptions): Promise<boolean> {
  const bytes = Buffer.byteLength(text);
  if (!text || bytes > MAX_NATIVE_CLIPBOARD_BYTES) return false;
  const native = options?.native ?? NATIVE_WRITERS[options?.platform ?? process.platform];
  let wroteNative = false;
  if (native) {
    try {
      wroteNative = await native(text);
    } catch {
      wroteNative = false;
    }
  }
  const osc52 = encodeOsc52Sequence(text);
  const hasTerminalOsc52 = Boolean(options?.terminal && osc52);
  if (hasTerminalOsc52 && (!wroteNative || Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY))) {
    options!.terminal!(osc52!);
  }
  return wroteNative || hasTerminalOsc52;
}

/** Người dùng chủ động yêu cầu dán ảnh. AppleScript cố định đọc byte PNG mà không dùng shell hay tệp tạm. */
export async function readMacClipboardImage(
  timeoutMs = 1500,
  launch = launchMacClipboardImage,
): Promise<ClipboardImage | undefined> {
  if (process.platform !== 'darwin' && launch === launchMacClipboardImage)
    throw new Error('Image clipboard is unsupported on this host');
  const {exitCode, bytes} = await readBoundedStdout(
    launch,
    timeoutMs,
    40 * 1024 * 1024 + 256,
    'Clipboard image exceeds 20 MiB',
  );
  if (exitCode !== 0) throw new Error('Clipboard does not contain a PNG image');
  const result = bytes.toString('utf8').trim();
  const match = /^«data PNGf([0-9a-fA-F]+)»$/.exec(result);
  if (!match || match[1]!.length % 2) throw new Error('Clipboard does not contain a PNG image');
  return {mediaType: 'image/png' as const, data: Buffer.from(match[1]!, 'hex').toString('base64')};
}

/** Trình đọc ảnh clipboard Linux dùng đường dẫn tuyệt đối cố định (`wl-paste` trên Wayland, `xclip` trên X11), không qua shell. */
export async function readLinuxClipboardImage(
  timeoutMs = 1500,
  options?: LinuxImageClipboardOptions,
): Promise<ClipboardImage> {
  const env = options?.env ?? process.env;
  const exists = options?.exists ?? existsSync;
  const launch = options?.launch ?? ((cmd: readonly string[]) => launchLinuxImageClipboard(cmd, env));

  const tryReader = async (
    listCmd: readonly string[],
    readCmd: (mime: ClipboardImageMediaType) => readonly string[],
  ): Promise<ClipboardImage | undefined> => {
    const listed = await readBoundedStdout(
      () => launch(listCmd),
      timeoutMs,
      64 * 1024,
      'Clipboard target list exceeds limit',
    );
    if (listed.exitCode !== 0) return undefined;
    const mime = pickSupportedImageMime(listed.bytes.toString('utf8'));
    if (!mime) return undefined;
    const data = await readBoundedStdout(
      () => launch(readCmd(mime)),
      timeoutMs,
      MAX_CLIPBOARD_IMAGE_BYTES,
      'Clipboard image exceeds 20 MiB',
    );
    if (data.exitCode !== 0 || !data.bytes.length || !matchesImageMagic(data.bytes, mime)) {
      throw new Error('Clipboard does not contain a supported image');
    }
    return {mediaType: mime, data: data.bytes.toString('base64')};
  };

  let probedAny = false;
  if (env.WAYLAND_DISPLAY) {
    const bin = LINUX_WAYLAND_PASTE_BINS.find(path => exists(path));
    if (bin) {
      probedAny = true;
      const image = await tryReader([bin, '--list-types'], mime => [bin, '--no-newline', '--type', mime]);
      if (image) return image;
    }
  }
  if (env.DISPLAY) {
    const bin = LINUX_XCLIP_BINS.find(path => exists(path));
    if (bin) {
      probedAny = true;
      const image = await tryReader([bin, '-selection', 'clipboard', '-t', 'TARGETS', '-o'], mime => [
        bin,
        '-selection',
        'clipboard',
        '-t',
        mime,
        '-o',
      ]);
      if (image) return image;
    }
  }
  if (!probedAny) {
    throw new Error('Image clipboard requires wl-paste (Wayland) or xclip (X11) with an active display session');
  }
  throw new Error('Clipboard does not contain a supported image');
}

/** Trình đọc PowerShell Windows đường dẫn tuyệt đối cố định xuất ảnh clipboard ra PNG trong bộ nhớ (không tệp tạm). */
export async function readWindowsClipboardImage(
  timeoutMs = 3000,
  options?: WindowsImageClipboardOptions,
): Promise<ClipboardImage> {
  const env = options?.env ?? process.env;
  const exists = options?.exists ?? existsSync;
  const exe = windowsPowerShellPath(env);
  if (!exists(exe)) throw new Error('Image clipboard is unavailable: Windows PowerShell was not found');
  const launch = options?.launch ?? launchWindowsImageClipboard;
  const cmd = [exe, '-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_GET_IMAGE_SCRIPT] as const;
  const maxBase64 = Math.ceil(MAX_CLIPBOARD_IMAGE_BYTES / 3) * 4 + 256;
  const {exitCode, bytes} = await readBoundedStdout(
    () => launch(cmd),
    timeoutMs,
    maxBase64,
    'Clipboard image exceeds 20 MiB',
  );
  const notPng = () => new Error('Clipboard does not contain a PNG image');
  if (exitCode !== 0) throw notPng();
  const base64 = bytes.toString('utf8').replace(/\s+/g, '');
  if (!base64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) throw notPng();
  const raw = Buffer.from(base64, 'base64');
  if (raw.length > MAX_CLIPBOARD_IMAGE_BYTES) throw new Error('Clipboard image exceeds 20 MiB');
  if (!matchesImageMagic(raw, 'image/png')) throw notPng();
  return {mediaType: 'image/png', data: base64};
}

/** Trình đọc ảnh clipboard điều phối theo nền tảng (macOS osascript, Linux wl-paste/xclip, Windows PowerShell). */
export async function readClipboardImage(options?: ReadClipboardImageOptions): Promise<ClipboardImage | undefined> {
  const platform = options?.platform ?? process.platform;
  if (platform === 'darwin') return readMacClipboardImage(options?.timeoutMs ?? 1500);
  if (platform === 'linux') return readLinuxClipboardImage(options?.timeoutMs ?? 1500, options?.linux);
  if (platform === 'win32') return readWindowsClipboardImage(options?.timeoutMs ?? 3000, options?.windows);
  throw new Error('Image clipboard is unsupported on this host');
}

/**
 * Trình đọc văn bản clipboard hệ điều hành đường dẫn tuyệt đối cố định (macOS pbpaste, Linux wl-paste/xclip/xsel, Windows PowerShell).
 * Giới hạn timeout và trần 64 KiB; không chạy qua shell. Trả về undefined khi clipboard rỗng hoặc không khả dụng.
 */
export async function readClipboardText(options?: ReadClipboardTextOptions): Promise<string | undefined> {
  const platform = options?.platform ?? process.platform;
  const timeoutMs = options?.timeoutMs ?? 1500;
  const env = options?.env ?? process.env;
  const exists = options?.exists ?? existsSync;
  const runCmd = async (cmd: readonly string[]): Promise<string | undefined> => {
    try {
      const launch =
        options?.launch ??
        (platform === 'darwin'
          ? () => launchMacClipboardText()
          : platform === 'linux'
            ? () => launchLinuxImageClipboard(cmd, env)
            : () => launchWindowsImageClipboard(cmd));
      const {exitCode, bytes} = await readBoundedStdout(
        () => launch(cmd),
        timeoutMs,
        MAX_CLIPBOARD_TEXT_BYTES,
        'Clipboard text exceeds limit',
      );
      return exitCode === 0 ? bytes.toString('utf8') : undefined;
    } catch {
      return undefined;
    }
  };
  if (platform === 'darwin') {
    return !options?.launch && !exists('/usr/bin/pbpaste') ? undefined : runCmd(['/usr/bin/pbpaste']);
  }
  if (platform === 'linux') {
    if (env.WAYLAND_DISPLAY) {
      const bin = LINUX_WAYLAND_PASTE_BINS.find(path => exists(path));
      const text = bin ? await runCmd([bin, '--no-newline']) : undefined;
      if (text !== undefined) return text;
    }
    if (env.DISPLAY) {
      const xclip = LINUX_XCLIP_BINS.find(path => exists(path));
      const xclipText = xclip ? await runCmd([xclip, '-selection', 'clipboard', '-o']) : undefined;
      if (xclipText !== undefined) return xclipText;
      const xsel = LINUX_XSEL_BINS.find(path => exists(path));
      if (xsel) return runCmd([xsel, '--clipboard', '--output']);
    }
    return undefined;
  }
  if (platform === 'win32') {
    const exe = windowsPowerShellPath(env);
    return !options?.launch && !exists(exe)
      ? undefined
      : runCmd([exe, '-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_GET_TEXT_SCRIPT]);
  }
  return undefined;
}
