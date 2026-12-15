import type {SkillVisibility} from '@cosmew/contracts';
import type {UiThemeToken} from '../../ui/tokens/ui-theme';
import type {DialogProps} from '../../ui/dialog/picker-dialog';

export const SOURCES = ['project', 'user', 'system'] as const;
export type SkillSourceTab = 'all' | (typeof SOURCES)[number];

export const GROUP_LABELS: Record<(typeof SOURCES)[number], string> = {
  project: 'Project',
  user: 'Personal',
  system: 'Built-in',
};

export const VI_GROUP_LABELS: Record<(typeof SOURCES)[number], string> = {
  project: 'Dự án',
  user: 'Cá nhân',
  system: 'Tích hợp',
};

export const VISIBILITY_LABELS: Record<SkillVisibility, string> = {
  on: 'Enabled',
  'name-only': 'Name only',
  'user-invocable-only': 'User only',
  off: 'Disabled',
};

export const VI_VISIBILITY_LABELS: Record<SkillVisibility, string> = {
  on: 'Đã bật',
  'name-only': 'Chỉ hiện tên',
  'user-invocable-only': 'Chỉ người dùng gọi',
  off: 'Đã tắt',
};

export const VISIBILITY_BADGES: Record<SkillVisibility, string> = {
  on: 'Enabled ✓',
  'name-only': 'Name only',
  'user-invocable-only': 'User only',
  off: 'Disabled ○',
};

export const VI_VISIBILITY_BADGES: Record<SkillVisibility, string> = {
  on: 'Đã bật ✓',
  'name-only': 'Chỉ hiện tên',
  'user-invocable-only': 'Chỉ gọi tay',
  off: 'Đã tắt ○',
};

export const VISIBILITY_GUIDES: Record<SkillVisibility, string> = {
  on: 'Shown to you and loaded automatically when relevant.',
  'name-only': 'Saves context budget: Cosmew sees the name and asks when needed.',
  'user-invocable-only': 'Runs only when you explicitly invoke /skill.',
  off: 'Hidden from both slash suggestions and AI context.',
};

export const VI_VISIBILITY_GUIDES: Record<SkillVisibility, string> = {
  on: 'Hiển thị cho bạn và tự động nạp khi phù hợp.',
  'name-only': 'Tiết kiệm ngữ cảnh. Cosmew chỉ thấy tên và sẽ yêu cầu nội dung khi cần.',
  'user-invocable-only': 'Chỉ chạy khi bạn gọi bằng /skill.',
  off: 'Ẩn khỏi gợi ý lệnh và ngữ cảnh của AI.',
};

export function visibilityTone(visibility: SkillVisibility): UiThemeToken {
  if (visibility === 'on') return 'success';
  if (visibility === 'off') return 'dim';
  return 'warning';
}

export function estimateTokens(description: string): number {
  return Math.ceil(Buffer.byteLength(description) / 3);
}

export interface SkillsDialogProps extends DialogProps {
  embedded?: boolean;
  onChange(changes: Record<string, SkillVisibility>): void;
  onFlush?: () => Promise<boolean>;
  onClose?: () => void;
  onSubflowChange?: (locked: boolean) => void;
  saveError?: string;
  onClearSaveError?: () => void;
  onRetrySuccess?: () => void;
}
