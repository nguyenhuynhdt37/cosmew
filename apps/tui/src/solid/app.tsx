/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {ThemeEngine} from '../theme/theme';
import {ClientProvider, type CosmewClient} from './contexts/client';
import {ThemeProvider} from './contexts/theme';
import {KeymapProvider} from './contexts/keymap';
import {OverlayProvider} from './contexts/overlay';
import {TerminalSizeProvider} from './contexts/terminal-size';
import {SolidShell, type SolidShellProps} from './shell';
import {InputScope} from './contexts/input-scope';
import {createKeybindings} from './contexts/keymap';
import {useOverlay} from './contexts/overlay';
import {useTerminalSize} from './contexts/terminal-size';
import {Box, LiveDialog} from './ui';

/** Public slot composition seam, matching InkApp: natural height and no SDK task lifecycle. */
export function SolidSlotShell(props: SolidShellProps & {width?: number}) {
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  createKeybindings({
    Select: {
      'select:cancel': () => {
        if (overlay.active) overlay.close();
      },
    },
    Global: {
      'app:interrupt': () => {
        if (overlay.active) overlay.close();
        else props.onExit?.();
      },
    },
  });
  return (
    <Box flexDirection="column" width={props.width ?? terminal().columns} minWidth={0}>
      <InputScope active={!overlay.active}>
        <Box flexDirection="column" minWidth={0}>
          {props.slots?.transcript}
        </Box>
        <Box flexDirection="column" minWidth={0}>
          {props.slots?.plan}
        </Box>
        <Box
          flexDirection="column"
          minWidth={0}
          visible={!overlay.active}
          maxHeight={overlay.active ? 0 : undefined}
          overflow="hidden"
        >
          {props.slots?.composer}
        </Box>
        <Box
          flexDirection="column"
          minWidth={0}
          visible={!overlay.active}
          maxHeight={overlay.active ? 0 : undefined}
          overflow="hidden"
        >
          {props.slots?.status}
        </Box>
      </InputScope>
      <Show when={overlay.active?.content} keyed>
        {content => (
          <LiveDialog rows={terminal().rows}>{typeof content === 'function' ? content() : content}</LiveDialog>
        )}
      </Show>
    </Box>
  );
}

export interface SolidAppProps extends SolidShellProps {
  client: CosmewClient;
  themeEngine: ThemeEngine;
  width?: number;
  children?: JSX.Element;
}

export function SolidApp(props: SolidAppProps) {
  return (
    <ClientProvider client={props.client}>
      <ThemeProvider engine={props.themeEngine}>
        <TerminalSizeProvider>
          <KeymapProvider>
            <OverlayProvider>
              {props.children ?? (props.slots ? <SolidSlotShell {...props} /> : <SolidShell {...props} />)}
            </OverlayProvider>
          </KeymapProvider>
        </TerminalSizeProvider>
      </ThemeProvider>
    </ClientProvider>
  );
}
