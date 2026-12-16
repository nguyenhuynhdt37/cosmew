import type {OpenDialogTabItem} from '../../../ui/dialog/open-dialog-types';
import {englishMcpText, type McpTranslate} from '../copy';

export const MCP_STUDIO_TABS = ['Installed', 'Browse', 'Add', 'Import'] as const;
export type McpStudioTab = (typeof MCP_STUDIO_TABS)[number];

export const MCP_OPEN_TABS = ['Installed', 'Browse', 'Import'] as const;
export type McpOpenTab = (typeof MCP_OPEN_TABS)[number];

export function initialRootTab(initialTab?: McpStudioTab): McpOpenTab {
  if (initialTab === 'Browse') return 'Browse';
  if (initialTab === 'Import') return 'Import';
  return 'Installed';
}

/** Giữ đường dẫn tệp dễ nhận diện trên terminal hẹp: giữ `~/…`, còn đường dẫn tuyệt đối dài giữ phần đuôi. */
export function shortPath(path: string): string {
  if (path.length <= 48) return path;
  const parts = path.split('/');
  return '…/' + parts.slice(-3).join('/');
}

export function buildMcpOpenTabs(
  counts: {
    serverCount: number;
    importCount: number;
    browseCount?: number;
  },
  tr: McpTranslate = englishMcpText,
): readonly OpenDialogTabItem<McpOpenTab>[] {
  return [
    {
      id: 'Installed',
      label: tr('Installed', 'Đã cài'),
      compactLabel: tr('Mine', 'Đã cài'),
      count: counts.serverCount,
    },
    {
      id: 'Browse',
      label: tr('Browse', 'Khám phá'),
      count: counts.browseCount && counts.browseCount > 0 ? counts.browseCount : undefined,
    },
    {
      id: 'Import',
      label: tr('Import', 'Nhập'),
      count: counts.importCount > 0 ? counts.importCount : undefined,
    },
  ];
}
