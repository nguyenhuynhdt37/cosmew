import {existsSync} from 'node:fs';
import {MAX_NATIVE_CLIPBOARD_BYTES} from './osc52';

export interface ClipboardProcess {
  stdin: {write(text: string): unknown; end(): unknown};
  exited: Promise<number>;
  kill(): void;
}

export type ClipboardImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface ClipboardImage {
  mediaType: ClipboardImageMediaType;
  data: string;
}

export interface ClipboardImageProcess {
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(): void;
}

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

export const launchMacClipboard = (): ClipboardProcess =>
  Bun.spawn({
    cmd: ['/usr/bin/pbcopy'],
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
    env: {LANG: 'en_US.UTF-8'},
  });

export const launchLinuxClipboard = (cmd: readonly string[], env: NodeJS.ProcessEnv): ClipboardProcess =>
  Bun.spawn({
    cmd: [...cmd],
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
    env: linuxClipboardEnv(env),
  });

export const launchWindowsClipboardWrite = (cmd: readonly string[]): ClipboardProcess =>
  Bun.spawn({
    cmd: [...cmd],
    stdin: 'pipe',
    stdout: 'ignore',
    stderr: 'ignore',
  });

export const launchMacClipboardImage = (): ClipboardImageProcess =>
  Bun.spawn({
    cmd: ['/usr/bin/osascript', '-e', 'get the clipboard as «class PNGf»'],
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    env: {LANG: 'en_US.UTF-8'},
  });

export const launchMacClipboardText = (): ClipboardImageProcess =>
  Bun.spawn({
    cmd: ['/usr/bin/pbpaste'],
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    env: {LANG: 'en_US.UTF-8'},
  });

export const launchLinuxImageClipboard = (cmd: readonly string[], env: NodeJS.ProcessEnv): ClipboardImageProcess =>
  Bun.spawn({
    cmd: [...cmd],
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    env: linuxClipboardEnv(env),
  });

export const launchWindowsImageClipboard = (cmd: readonly string[]): ClipboardImageProcess =>
  Bun.spawn({
    cmd: [...cmd],
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  });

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
      /* Already exited. */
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
            /* Process may already have exited. */
          }
          resolve(false);
        }, timeoutMs);
      }),
    ]);
  } catch {
    try {
      child?.kill();
    } catch {
      /* Process may already have exited. */
    }
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fixed native clipboard executable, never a shell or user-supplied command. */
export async function writeMacClipboard(text: string, launch = launchMacClipboard, timeoutMs = 1500): Promise<boolean> {
  return writeProcessClipboard(text, launch, timeoutMs);
}

export interface LinuxClipboardOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardProcess;
}

/** Fixed absolute Linux clipboard executables (`wl-copy`, `xclip`, `xsel`), never via a shell. */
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

export interface WindowsClipboardOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardProcess;
}

/** Fixed absolute Windows PowerShell writer reading UTF-8 text from stdin (no shell or argv injection). */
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
