/** @jsxImportSource @opentui/solid */
import {For, type JSX} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, MasterDetailPane, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {ListPicker} from '../../../ui/input/list-picker';
import {TextLine, wrapText} from '../../../ui/primitives/text-line';
import {useDialogBodyRows} from '../../../ui/dialog/dialog-layout';
import type {MasterDetailFocusController} from '../../../ui/layout/master-detail';
import type {HelpCommandRow} from '../logic';
import type {HelpDisplayCommandRow} from '../types';

function HelpListBody(props: {
  maxVisibleRows: number;
  fullScreen?: boolean;
  children: (rows: () => number) => JSX.Element;
}) {
  const available = useDialogBodyRows();
  const rows = () =>
    Math.max(
      1,
      props.fullScreen
        ? available() < 14
          ? Math.max(1, available() - 4)
          : Math.max(1, available() - 7)
        : Math.min(
            props.maxVisibleRows,
            available() < 14 ? Math.max(1, available() - 4) : Math.max(1, available() - 7),
          ),
    );
  return (
    <Box flexDirection="column" maxHeight={available()} overflow="hidden">
      {props.children(rows)}
    </Box>
  );
}

export interface HelpCommandPaneProps {
  width: number;
  rows: number;
  maxVisibleRows: number;
  fullScreen?: boolean;
  items: readonly HelpDisplayCommandRow[];
  placeholder: string;
  highlightedCommand: HelpDisplayCommandRow | undefined;
  commandActions: readonly InspectorActionItem[];
  focus: MasterDetailFocusController;
  copy: (text: string) => string;
  onHighlight: (id: string) => void;
  onSelect: (item: Pick<HelpCommandRow, 'id' | 'arguments'>) => void;
}

export function HelpCommandPane(props: HelpCommandPaneProps) {
  const theme = useTheme();

  return (
    <MasterDetailPane
      width={Math.max(20, props.width - 2)}
      rows={props.rows}
      minSplitWidth={88}
      masterRatio={0.52}
      masterMin={46}
      arrowFocus={false}
      focus={props.focus}
      actions={props.commandActions}
      master={(_masterWidth, isSplit) => (
        <HelpListBody maxVisibleRows={props.maxVisibleRows} fullScreen={props.fullScreen}>
          {rows => (
            <ListPicker
              items={props.items.map(item => ({
                ...item,
                description: isSplit ? undefined : item.description,
                keywords: `${item.keywords ?? ''} ${item.label} ${item.description} ${item.group}`.trim(),
              }))}
              filterable
              showSearch
              placeholder={props.placeholder}
              visibleRows={rows()}
              isActive={!isSplit || !props.focus.detailFocused()}
              hint={false}
              onHighlight={item => {
                props.onHighlight(item.id);
              }}
              onSelect={props.onSelect}
            />
          )}
        </HelpListBody>
      )}
      detail={detailWidth => {
        const cmd = props.highlightedCommand;
        if (!cmd) {
          return (
            <TextLine color={theme.color('foregroundMuted')}>
              {props.copy('Select a command to inspect or execute.')}
            </TextLine>
          );
        }
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={theme.color('accent')} wrap="truncate-end">
              {cmd.label}
            </Text>
            <TextLine color={theme.color('foregroundMuted')}>
              {`${props.copy('Category')}: ${cmd.group}${cmd.arguments ? ` · ${props.copy('Args')}: ${props.copy(cmd.arguments)}` : ''}`}
            </TextLine>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <For each={wrapText(cmd.description || props.copy('No description.'), Math.max(16, detailWidth - 2))}>
                {line => <TextLine>{line}</TextLine>}
              </For>
            </Box>
            <InspectorActions
              actions={props.commandActions}
              focused={props.focus.detailFocused()}
              cursor={props.focus.actionCursor()}
              onInvoke={idx => props.focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }}
    />
  );
}
