import {mixHex, resolveReadableRuleColor} from '../../theme/presets';
import {useTheme} from '../../contexts/theme';
import {createMemo} from 'solid-js';
/** Chỉ là bí danh trình bày: ThemeEngine hiện có quản lý chế độ, tuỳ chỉnh và NO_COLOR. */
export function useUiTheme() {
  const theme = useTheme();
  const light = () => theme.mode === 'light';
  const tokens = createMemo(() => ({
    accent: theme.tokens.accent,
    bashMode:
      theme.engine.colorCapability === '16' || theme.manifest.id.endsWith('-ansi')
        ? theme.tokens.syntaxKeyword
        : light()
          ? '#80586b'
          : '#cb9faf',
    command: theme.tokens.syntaxFunction,
    thinking: theme.tokens.syntaxKeyword,
    planMode: light() ? '#05727e' : '#8abeb7',
    /** Con trỏ chọn và tuỳ chọn đang chọn (đã đo, spec 9). */
    selected: light() ? '#05727e' : '#8abeb7',
    /** Đường dẫn file và tên nội tuyến. */
    path: theme.tokens.info,
    /** Đường kẻ phân cách và khung bảng. */
    rule: theme.tokens.border,
    acceptEdits: light() ? '#7952b3' : '#af87ff',
    bypass: theme.tokens.error,
    dim: theme.tokens.foregroundMuted,
    success: theme.tokens.success,
    warning: theme.tokens.warning,
    toolSuccess: theme.tokens.success,
    error: theme.tokens.error,
    panel: theme.tokens.backgroundPanel,
    planDivider: light() ? theme.tokens.foregroundMuted : '#73767b',
    userMessage: theme.tokens.composerBackground,
  }));
  return {
    get colors() {
      return theme.colors;
    },
    get mode() {
      return theme.mode;
    },
    get tokens() {
      return theme.tokens;
    },
    get uiTokens() {
      return tokens();
    },
    color: (token: keyof ReturnType<typeof tokens>) => (theme.colors ? tokens()[token] : undefined),
    readableRule: () => (theme.colors ? resolveReadableRuleColor(theme.tokens) : undefined),
    diffTint: (token: 'diffAdded' | 'diffRemoved') =>
      theme.colors ? mixHex(theme.tokens.backgroundPanel, theme.tokens[token], light() ? 0.12 : 0.16) : undefined,
    diffHunk: () => (theme.colors ? mixHex(theme.tokens.syntaxFunction, theme.tokens.diffAdded, 0.25) : undefined),
    diffSelection: () => (theme.colors ? mixHex(theme.tokens.selection, theme.tokens.info, 0.18) : undefined),
  };
}
export type {UiThemeToken} from './theme-types';
