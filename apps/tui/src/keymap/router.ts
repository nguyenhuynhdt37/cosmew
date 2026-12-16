import type {Key} from './key';
import {CONTEXT_RANK, type KeyContext} from './defaults';
import {hasPrefix, lookup, type Keymap} from './keymap';
import {displayChord, formatChord, fromInk, isPrintable, type Chord, type Keystroke} from './keystroke';

/** Trả về `false` để từ chối: phím sẽ rơi tiếp xuống context kế tiếp. */
export type ActionHandler = (stroke: Keystroke) => boolean | void;
export type ContextHandlers = Partial<Record<KeyContext, Readonly<Record<string, ActionHandler>>>>;
export interface Registration {
  /** Được đánh giá lúc điều phối: thành phần nền phía sau hộp thoại ở trạng thái không hoạt động. */
  active: boolean;
  handlers: ContextHandlers;
  /**
   * Các phím thô không khớp binding nào (gõ chữ, phím sửa chưa gán). Trả về true nếu đã tiêu thụ. Mặc định chạy sau mọi
   * binding; với `rawFirst` sẽ chạy trước các binding của chính đăng ký này (ô văn bản sở hữu phím in được).
   */
  onKey?: (input: string, key: Key, stroke: Keystroke | undefined) => boolean | void;
  rawFirst?: boolean;
  order: number;
}
export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    (handle as {unref?: () => void}).unref?.();
    return handle;
  },
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
export const CHORD_TIMEOUT_MS = 3000;
export interface KeyRouterOptions {
  keymap: () => Keymap;
  clock?: Clock;
  chordTimeoutMs?: number;
  /** Thông báo tạm thời ngắn ("Chord cancelled"). */
  onNotice?: (message: string) => void;
  /** Các binding `command:<name>`. Trả về false khi host hiện không thể chạy lệnh. */
  onCommand?: (name: string) => boolean | void;
}
interface Entry {
  registration: Registration;
  context: KeyContext;
}
/**
 * Bộ điều phối duy nhất: tìm các context đã đăng ký, thử từ trong cùng trước rồi ra ngoài và Global, phân giải
 * tổ hợp phím có timeout và chuyển phím chưa gán cho raw handler. Không phụ thuộc React để dễ test với đồng hồ giả.
 */
export class KeyRouter {
  private registrations = new Set<Registration>();
  private pendingChord: Keystroke[] = [];
  private timer: unknown;
  private listeners = new Set<() => void>();
  private sequence = 0;
  constructor(private options: KeyRouterOptions) {}
  configure(options: Partial<KeyRouterOptions>): void {
    this.options = {...this.options, ...options};
  }
  register(init: Omit<Registration, 'order'>): Registration & {dispose(): void} {
    const registration = Object.assign(init as Registration, {order: ++this.sequence, dispose: () => {}});
    this.registrations.add(registration);
    registration.dispose = () => this.registrations.delete(registration);
    return registration;
  }
  /** Tổ hợp phím đã gõ tới lúc này dưới dạng văn bản trợ giúp (`ctrl+x`), hoặc rỗng. */
  get pending(): string {
    return this.pendingChord.length ? displayChord(this.pendingChord) : '';
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  private clock(): Clock {
    return this.options.clock ?? systemClock;
  }
  private cancelPending(message?: string) {
    if (this.timer !== undefined) this.clock().clearTimeout(this.timer);
    this.timer = undefined;
    const had = this.pendingChord.length > 0;
    this.pendingChord = [];
    if (had) {
      this.notify();
      if (message) this.options.onNotice?.(message);
    }
  }
  private startPending(chord: Chord) {
    if (this.timer !== undefined) this.clock().clearTimeout(this.timer);
    this.pendingChord = [...chord];
    this.timer = this.clock().setTimeout(() => {
      this.timer = undefined;
      this.cancelPending('Chord cancelled');
    }, this.options.chordTimeoutMs ?? CHORD_TIMEOUT_MS);
    this.notify();
  }
  private entries(): Entry[] {
    const list: Entry[] = [];
    for (const registration of this.registrations) {
      if (!registration.active) continue;
      for (const context of Object.keys(registration.handlers) as KeyContext[]) {
        if (registration.handlers[context]) list.push({registration, context});
      }
    }
    // Context trong cùng ưu tiên trước; nếu ngang cấp thì thành phần đăng ký gần nhất thắng.
    return list.sort(
      (a, b) => CONTEXT_RANK[b.context] - CONTEXT_RANK[a.context] || b.registration.order - a.registration.order,
    );
  }
  private raws(): Registration[] {
    return [...this.registrations].filter(r => r.active && r.onKey).sort((a, b) => b.order - a.order);
  }
  private runExact(entries: readonly Entry[], chord: Chord, stroke: Keystroke): boolean {
    const keymap = this.options.keymap();
    for (const {registration, context} of entries) {
      const action = lookup(keymap, context, chord);
      if (!action) continue;
      const handler = registration.handlers[context]?.[action];
      if (handler) {
        if (handler(stroke) !== false) return true;
      } else if (action.startsWith('command:') && this.options.onCommand) {
        const name = action.slice('command:'.length).trim().replace(/^\//, '');
        if (name && this.options.onCommand(name) !== false) return true;
      }
    }
    return false;
  }
  /** Trả về true khi phím đã được tiêu thụ (chạy binding, bắt đầu hoặc hủy tổ hợp, hoặc raw handler nhận xử lý). */
  dispatch(input: string, key: Key): boolean {
    if (key.eventType === 'release') return false;
    return this.dispatchStroke(fromInk(input, key), () => ({input, key}));
  }

  /** Điều phối trực tiếp keystroke đã chuẩn hóa; các trường phím thô chỉ được khởi tạo khi có handler `onKey` chạy. */
  dispatchStroke(stroke: Keystroke | undefined, getRaw: () => {input: string; key: Key}): boolean {
    let cachedRaw: {input: string; key: Key} | undefined;
    const raw = () => (cachedRaw ??= getRaw());
    const entries = this.entries();
    if (!stroke) {
      for (const registration of this.raws()) {
        const {input, key} = raw();
        if (registration.onKey?.(input, key, undefined)) return true;
      }
      return false;
    }
    const keymap = this.options.keymap();
    if (this.pendingChord.length) {
      const chord = [...this.pendingChord, stroke];
      if (this.runExact(entries, chord, stroke)) {
        this.cancelPending();
        return true;
      }
      if (entries.some(entry => this.startsChord(keymap, entry, chord))) {
        this.startPending(chord);
        return true;
      }
      const isEmergencyInterrupt =
        stroke.ctrl && !stroke.alt && !stroke.shift && !stroke.super && (stroke.key === 'c' || stroke.key === 'd');
      if (isEmergencyInterrupt) {
        this.cancelPending();
      } else {
        this.cancelPending(stroke.key === 'escape' && !stroke.ctrl && !stroke.alt ? undefined : 'Chord cancelled');
        return true;
      }
    }
    const first = new Set<Registration>();
    for (const entry of entries) {
      const {registration} = entry;
      if (registration.rawFirst && registration.onKey && !first.has(registration)) {
        first.add(registration);
        // Ô văn bản nhận các phím ký tự in được trước bất kỳ phím tắt một chữ cái nào của context bên ngoài.
        if (isPrintable(stroke)) {
          const {input, key} = raw();
          if (registration.onKey(input, key, stroke)) return true;
        }
      }
      if (this.runExact([entry], [stroke], stroke)) return true;
    }
    if (entries.some(entry => this.startsChord(keymap, entry, [stroke]))) {
      this.startPending([stroke]);
      return true;
    }
    for (const registration of this.raws()) {
      if (!registration.rawFirst && registration.onKey) {
        const {input, key} = raw();
        if (registration.onKey(input, key, stroke)) return true;
      }
    }
    return false;
  }
  /** Một tiền tố chỉ được tính khi đăng ký này xử lý ít nhất một tổ hợp phím bắt đầu bằng nó. */
  private startsChord(keymap: Keymap, entry: Entry, chord: Chord): boolean {
    if (!hasPrefix(keymap, entry.context, chord)) return false;
    const head = `${formatChord(chord)} `;
    for (const [text, action] of keymap.bindings.get(entry.context) ?? [])
      if (text.startsWith(head) && entry.registration.handlers[entry.context]?.[action]) return true;
    return false;
  }
  /** Hủy tổ hợp phím đang gõ dở (shell gọi hàm này khi một hộp thoại mở ra). */
  reset(): void {
    this.cancelPending();
  }
}
