/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTheme} from '../../contexts/theme';
import {DialogFrame, LiveDialog} from '../../ui/dialog/dialog-layout';
import {ClickableFooterBar} from '../../ui/layout/action-bar';
import {Box, Text} from '../../ui/primitives/primitives';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import type {DiffDialogProps} from './types';
import {useDiffDialog} from './use-diff-dialog';
import {DiffDialogBody} from './views/dialog-body';
import {DiffDialogSubject} from './views/dialog-subject';
import {isPrimaryClick} from './views/diff-header';

/** Full-width workspace diff dialog for narrow terminals (< 110 columns) and standalone wide views. */
export function DiffDialog(props: DiffDialogProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const dialog = useDiffDialog(props);

  return (
    <LiveDialog rows={dialog.dialogRows()}>
      <DialogFrame
        width={dialog.dialogWidth()}
        header={{title: dialog.tr('Diff', 'Thay đổi')}}
        headerExtra={
          <Box columnGap={1} flexShrink={0}>
            <Text color={color('foregroundMuted')} wrap="truncate-end">
              {`${dialog.diff.report().files.length} ${dialog.tr(dialog.diff.report().files.length === 1 ? 'file' : 'files', 'tệp')} `}
              <Text color={color('diffAdded')}>{`+${dialog.diff.report().totalAdditions}`}</Text>{' '}
              <Text color={color('diffRemoved')}>{`-${dialog.diff.report().totalDeletions}`}</Text>
              {dialog.diff.report().truncated ? dialog.tr(' · bounded', ' · đã giới hạn') : ''}
            </Text>
            <Show when={props.onClose}>
              <Box
                flexShrink={0}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (dialog.inputEnabled()) props.onClose?.();
                }}
              >
                <Text color={ui.color('dim')}>✕</Text>
              </Box>
            </Show>
          </Box>
        }
        subject={
          <DiffDialogSubject
            innerWidth={dialog.innerWidth()}
            layer={dialog.layer()}
            effectiveBase={dialog.effectiveBase()}
            layerPills={dialog.layerPills()}
            actionPills={dialog.actionPills()}
            noticeLines={dialog.noticeLines()}
            inputEnabled={dialog.inputEnabled()}
            onCycleLayer={() => dialog.cycleLayer(1)}
            onChangeBase={() => dialog.changeBase(1)}
          />
        }
        body={
          <DiffDialogBody
            report={dialog.diff.report()}
            width={dialog.innerWidth()}
            dialogWidth={dialog.dialogWidth()}
            expanded={dialog.expanded()}
            onExpandedChange={dialog.setExpanded}
            layer={dialog.layer()}
            onLayerChange={dialog.setLayer}
            onRefresh={dialog.handleRefresh}
            onCopy={dialog.handleCopy}
            onActions={dialog.setDiffActions}
          />
        }
        footer={
          <Box width={dialog.innerWidth()} height={1} overflow="hidden" flexShrink={0}>
            <ClickableFooterBar items={dialog.footerItems()} />
          </Box>
        }
      />
    </LiveDialog>
  );
}
