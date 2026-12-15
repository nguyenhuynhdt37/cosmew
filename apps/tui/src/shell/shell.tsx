/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {InputScope} from '../contexts/input-scope';
import {CommandPaletteDialog} from '../features/palette/main';
import {Box} from '../ui/primitives/primitives';
import {paintsCanvas} from '../theme/resolve';
import {ShellOverlayLayer} from './views/shell-overlay-layer';
import {ShellHomeStage} from './views/shell-home-stage';
import {ShellWorkspace} from './views/shell-workspace';
import {useShellController} from './hooks/use-shell-controller';
import type {SolidShellProps} from './types';

export type {SolidAppSlots, SolidShellProps} from './types';

/** Sole owner of turns, command tasks and shutdown; feature dialogs only mediate SDK operations. */
export function SolidShell(props: SolidShellProps) {
  const controller = useShellController(props, {
    renderCommandPalette: palette => (
      <CommandPaletteDialog
        width={palette.width()}
        busy={palette.busy()}
        onClose={palette.onClose}
        onSelect={palette.onSelect}
      />
    ),
  });

  return (
    <Box
      flexDirection="column"
      width={controller.terminal().columns}
      height={controller.fullscreen() ? controller.terminal().rows : undefined}
      backgroundColor={
        paintsCanvas(controller.theme.appearance.theme, controller.theme.engine.colorCapability)
          ? controller.theme.color('background')
          : undefined
      }
    >
      <InputScope active={!controller.overlay.active || controller.detail.detailed}>
        <Show
          when={controller.homeStageActive()}
          fallback={
            <ShellWorkspace
              controller={controller}
              slots={props.slots}
              suspend={props.suspend}
              writeTranscript={props.writeTranscript}
            />
          }
        >
          <ShellHomeStage controller={controller} />
        </Show>
      </InputScope>
      <ShellOverlayLayer
        overlay={controller.overlay}
        columns={controller.terminal().columns}
        rows={
          controller.overlay.active?.fullScreen
            ? controller.terminal().terminalRows > 0
              ? controller.terminal().terminalRows
              : undefined
            : controller.terminal().rows > 0
              ? controller.terminal().rows
              : undefined
        }
        detailed={controller.detail.detailed}
        hidden={controller.detail.detailed}
        overlayExitHint={controller.overlayExitHint()}
        overlayNotice={controller.overlay.active?.fullScreen ? controller.overlayNotice() : undefined}
        textSelection={controller.textSelection()}
        selectionMessage={controller.chrome.selectionMessage()}
      />
    </Box>
  );
}

export const Shell = SolidShell;
