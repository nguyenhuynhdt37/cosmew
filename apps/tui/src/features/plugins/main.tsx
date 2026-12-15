/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {Box} from '../../ui/primitives/primitives';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import type {PluginsDialogProps} from './types';
import {usePluginActions} from './hooks/use-plugin-actions';
import {usePluginsController} from './hooks/use-plugins-controller';
import {PluginModalRouter} from './views/plugin-modal-router';
import {PluginTabsView} from './views/plugin-tabs-view';

export function PluginsDialog(props: PluginsDialogProps) {
  const controller = usePluginsController(props);
  const actions = usePluginActions(props, controller);

  return (
    <Box
      flexDirection="column"
      width={controller.effectiveWidth()}
      height={
        controller.fillViewport() && !(props.embedded && controller.modal() === null)
          ? controller.availableRows()
          : undefined
      }
      maxHeight={
        props.embedded && controller.modal() === null ? controller.embeddedMainRows() : controller.availableRows()
      }
      flexGrow={props.embedded && controller.modal() === null && controller.fillViewport() ? 1 : 0}
      minWidth={0}
      minHeight={0}
      overflow="hidden"
    >
      <Box
        flexDirection="column"
        width="100%"
        flexGrow={controller.fillViewport() ? 1 : 0}
        minWidth={0}
        minHeight={0}
        visible={controller.modal() === null}
      >
        <Show
          when={props.embedded && controller.embeddedMainRows() !== undefined}
          fallback={<PluginTabsView controller={controller} actions={actions} embedded={props.embedded} />}
        >
          <LiveDialog rows={controller.embeddedMainRows()} fullScreen={controller.fullScreen()}>
            <PluginTabsView controller={controller} actions={actions} embedded={props.embedded} />
          </LiveDialog>
        </Show>
      </Box>
      <Show when={controller.modal() !== null}>
        <PluginModalRouter
          controller={controller}
          actions={actions}
          embedded={props.embedded}
          canOpenMcp={Boolean(props.onOpenMcp)}
        />
      </Show>
    </Box>
  );
}

export {PLUGIN_STUDIO_TABS} from './types';
export type {PluginStudioTab, PluginsDialogProps} from './types';
