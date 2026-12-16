import {TerminalStringFilter} from '../platform/input/terminal-input';

/** Phát hiện nền terminal cho theme `auto` (ADR 0066): dùng OSC 11, không bao giờ dùng giao diện OS máy chủ. */
export type Rgb = readonly [number, number, number];

/** Phân tích phản hồi OSC 11 (`rgb:RRRR/GGGG/BBBB`, 1-4 chữ số hex mỗi kênh, hoặc `#rrggbb`) thành kênh 0-255. */
export function parseOsc11(reply: string): Rgb | undefined {
  const rgb = /\x1b\]11;rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\x07|\x1b\\)/i.exec(reply);
  if (rgb) {
    const channel = (hex: string) => Math.round((parseInt(hex, 16) / (16 ** hex.length - 1)) * 255);
    return [channel(rgb[1]!), channel(rgb[2]!), channel(rgb[3]!)];
  }
  const short = /\x1b\]11;#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:\x07|\x1b\\)/i.exec(reply);
  return short ? [parseInt(short[1]!, 16), parseInt(short[2]!, 16), parseInt(short[3]!, 16)] : undefined;
}
/** Độ sáng cảm nhận dưới một nửa = terminal nền tối. */
export function isDarkBackground([r, g, b]: Rgb): boolean {
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
}
export interface BackgroundStreams {
  stdin: NodeJS.ReadableStream & {isTTY?: boolean; isRaw?: boolean; setRawMode?: (mode: boolean) => unknown};
  stdout: NodeJS.WritableStream & {isTTY?: boolean};
}
/**
 * Đọc lượt thăm dò OSC 11 có giới hạn trước khi giao stdin cho renderer.
 * Bên gọi kế thừa giữ khoảng xả phản hồi trễ 500 ms.
 */
export function queryTerminalBackground(
  {stdin, stdout}: BackgroundStreams,
  timeoutMs = 150,
  drainMs = 500,
): Promise<Rgb | undefined> {
  if (!stdin.isTTY || !stdout.isTTY || !stdin.setRawMode) return Promise.resolve(undefined);
  const wasRaw = Boolean(stdin.isRaw);
  return new Promise(resolve => {
    const filter = new TerminalStringFilter();
    let buffer = '';
    let keys = '';
    let value: Rgb | undefined;
    let draining = false;
    let done = false;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(drain);
      stdin.removeListener('readable', onReadable);
      keys += filter.flushEscape();
      // OpenTUI tiếp tục nuốt hết chuỗi điều khiển đã bắt đầu trong lượt thăm dò nhanh.
      if (drainMs === 0) keys += filter.pendingStringPrefix();
      // Chỉ khôi phục nhập liệu thường sau khi gỡ listener của ta. Giới hạn dữ liệu khởi động xếp hàng.
      if (keys) stdin.unshift(keys);
      try {
        if (!wasRaw) stdin.setRawMode?.(false);
      } catch {
        /* nỗ lực tối đa */
      }
      resolve(value);
    };
    const startDrain = () => {
      if (draining) return;
      draining = true;
      clearTimeout(timer);
      drain = setTimeout(finish, drainMs);
    };
    const onReadable = () => {
      let chunk: Buffer | string | null;
      while (!done && (chunk = stdin.read()) !== null) {
        const text = chunk.toString();
        keys = (keys + filter.feed(text)).slice(-4096);
        if (!draining) {
          buffer = (buffer + text).slice(-4096);
          value = parseOsc11(buffer);
          if (value) startDrain();
        }
      }
    };
    const timer = setTimeout(startDrain, Math.max(1, timeoutMs));
    try {
      stdin.setRawMode?.(true);
      // Chuyển đổi qua lại data/resume/pause có thể làm mất handle stdin của Bun.
      stdin.on('readable', onReadable);
      stdout.write('\x1b]11;?\x07');
    } catch {
      finish();
    }
  });
}

/** Thăm dò qua trình phân tích của OpenTUI để renderer khởi chạy dùng ngay theme mặc định. */
export function observeTerminalBackground(
  subscribe: (listener: (sequence: string) => void) => () => void,
  write: (sequence: string) => unknown,
  apply: (value: Rgb) => void,
  timeoutMs = 650,
): () => void {
  const stop = () => {
    clearTimeout(timer);
    unsubscribe();
  };
  const unsubscribe = subscribe(sequence => {
    const value = parseOsc11(sequence);
    if (value) {
      stop();
      apply(value);
    }
  });
  const timer = setTimeout(stop, timeoutMs);
  timer.unref?.();
  try {
    write('\x1b]11;?\x07');
  } catch {
    stop();
  }
  return stop;
}
