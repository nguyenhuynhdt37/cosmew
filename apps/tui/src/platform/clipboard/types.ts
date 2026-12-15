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

export interface LinuxClipboardOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardProcess;
}

export interface WindowsClipboardOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardProcess;
}

export interface CopyToClipboardOptions {
  terminal?: (sequence: string) => void;
  native?: (text: string) => Promise<boolean>;
  platform?: NodeJS.Platform;
}

export interface LinuxImageClipboardOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardImageProcess;
}

export interface WindowsImageClipboardOptions {
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardImageProcess;
}

export interface ReadClipboardImageOptions {
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  linux?: LinuxImageClipboardOptions;
  windows?: WindowsImageClipboardOptions;
}

export interface ReadClipboardTextOptions {
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean;
  launch?: (cmd: readonly string[]) => ClipboardImageProcess;
}
