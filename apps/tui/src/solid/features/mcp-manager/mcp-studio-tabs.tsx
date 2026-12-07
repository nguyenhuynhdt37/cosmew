/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {StudioTabs, type StudioTabItem} from '../../ui';

export const MCP_STUDIO_TABS = ['Installed', 'Browse', 'Add', 'Import'] as const;
export type McpStudioTab = (typeof MCP_STUDIO_TABS)[number];

export interface McpStudioTabsProps {
  tab: McpStudioTab;
  onSelect: (tab: McpStudioTab) => void;
  serverCount: number;
  needsAttentionCount: number;
  importCount: number;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
}

/** GUI-style tab bar for MCP Studio supporting mouse click and compact wrapping. */
export function McpStudioTabs(props: McpStudioTabsProps) {
  const tabs = createMemo<readonly StudioTabItem<McpStudioTab>[]>(() => [
    {
      id: 'Installed',
      label: 'Installed',
      compactLabel: 'Mine',
      count: props.serverCount,
      attention: props.needsAttentionCount > 0,
    },
    {id: 'Browse', label: 'Browse'},
    {id: 'Add', label: 'Add Server', compactLabel: 'Add'},
    {
      id: 'Import',
      label: 'Import',
      count: props.importCount > 0 ? props.importCount : undefined,
    },
  ]);

  return (
    <StudioTabs
      tabs={tabs()}
      selected={props.tab}
      onSelect={props.onSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
    />
  );
}
