/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {OpenDialogTabs, type OpenDialogTabItem} from '../../ui';

export const MCP_STUDIO_TABS = ['Installed', 'Browse', 'Add', 'Import'] as const;
export type McpStudioTab = (typeof MCP_STUDIO_TABS)[number];

export const MCP_OPEN_TABS = ['Installed', 'Browse', 'Import'] as const;
export type McpOpenTab = (typeof MCP_OPEN_TABS)[number];

export function buildMcpOpenTabs(counts: {
  serverCount: number;
  importCount: number;
  browseCount?: number;
}): readonly OpenDialogTabItem<McpOpenTab>[] {
  return [
    {
      id: 'Installed',
      label: 'Installed',
      compactLabel: 'Mine',
      count: counts.serverCount,
    },
    {
      id: 'Browse',
      label: 'Browse',
      count: counts.browseCount && counts.browseCount > 0 ? counts.browseCount : undefined,
    },
    {
      id: 'Import',
      label: 'Import',
      count: counts.importCount > 0 ? counts.importCount : undefined,
    },
  ];
}

export interface McpStudioTabsProps {
  tab: McpOpenTab;
  onSelect: (tab: McpOpenTab) => void;
  serverCount: number;
  importCount: number;
  browseCount?: number;
  width: number;
  isActive?: boolean;
}

/** Single-line minimal OpenCode tab strip for MCP manager views. */
export function McpStudioTabs(props: McpStudioTabsProps) {
  const tabs = createMemo(() =>
    buildMcpOpenTabs({
      serverCount: props.serverCount,
      importCount: props.importCount,
      browseCount: props.browseCount,
    }),
  );

  return (
    <OpenDialogTabs
      tabs={tabs()}
      selected={props.tab}
      onSelect={props.onSelect}
      width={props.width}
      isActive={props.isActive}
    />
  );
}
