import type {Locale} from './site-config';

const bi = (en: string, vi: string): Record<Locale, string> => ({en, vi});

/** Hình khối 9x8 half-block đồng bộ từ apps/tui/src/theme/cosmew-mascot.ts. */
export const COSMEW_MASCOT_FRAMES = [
  [' █▄   ▄█ ', '▄███████▄', '██▄███▄██', ' ▀██▄██▀ '],
  [' █▄   ▄█ ', '▄███████▄', '██▄█▀█▄██', ' ▀█████▀ '],
  [' █▄   ▄█ ', '▄███████▄', '██▀███▀██', ' ▀██▄██▀ '],
] as const;

export const COSMEW_MASCOT_FRAME_MS = 520;

export type PermissionModeId = 'default' | 'acceptEdits' | 'plan';

export interface PermissionModeSpec {
  readonly id: PermissionModeId;
  readonly label: string;
  readonly badge: string;
  readonly darkColor: string;
  readonly lightColor: string;
  readonly summary: Record<Locale, string>;
}

export const PERMISSION_MODES: readonly PermissionModeSpec[] = [
  {
    id: 'default',
    label: 'default',
    badge: 'ASK',
    darkColor: '#d7a38d',
    lightColor: '#8d4d3b',
    summary: bi(
      'Prompts before file edits and shell commands without an explicit allow rule.',
      'Hỏi duyệt trước khi sửa tệp hoặc chạy lệnh shell chưa có rule cho phép.',
    ),
  },
  {
    id: 'acceptEdits',
    label: 'acceptEdits',
    badge: 'EDIT',
    darkColor: '#af87ff',
    lightColor: '#7952b3',
    summary: bi(
      'Auto-approves file edits inside trusted working directories; shell commands and secret files still prompt.',
      'Tự duyệt sửa tệp trong thư mục làm việc tin cậy; lệnh shell và tệp bí mật vẫn hỏi quyền.',
    ),
  },
  {
    id: 'plan',
    label: 'plan',
    badge: 'READ ONLY',
    darkColor: '#8abeb7',
    lightColor: '#05727e',
    summary: bi(
      'Strict read-only inspection: denies edits, shell execution, and network mutations.',
      'Chế độ chỉ đọc nghiêm ngặt: từ chối mọi thao tác sửa tệp, chạy shell và mạng.',
    ),
  },
];

export function nextPermissionModeId(current: PermissionModeId): PermissionModeId {
  const index = PERMISSION_MODES.findIndex(mode => mode.id === current);
  return PERMISSION_MODES[(index + 1) % PERMISSION_MODES.length]!.id;
}

export type TuiThemePresetId = 'cosmew-dark' | 'cosmew-light' | 'github-dark' | 'github-light';

export interface TuiThemePreset {
  readonly id: TuiThemePresetId;
  readonly label: string;
  readonly mode: 'dark' | 'light';
  readonly bg: string;
  readonly panel: string;
  readonly elevated: string;
  readonly fg: string;
  readonly muted: string;
  readonly accent: string;
  readonly border: string;
  readonly diffAdded: string;
  readonly diffRemoved: string;
  readonly info: string;
}

/** Bảng màu đồng bộ từ apps/tui/src/theme/presets.ts và apps/tui/src/theme/github-palettes.ts. */
export const TUI_THEME_PRESETS: readonly TuiThemePreset[] = [
  {
    id: 'cosmew-dark',
    label: 'COSMEW Dark',
    mode: 'dark',
    bg: '#000000',
    panel: '#161616',
    elevated: '#262626',
    fg: '#ffffff',
    muted: '#a9abae',
    accent: '#d7a38d',
    border: '#353940',
    diffAdded: '#a3c7aa',
    diffRemoved: '#d8a7af',
    info: '#afb8d4',
  },
  {
    id: 'cosmew-light',
    label: 'COSMEW Light',
    mode: 'light',
    bg: '#ffffff',
    panel: '#f5f5f5',
    elevated: '#eceeee',
    fg: '#2e3434',
    muted: '#565a5a',
    accent: '#8d4d3b',
    border: '#d0d5d9',
    diffAdded: '#385f44',
    diffRemoved: '#844852',
    info: '#47597a',
  },
  {
    id: 'github-dark',
    label: 'GitHub Dark',
    mode: 'dark',
    bg: '#0d1117',
    panel: '#151b23',
    elevated: '#010409',
    fg: '#f0f6fc',
    muted: '#9198a1',
    accent: '#4493f8',
    border: '#3d444d',
    diffAdded: '#3fb950',
    diffRemoved: '#f85149',
    info: '#79c0ff',
  },
  {
    id: 'github-light',
    label: 'GitHub Light',
    mode: 'light',
    bg: '#ffffff',
    panel: '#f6f8fa',
    elevated: '#eef1f4',
    fg: '#1f2328',
    muted: '#59636e',
    accent: '#0969da',
    border: '#d1d9e0',
    diffAdded: '#1a7f37',
    diffRemoved: '#d1242f',
    info: '#0969da',
  },
];

export type TuiSceneId = 'session' | 'search' | 'history' | 'tasks' | 'mcp';
