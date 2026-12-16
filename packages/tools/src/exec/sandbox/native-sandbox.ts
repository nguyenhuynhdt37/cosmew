import type {CommandSandbox} from '@cosmew/contracts';

/** Một OS sandbox có thể bọc một lệnh shell (ADR 0035). */
export interface NativeSandbox {
  readonly name: 'macos-seatbelt' | 'linux-bubblewrap';

  /**
   * Cho biết bản thân sandbox có đảm bảo mọi tiến trình con chết cùng lệnh hay không.
   * Đúng với bubblewrap (PID namespace); sai với Seatbelt, nơi `setsid` có thể thoát ra.
   */
  readonly containsDescendants: boolean;

  /** Trả về mảng argv để chạy `argv` bên trong sandbox với policy đã cho. */
  wrap(argv: string[], sandbox: CommandSandbox, cwd: string, readOnlyScratch?: boolean): string[];
}
