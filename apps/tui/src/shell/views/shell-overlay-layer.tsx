/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {InputScope} from '../../contexts/input-scope';
import type {OverlayRouter} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {Box} from '../../ui/primitives/primitives';
import {TextLine} from '../../ui/primitives/text-line';

export function ShellOverlayLayer(props: {
  overlay: OverlayRouter;
  columns: number;
  rows?: number;
  detailed: boolean;
  hidden?: boolean;
  overlayExitHint?: string;
  overlayNotice?: string;
  textSelection: boolean;
  selectionMessage: string;
}) {
  const theme = useTheme();
  const dialogRows = () => {
    const rows = props.rows;
    if (!rows || rows <= 0) return undefined;
    return Math.max(
      1,
      rows -
        (props.overlay.active?.fullScreen
          ? 0
          : (props.overlay.active?.id === 'theme' && rows < 20 ? 5 : 1) + (props.detailed ? 2 : 0)) -
        (props.textSelection ? 1 : 0) -
        (props.overlayExitHint ? 1 : 0) -
        (props.overlayNotice ? 1 : 0),
    );
  };
  return (
    <Show when={props.overlay.active?.content} keyed>
      {content => (
        <InputScope active={!props.hidden}>
          <Box
            flexDirection="column"
            flexShrink={0}
            position={!props.hidden && props.overlay.active?.fullScreen ? 'absolute' : 'relative'}
            top={0}
            left={0}
            width={props.columns}
            height={!props.hidden && props.overlay.active?.fullScreen && props.rows ? props.rows : undefined}
            visible={!props.hidden}
            maxHeight={props.hidden ? 0 : undefined}
            overflow="hidden"
            backgroundColor={theme.color('background')}
          >
            <Show when={props.overlayNotice}>
              {notice => (
                <TextLine width={props.columns} wrap="truncate-end" color={theme.color('warning')}>
                  {`⚠ ${notice()}`}
                </TextLine>
              )}
            </Show>
            <Show when={props.overlayExitHint}>
              {hint => (
                <TextLine width={props.columns} wrap="truncate-end" color={theme.color('warning')}>
                  {`⚠ ${hint()}`}
                </TextLine>
              )}
            </Show>
            <Show when={props.textSelection}>
              <TextLine width={props.columns} wrap="truncate-end" color={theme.color('info')}>
                {`ℹ ${props.selectionMessage}`}
              </TextLine>
            </Show>
            <LiveDialog rows={dialogRows()} fullScreen={Boolean(props.overlay.active?.fullScreen)}>
              {typeof content === 'function' ? content() : content}
            </LiveDialog>
          </Box>
        </InputScope>
      )}
    </Show>
  );
}
