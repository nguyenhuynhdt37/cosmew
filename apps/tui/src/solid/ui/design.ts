import type {ThemeTokenKey} from '@cosmew/contracts';

/** Terminal cells. Compact dialogs use inset horizontally and none between body rows. */
export const spacing = {none: 0, inset: 1, section: 2, column: 4} as const;

export const textRoles = {
  title: {token: 'foreground', bold: true},
  subtitle: {token: 'foreground', bold: true},
  body: {token: 'foreground', bold: false},
  hint: {token: 'foregroundMuted', bold: false},
  meta: {token: 'foregroundMuted', bold: false},
  code: {token: 'syntaxString', bold: false},
} as const satisfies Record<string, {token: ThemeTokenKey; bold: boolean}>;

/** Resolve these through ThemeEngine so terminal capability and NO_COLOR still apply. */
export const statusRoles = {
  success: 'success',
  warning: 'warning',
  error: 'error',
  info: 'info',
  accent: 'accent',
  muted: 'foregroundMuted',
} as const satisfies Record<string, ThemeTokenKey>;

/** ASCII support is independent of color. Reserve the measured width of either variant. */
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

/** `keys` comes from the active keymap. `essential` prioritizes the hint in compact layouts. */
export interface KeyHintSpec {
  keys: string;
  label: string;
  essential?: boolean;
}

/** From top to bottom: header, body, options, footer. Body and options share the row budget. */
export interface DialogFrameSpec<Content> {
  header: SectionHeaderSpec;
  body?: Content;
  options?: Content;
  footer: readonly KeyHintSpec[];
}
