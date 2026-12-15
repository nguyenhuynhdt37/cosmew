/** @jsxImportSource @opentui/solid */
import type {WorkspaceDiffReport} from '@cosmew/sdk';
import {Box} from '../../../ui/primitives/primitives';
import {useDialogBodyRows} from '../../../ui/dialog/dialog-layout';
import {computeDiffDialogBodyLayout, type DiffLayer} from '../logic';
import type {DiffControllerActions} from '../types';
import {Diff} from './diff-view';

export function DiffDialogBody(props: {
  report: WorkspaceDiffReport;
  width: number;
  dialogWidth: number;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  layer: DiffLayer;
  onLayerChange: (layer: DiffLayer) => void;
  onRefresh: () => void;
  onCopy: (text: string) => void;
  onActions: (actions: DiffControllerActions | undefined) => void;
}) {
  const available = useDialogBodyRows();
  const filteredCount = () =>
    props.report.files.filter(item => props.layer === 'all' || item.layer === props.layer).length;
  const hasGenerated = () =>
    props.report.files.some(
      item => (props.layer === 'all' || item.layer === props.layer) && item.path.startsWith('tests/generated/'),
    );
  const sideBySide = () => props.dialogWidth >= 96 && !props.expanded && available() >= 12 && filteredCount() > 0;
  const layout = () => {
    if (sideBySide()) {
      const generatedRows = hasGenerated() ? 1 : 0;
      return {
        listRows: Math.max(1, available() - 2 - generatedRows),
        maxLines: Math.max(1, available() - 2),
      };
    }
    return computeDiffDialogBodyLayout({
      availableRows: available(),
      fileCount: filteredCount(),
      hasFile: filteredCount() > 0,
      hasGeneratedGroup: hasGenerated(),
      expanded: props.expanded,
    });
  };
  return (
    <Box flexDirection="column" width={props.width} maxHeight={available()} overflow="hidden" flexShrink={0}>
      <Diff
        report={props.report}
        width={props.width}
        maxLines={layout().maxLines}
        listRows={layout().listRows}
        sideBySide={sideBySide()}
        isActive
        expanded={props.expanded}
        onExpandedChange={props.onExpandedChange}
        layer={props.layer}
        onLayerChange={props.onLayerChange}
        showHeader={false}
        showFooter={false}
        onRefresh={props.onRefresh}
        onCopy={props.onCopy}
        onActions={props.onActions}
      />
    </Box>
  );
}
