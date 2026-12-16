import {existsSync} from 'node:fs';
import {MAX_NATIVE_CLIPBOARD_BYTES} from './osc52';
import type {
  ClipboardImage,
  ClipboardImageMediaType,
  ClipboardImageProcess,
  ClipboardProcess,
  LinuxClipboardOptions,
  WindowsClipboardOptions,
} from './types';

export type {
  ClipboardImage,
  ClipboardImageMediaType,
  ClipboardImageProcess,
  ClipboardProcess,
  LinuxClipboardOptions,
  WindowsClipboardOptions,
};

export const MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_CLIPBOARD_TEXT_BYTES = 64 * 1024;
export const SUPPORTED_IMAGE_MIMES: readonly ClipboardImageMediaType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
];

const LINUX_ENV_ALLOWLIST = [
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XDG_RUNTIME_DIR',
  'XAUTHORITY',
  'DBUS_SESSION_BUS_ADDRESS',
] as const;

export const LINUX_WAYLAND_BINS = ['/usr/bin/wl-copy', '/bin/wl-copy'] as const;
export const LINUX_WAYLAND_PASTE_BINS = ['/usr/bin/wl-paste', '/bin/wl-paste'] as const;
export const LINUX_XCLIP_BINS = ['/usr/bin/xclip', '/bin/xclip'] as const;
export const LINUX_XSEL_BINS = ['/usr/bin/xsel', '/bin/xsel'] as const;

const LINUX_X11_TOOLS = [
  {paths: LINUX_XCLIP_BINS, args: ['-selection', 'clipboard'] as const},
  {paths: LINUX_XSEL_BINS, args: ['--clipboard', '--input'] as const},
] as const;

const WINDOWS_SET_CLIPBOARD_SCRIPT =
  '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())';
export const WINDOWS_GET_IMAGE_SCRIPT =
  'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $img = [System.Windows.Forms.Clipboard]::GetImage(); if ($null -eq $img) { exit 2 }; $ms = New-Object System.IO.MemoryStream; $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); [Console]::Out.Write([Convert]::ToBase64String($ms.ToArray()))';
export const WINDOWS_GET_TEXT_SCRIPT =
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $t = Get-Clipboard -Raw; if ($null -ne $t) { [Console]::Out.Write($t) }';

export function linuxClipboardEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {LANG: source.LANG || 'en_US.UTF-8'};
  for (const key of LINUX_ENV_ALLOWLIST) {
    const value = source[key];
    if (value) env[key] = value;
  }
  return env;
}

export function windowsPowerShellPath(env: NodeJS.ProcessEnv): string {
  const root = (env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows').replace(/[\\/]+$/, '');
  return `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

const MAC_UTF8_ENV = {LANG: 'en_US.UTF-8'};

const spawnWriter = (cmd: readonly string[], env?: Record<string, string>): ClipboardProcess =>
  Bun.spawn({cmd: [...cmd], stdin: 'pipe', stdout: 'ignore', stderr: 'ignore', ...(env ? {env} : {})});

const spawnReader = (cmd: readonly string[], env?: Record<string, string>): ClipboardImageProcess =>
  Bun.spawn({cmd: [...cmd], stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', ...(env ? {env} : {})});

export const launchMacClipboard = (): ClipboardProcess => spawnWriter(['/usr/bin/pbcopy'], MAC_UTF8_ENV);
export const launchLinuxClipboard = (cmd: readonly string[], env: NodeJS.ProcessEnv): ClipboardProcess =>
  spawnWriter(cmd, linuxClipboardEnv(env));
export const launchWindowsClipboardWrite = (cmd: readonly string[]): ClipboardProcess => spawnWriter(cmd);

export const launchMacClipboardImage = (): ClipboardImageProcess =>
  spawnReader(['/usr/bin/osascript', '-e', 'get the clipboard as «class PNGf»'], MAC_UTF8_ENV);
export const launchMacClipboardText = (): ClipboardImageProcess => spawnReader(['/usr/bin/pbpaste'], MAC_UTF8_ENV);
export const launchLinuxImageClipboard = (cmd: readonly string[], env: NodeJS.ProcessEnv): ClipboardImageProcess =>
  spawnReader(cmd, linuxClipboardEnv(env));
export const launchWindowsImageClipboard = (cmd: readonly string[]): ClipboardImageProcess => spawnReader(cmd);

export function matchesImageMagic(bytes: Buffer, mime: ClipboardImageMediaType): boolean {
  if (mime === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === 'image/gif') {
    if (bytes.length < 6) return false;
    const header = bytes.subarray(0, 6).toString('ascii');
    return header === 'GIF87a' || header === 'GIF89a';
  }
  return (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

export function pickSupportedImageMime(typesOutput: string): ClipboardImageMediaType | undefined {
  const advertised = new Set(
    typesOutput
      .split(/\r?\n/)
      .map(line => line.trim().toLowerCase())
      .filter(Boolean),
  );
  return SUPPORTED_IMAGE_MIMES.find(mime => advertised.has(mime));
}

export async function readBoundedStdout(
  launch: () => ClipboardImageProcess,
  timeoutMs: number,
  maxBytes: number,
  oversizeMessage: string,
): Promise<{exitCode: number; bytes: Buffer}> {
  const child = launch();
  const stop = () => {
    try {
      child.kill();
    } catch {
      /* Đã thoát trước đó. */
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = async () => {
      const reader = child.stdout.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const {value, done} = await reader.read();
          if (done) break;
          size += value.length;
          if (size > maxBytes) throw new Error(oversizeMessage);
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      return {exitCode: await child.exited, bytes: Buffer.concat(chunks)};
    };
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          stop();
          reject(new Error('Image clipboard timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    stop();
  }
}

async function writeProcessClipboard(text: string, launch: () => ClipboardProcess, timeoutMs = 1500): Promise<boolean> {
  if (!text || Buffer.byteLength(text) > MAX_NATIVE_CLIPBOARD_BYTES) return false;
  let child: ClipboardProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    child = launch();
    const process = child;
    const transfer = async () => {
      await process.stdin.write(text);
      await process.stdin.end();
      return (await process.exited) === 0;
    };
    return await Promise.race([
      transfer(),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => {
          try {
            child?.kill();
          } catch {
            /* Tiến trình có thể đã thoát trước đó. */
          }
          resolve(false);
        }, timeoutMs);
      }),
    ]);
  } catch {
    try {
      child?.kill();
    } catch {
      /* Tiến trình có thể đã thoát trước đó. */
    }
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Tệp thực thi clipboard native cố định, không bao giờ dùng shell hay lệnh do người dùng cung cấp. */
export async function writeMacClipboard(text: string, launch = launchMacClipboard, timeoutMs = 1500): Promise<boolean> {
  return writeProcessClipboard(text, launch, timeoutMs);
}

/** Các tệp thực thi clipboard Linux đường dẫn tuyệt đối cố định (`wl-copy`, `xclip`, `xsel`), không qua shell. */
export async function writeLinuxClipboard(
  text: string,
  timeoutMs = 1500,
  options?: LinuxClipboardOptions,
): Promise<boolean> {
  if (!text || Buffer.byteLength(text) > MAX_NATIVE_CLIPBOARD_BYTES) return false;
  const env = options?.env ?? process.env;
  const exists = options?.exists ?? existsSync;
  const launch = options?.launch ?? ((cmd: readonly string[]) => launchLinuxClipboard(cmd, env));
  const candidates: (readonly string[])[] = [];
  if (env.WAYLAND_DISPLAY) {
    for (const path of LINUX_WAYLAND_BINS) candidates.push([path]);
  }
  if (env.DISPLAY) {
    for (const tool of LINUX_X11_TOOLS) {
      for (const path of tool.paths) candidates.push([path, ...tool.args]);
    }
  }
  for (const cmd of candidates) {
    if (!exists(cmd[0]!)) continue;
    if (await writeProcessClipboard(text, () => launch(cmd), timeoutMs)) return true;
  }
  return false;
}

/** Trình ghi PowerShell Windows đường dẫn tuyệt đối cố định đọc văn bản UTF-8 từ stdin (tránh chèn shell hay argv). */
export async function writeWindowsClipboard(
  text: string,
  timeoutMs = 2000,
  options?: WindowsClipboardOptions,
): Promise<boolean> {
  if (!text || Buffer.byteLength(text) > MAX_NATIVE_CLIPBOARD_BYTES) return false;
  const env = options?.env ?? process.env;
  const exists = options?.exists ?? existsSync;
  const exe = windowsPowerShellPath(env);
  if (!exists(exe)) return false;
  const cmd = [exe, '-NoProfile', '-NonInteractive', '-STA', '-Command', WINDOWS_SET_CLIPBOARD_SCRIPT] as const;
  const launch = options?.launch ?? launchWindowsClipboardWrite;
  return writeProcessClipboard(text, () => launch(cmd), timeoutMs);
}
