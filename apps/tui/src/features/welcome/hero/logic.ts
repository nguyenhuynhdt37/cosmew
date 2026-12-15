import type {PermissionMode} from '@cosmew/contracts';
import type {TerminalColorCapability} from '../../../theme/ansi';
import {mixHex} from '../../../theme/presets';
import {safeText, truncateText} from '../../../ui/primitives/text-layout';
import type {UiThemeToken} from '../../../ui/tokens/theme-types';
import type {HeroPermissionBadge, HeroSessionSummary} from '../types';

export type {HeroSessionSummary} from '../types';

// Each letter occupies a fixed number of cells on every scanline.
const letters = [
  [' ▄████▄', '██▀  ▀▀', '██▄  ▄▄', ' ▀████▀'], // C · 7
  [' ▄████▄ ', '██▀  ▀██', '██▄  ▄██', ' ▀████▀ '], // O · 8
  ['▄█████▄', '██▄▄   ', '  ▀▀▀██', '▀█████▀'], // S · 7
  ['██▄  ▄██', '██▀██▀██', '██ ▀▀ ██', '██    ██'], // M · 8
  ['██████', '██▄▄  ', '██▀▀  ', '██████'], // E · 6
  ['██    ██', '██ ██ ██', '███▄▄███', '▀█▀  ▀█▀'], // W · 8
] as const;

const wordmarkRow = (row: 0 | 1 | 2 | 3) => letters.map(letter => letter[row]).join(' ');
export const COSMEW_WORDMARK = [wordmarkRow(0), wordmarkRow(1), wordmarkRow(2), wordmarkRow(3)] as const;

export function heroWordmarkColors(
  tokens: {accent: string; syntaxFunction: string},
  colors: boolean,
  capability: TerminalColorCapability,
): readonly (string | undefined)[] {
  if (!colors || capability === 'none') return [undefined, undefined, undefined, undefined];
  const {accent, syntaxFunction} = tokens;
  if (capability !== 'truecolor') return [accent, accent, syntaxFunction, syntaxFunction];
  return [0, 0.33, 0.66, 1].map(weight => mixHex(accent, syntaxFunction, weight));
}

export function heroLayout(width: number, availableRows: number): 'full' | 'compact' | 'minimal' {
  if (width >= 82 && availableRows >= 20) return 'full';
  if (width >= 58 && availableRows >= 13) return 'compact';
  return 'minimal';
}

export function formatRelativeAge(updatedAtIso: string, nowMs = Date.now(), language: 'en' | 'vi' = 'en'): string {
  const minutes = Math.floor((nowMs - Date.parse(updatedAtIso)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (language === 'vi') {
    if (minutes < 1) return 'vừa xong';
    if (minutes < 60) return `${minutes}p trước`;
    if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}g trước`;
    return `${Math.floor(minutes / (24 * 60))} ngày trước`;
  }
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / (24 * 60))}d ago`;
}

export function selectRecentSessions<T extends HeroSessionSummary>(
  sessions: readonly T[],
  _currentSessionId: string | null | undefined,
  workspace: string,
  limit = 3,
): T[] {
  // The SDK already returns workspace-local sessions newest first. Preserve its
  // order when there are no timestamps, and omit all empty conversations.
  return sessions
    .filter(session => session.messageCount > 0)
    .map(session => {
      const time = Date.parse(session.updatedAt ?? '');
      return {session, local: Number(session.workspace === workspace), time: Number.isNaN(time) ? -Infinity : time};
    })
    .sort((a, b) => b.local - a.local || b.time - a.time || 0)
    .slice(0, Math.max(0, limit))
    .map(({session}) => session);
}

export function formatExtensionsSummary(
  skillCount: number,
  mcpConnected: number,
  mcpTotal: number,
  language: 'en' | 'vi' = 'en',
): string {
  const skillLabel = language === 'vi' ? 'kỹ năng' : skillCount === 1 ? 'skill' : 'skills';
  const skills = skillCount > 0 ? `${skillCount} ${skillLabel}` : '';
  if (!mcpTotal) return skills || (language === 'vi' ? 'chưa thiết lập' : 'none configured');
  const mcp = mcpConnected === mcpTotal ? mcpTotal : `${mcpConnected}/${mcpTotal}`;
  if (!skills) return `${mcp} MCP ${language === 'vi' ? 'đã kết nối' : 'connected'}`;
  return `${skills} · ${mcp} MCP`;
}

const permissionModes = {
  default: {label: 'Manual', role: 'dim'},
  acceptEdits: {label: 'Accept edits', role: 'acceptEdits'},
  plan: {label: 'Plan', role: 'planMode'},
  bypassPermissions: {label: 'Bypass', role: 'bypass'},
} as const satisfies Record<PermissionMode, {label: string; role: UiThemeToken}>;

const vietnamesePermissionModes = {
  default: 'Hỏi quyền',
  acceptEdits: 'Tự duyệt sửa tệp',
  plan: 'Lập kế hoạch',
  bypassPermissions: 'Bỏ qua hỏi quyền',
} as const satisfies Record<PermissionMode, string>;

export function permissionModeBadge(
  mode: PermissionMode,
  sandboxEnabled: boolean,
  language: 'en' | 'vi' = 'en',
): HeroPermissionBadge {
  return {
    ...permissionModes[mode],
    label: language === 'vi' ? vietnamesePermissionModes[mode] : permissionModes[mode].label,
    sandbox: sandboxEnabled
      ? ({label: language === 'vi' ? 'sandbox bật' : 'sandbox on', role: 'success'} as const)
      : ({label: language === 'vi' ? 'sandbox tắt' : 'sandbox off', role: 'dim'} as const),
  };
}

export function fitCellWidth(text: string, maxWidth: number): string {
  const clean = safeText(text).replace(/[\n\u2028\u2029]/g, ' ');
  if (maxWidth < 1) return '';
  return Bun.stringWidth(clean) <= maxWidth ? clean : truncateText(clean, maxWidth);
}
