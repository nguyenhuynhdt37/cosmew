/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {DisplayMode} from '@cosmew/sdk';
import type {ThemeEngine} from '../theme/engine';
import {ClientProvider, type CosmewClient} from '../contexts/client';
import {DisplayModeProvider, type SurfaceScreenMode} from '../contexts/display-mode';
import {ThemeProvider} from '../contexts/theme';
import {UiLanguageProvider} from '../contexts/ui-language';
import {KeymapProvider} from '../contexts/keymap';
import {OverlayProvider} from '../contexts/overlay';
import {TerminalSizeProvider} from '../contexts/terminal-size';
import {SolidShell, type SolidShellProps} from './shell';
import {InputScope} from '../contexts/input-scope';
import {createKeybindings} from '../contexts/keymap';
import {useOverlay} from '../contexts/overlay';
import {useTerminalSize} from '../contexts/terminal-size';
import {Box} from '../ui/primitives/primitives';
import {LiveDialog} from '../ui/dialog/dialog-layout';

/** Điểm ghép slot công khai: chiều cao tự nhiên và không có vòng đời tác vụ SDK. */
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
  displayMode?: DisplayMode;
  onSurfaceChange?: (surface: SurfaceScreenMode) => void;
  width?: number;
  children?: JSX.Element;
}

export function SolidApp(props: SolidAppProps) {
  const initialDisplayMode = (): DisplayMode =>
    props.displayMode ?? (props.client.userPreferences?.().displayMode === 'inline' ? 'inline' : 'fullscreen');
  return (
    <ClientProvider client={props.client}>
      <UiLanguageProvider client={props.client}>
        <ThemeProvider engine={props.themeEngine}>
          <TerminalSizeProvider>
            <DisplayModeProvider initialMode={initialDisplayMode()} onSurfaceChange={props.onSurfaceChange}>
              <KeymapProvider>
                <OverlayProvider>
                  {props.children ?? (props.slots ? <SolidSlotShell {...props} /> : <SolidShell {...props} />)}
                </OverlayProvider>
              </KeymapProvider>
            </DisplayModeProvider>
          </TerminalSizeProvider>
        </ThemeProvider>
      </UiLanguageProvider>
    </ClientProvider>
  );
}
