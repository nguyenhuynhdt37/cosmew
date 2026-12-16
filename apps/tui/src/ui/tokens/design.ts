import type {ThemeTokenKey} from '@cosmew/contracts';

/** Đơn vị ô terminal. Hộp thoại gọn dùng lề ngang và không chừa khoảng giữa các hàng thân. */
export const spacing = {none: 0, inset: 1, section: 2, column: 4} as const;

export const textRoles = {
  title: {token: 'foreground', bold: true},
  subtitle: {token: 'foreground', bold: true},
  body: {token: 'foreground', bold: false},
  hint: {token: 'foregroundMuted', bold: false},
  meta: {token: 'foregroundMuted', bold: false},
  code: {token: 'syntaxString', bold: false},
} as const satisfies Record<string, {token: ThemeTokenKey; bold: boolean}>;

/** Phân giải qua ThemeEngine để năng lực terminal và NO_COLOR vẫn có hiệu lực. */
export const statusRoles = {
  success: 'success',
  warning: 'warning',
  error: 'error',
  info: 'info',
  accent: 'accent',
  muted: 'foregroundMuted',
} as const satisfies Record<string, ThemeTokenKey>;

/** Hỗ trợ ASCII độc lập với màu sắc. Dành sẵn độ rộng đo được cho cả hai biến thể. */
export const glyphs = {
  bullet: {unicode: '•', ascii: '*'},
  selection: {unicode: '❯', ascii: '>'},
  check: {unicode: '✓', ascii: '[x]'},
  unchecked: {unicode: '☐', ascii: '[ ]'},
  up: {unicode: '↑', ascii: '^'},
  down: {unicode: '↓', ascii: 'v'},
  left: {unicode: '←', ascii: '<'},
  right: {unicode: '→', ascii: '>'},
} as const;

export interface SectionHeaderSpec {
  title: string;
  subtitle?: string;
  status?: {role: keyof typeof statusRoles; label: string};
}

/** `keys` lấy từ keymap đang dùng. `essential` ưu tiên gợi ý trong bố cục gọn. */
export interface KeyHintSpec {
  keys: string;
  label: string;
  essential?: boolean;
}

/** Phần thân chiếm số hàng còn lại sau chủ đề, các lựa chọn và phím thiết yếu. */
export interface DialogFrameSpec<Content> {
  header: SectionHeaderSpec;
  subject?: Content;
  body?: Content;
  options?: Content;
  footer?: Content;
}
