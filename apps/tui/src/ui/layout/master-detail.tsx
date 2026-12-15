/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import {useDialogFullScreen} from '../dialog/dialog-layout';
import {Box} from '../primitives/primitives';
import {useUiTheme} from '../tokens/ui-theme';
import {InspectorActions, MasterDetailKeys} from './inspector-actions';
import type {InspectorActionItem, MasterDetailFocusController, MasterDetailPaneProps} from './master-detail-types';
import {useMasterDetailFocus} from './use-master-detail-focus';

export {InspectorActions, useMasterDetailFocus};
export type {InspectorActionItem, MasterDetailFocusController, MasterDetailPaneProps};

export const MASTER_DETAIL_MIN_WIDTH = 84;
export const MASTER_DETAIL_MIN_ROWS = 18;

export function canSplitMasterDetail(
  width: number,
  rows?: number,
  minWidth = MASTER_DETAIL_MIN_WIDTH,
  minRows = MASTER_DETAIL_MIN_ROWS,
): boolean {
  return width >= minWidth && (rows === undefined || rows >= minRows);
}

/** Responsive two-column studio layout with optional interactive focus control. */
export function MasterDetailPane(props: MasterDetailPaneProps) {
  const ui = useUiTheme();
  const fullScreen = useDialogFullScreen();
  const expandHeight = () => props.fillHeight ?? fullScreen();
  const split = createMemo(() =>
    canSplitMasterDetail(
      props.width,
      props.rows,
      props.minSplitWidth ?? MASTER_DETAIL_MIN_WIDTH,
      props.minSplitRows ?? MASTER_DETAIL_MIN_ROWS,
    ),
  );
  const masterWidth = createMemo(() =>
    Math.max(
      props.masterMin ?? 32,
      Math.min(props.masterMax ?? 54, Math.floor(props.width * (props.masterRatio ?? 0.44))),
    ),
  );
  const detailBoxWidth = createMemo(() => Math.max(20, props.width - masterWidth() - 1));
  const detailContentWidth = createMemo(() => Math.max(16, detailBoxWidth() - 4));
  const detailFocused = () => props.detailFocused ?? props.focus?.detailFocused() ?? false;
  const focusEnabled = () => Boolean(split() && props.focus && (props.actions?.length ?? 0) > 0);

  return (
    <>
      <Show
        when={split()}
        fallback={
          <Box flexDirection="column" width="100%" minWidth={0}>
            {props.master(props.width, false)}
            {props.compactDetail?.(props.width)}
          </Box>
        }
      >
        <Box
          flexDirection="row"
          columnGap={1}
          width="100%"
          minWidth={0}
          flexGrow={expandHeight() ? 1 : undefined}
          minHeight={expandHeight() ? 0 : undefined}
        >
          <Box
            flexDirection="column"
            width={masterWidth()}
            minWidth={0}
            minHeight={expandHeight() ? 0 : undefined}
            flexShrink={0}
            onMouseDown={() => {
              (props.onFocusMaster ?? props.focus?.focusMaster)?.();
            }}
          >
            {props.master(masterWidth(), true)}
          </Box>
          <Box
            flexDirection="column"
            width={detailBoxWidth()}
            minWidth={0}
            minHeight={expandHeight() ? 0 : undefined}
            flexGrow={1}
            paddingLeft={2}
            paddingRight={1}
            borderLeft
            borderStyle="single"
            borderColor={detailFocused() ? ui.color('selected') : ui.color('dim')}
            onMouseDown={() => {
              if (props.onFocusDetail) props.onFocusDetail();
              else props.focus?.focusDetail(0);
            }}
          >
            {props.detail(detailContentWidth())}
          </Box>
        </Box>
      </Show>
      <Show when={props.focus}>
        {controller => (
          <MasterDetailKeys
            enabled={focusEnabled()}
            arrowFocus={props.arrowFocus ?? true}
            focus={controller()}
            actions={props.actions ?? []}
          />
        )}
      </Show>
    </>
  );
}
